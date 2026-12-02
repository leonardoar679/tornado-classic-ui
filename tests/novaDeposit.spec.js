// @vitest-environment node
/**
 * Nova deposits against the live contracts, read-only (eth_call; nothing is broadcast):
 * the pool accepts the deposit proof, and the exact Ethereum transaction the app sends
 * (L1Unwrapper.wrapAndRelayTokens with ETH) would succeed: ETH wrapped and handed to the
 * Omnibridge with the pool as receiver.
 */
import fs from 'node:fs'
import Jszip from 'jszip'
import { decodeParameters } from 'web3-eth-abi'
import { keccak256 } from 'web3-utils'
import { beforeAll, describe, expect, it } from 'vitest'

import { createWeb3 } from '@/utils/web3.js'
import { NOVA_L1_UNWRAPPER, NOVA_POOL, withGasMargin } from '@/services/nova/constants.js'
import {
  buildDeposit,
  encodeEthereumDeposit,
  encodeRegistration,
  encodeTransact,
  encodeWethApproval,
  isWithinBridgeLimit
} from '@/services/nova/deposit.js'
import { Keypair } from '@/services/nova/keypair.js'
import { prove } from '@/services/nova/prover.js'
import { Utxo } from '@/services/nova/utxo.js'

const ETH_RPC = 'https://eth.drpc.org'
const ONE_HUNDREDTH = 10000000000000000n // 0.01 ETH

let files
const proveLocal = (input, n) => prove(input, n, files[n])

async function ethRpc(method, tx, stateOverride) {
  const res = await fetch(ETH_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [tx, 'latest', stateOverride] })
  })
  return res.json()
}

beforeAll(async () => {
  files = {}
  for (const n of [2]) {
    const load = async (kind) =>
      (await Jszip.loadAsync(fs.readFileSync(`static/nova-circuits/transaction${n}.${kind}.zip`)))
        .file(`transaction${n}.${kind}`)
        .async('uint8array')
    files[n] = { wasm: await load('wasm'), zkey: await load('zkey') }
  }
}, 60000)

describe('Nova deposit (live contracts, eth_call only)', () => {
  it('builds a proof the pool accepts and an Ethereum transaction that would succeed', async () => {
    const keypair = new Keypair()
    const { args, extData, output } = await buildDeposit({
      keypair,
      amount: ONE_HUNDREDTH,
      proveFn: proveLocal
    })

    expect(extData.extAmount).toBe(ONE_HUNDREDTH)
    expect(output.amount).toBe(ONE_HUNDREDTH)
    // the depositor can find the note later
    const found = [extData.encryptedOutput1, extData.encryptedOutput2].filter((data) => {
      try {
        return Utxo.decrypt(keypair, data, 0).amount === ONE_HUNDREDTH
      } catch {
        return false
      }
    })
    expect(found).toHaveLength(1)

    const sender = '0x00000000000000000000000000000000000d3a05'
    const data = encodeEthereumDeposit({ args, extData, register: false, owner: sender, keypair })
    // calldata carries the pool as receiver and the exact proof
    const [receiver, payload] = Object.values(decodeParameters(['address', 'bytes'], '0x' + data.slice(10)))
    expect(receiver).toBe(NOVA_POOL)
    expect(payload.length).toBeGreaterThan(1000)

    // as the app does: estimate (with the sender funded), add the margin, then the call must pass
    const tx = { from: sender, to: NOVA_L1_UNWRAPPER, data, value: '0x' + ONE_HUNDREDTH.toString(16) }
    const funded = { [sender]: { balance: '0x56BC75E2D63100000' } }
    const estimate = await ethRpc('eth_estimateGas', tx, funded)
    expect(estimate.error).toBeUndefined()
    const gas = withGasMargin(estimate.result)
    // the original app's fixed 310k is not enough any more
    expect(gas).toBeGreaterThan(310000n)
    expect(gas).toBeLessThan(2000000n)

    const result = await ethRpc('eth_call', { ...tx, gas: '0x' + gas.toString(16) }, funded)
    expect(result.error).toBeUndefined()
  }, 180000)

  it('rejects amounts above the pool limit before proving', async () => {
    await expect(
      buildDeposit({ keypair: new Keypair(), amount: 11n * 10n ** 18n, proveFn: proveLocal })
    ).rejects.toThrow(/at most 10 ETH/)
  }, 60000)

  it('encodes a registration L1Unwrapper accepts from the owner only (eth_call)', async () => {
    const owner = '0x00000000000000000000000000000000000d3a05'
    const keypair = new Keypair()
    const data = encodeRegistration({ owner, keypair })

    expect(data.slice(0, 10)).toBe(keccak256('register((address,bytes))').slice(0, 10))
    expect(data).toContain(keypair.address().slice(2))
    expect((await ethRpc('eth_call', { from: owner, to: NOVA_L1_UNWRAPPER, data })).error).toBeUndefined()
    // "only owner can be registered"
    const other = await ethRpc('eth_call', {
      from: '0x000000000000000000000000000000000000bEEF',
      to: NOVA_L1_UNWRAPPER,
      data
    })
    expect(other.error?.message).toMatch(/revert/)
  }, 60000)

  it('reads the Omnibridge limits', async () => {
    const web3 = createWeb3(ETH_RPC)
    expect(await isWithinBridgeLimit(web3, ONE_HUNDREDTH)).toBe(true)
    expect(await isWithinBridgeLimit(web3, 10n ** 30n)).toBe(false)
  }, 60000)

  it('encodes the Gnosis-side approve and transact calls', () => {
    expect(encodeWethApproval(5n).slice(0, 10)).toBe('0x095ea7b3')
    const args = {
      proof: '0x' + '00'.repeat(256),
      root: '0x' + '11'.repeat(32),
      inputNullifiers: ['0x' + '22'.repeat(32), '0x' + '33'.repeat(32)],
      outputCommitments: ['0x' + '44'.repeat(32), '0x' + '55'.repeat(32)],
      publicAmount: '0x' + '00'.repeat(31) + '05',
      extDataHash: '0x' + '66'.repeat(32)
    }
    const extData = {
      recipient: '0x0000000000000000000000000000000000000000',
      extAmount: 5n,
      relayer: '0x0000000000000000000000000000000000000000',
      fee: 0n,
      encryptedOutput1: '0x01',
      encryptedOutput2: '0x02',
      isL1Withdrawal: false,
      l1Fee: 0n
    }
    const selector = keccak256(
      'transact((bytes,bytes32,bytes32[],bytes32[2],uint256,bytes32),(address,int256,address,uint256,bytes,bytes,bool,uint256))'
    ).slice(0, 10)
    const calldata = encodeTransact({ args, extData })
    expect(calldata.slice(0, 10)).toBe(selector)
    expect(calldata).toContain('11'.repeat(32)) // the root
  })
})
