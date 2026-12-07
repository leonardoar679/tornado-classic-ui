/**
 * Tornado Cash Nova at 0.1, 1, 10 and 100 ETH, against the live contracts (eth_call only).
 *
 * Deposits, built by the app's buildDeposit (which has the live pool verify the proof):
 *  - on Gnosis Chain: TornadoPool.transact from an account holding WETH succeeds;
 *  - from Ethereum: L1Unwrapper.wrapAndRelayTokens with the ETH succeeds on Ethereum, and the
 *    transaction the bridge delivers (onTransact, run by the pool on arrival) succeeds on
 *    Gnosis; a failure there would send the funds to the multisig, so this is the one to check;
 *  - above the pool limit (10 ETH) the app refuses before proving.
 * Spends of notes worth the amount (100 ETH takes 11 notes: the 16-input circuit), built by
 * the app's buildSpend: transact succeeds for a relayed withdrawal to Gnosis Chain, a relayed
 * withdrawal to Ethereum through the bridge, and a private transfer. The notes sit in a test
 * tree whose root is put in the pool's root history, and the pool holds their funds.
 */
import fs from 'node:fs'

import Jszip from 'jszip'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { encodeFunctionCall } from 'web3-eth-abi'

import { NOVA_L1_UNWRAPPER, NOVA_POOL, NOVA_WETH } from '@/services/nova/constants.js'
import { buildDeposit, encodeEthereumDeposit, encodeTransact } from '@/services/nova/deposit.js'
import { Keypair, toFixedHex } from '@/services/nova/keypair.js'
import { NOVA_POOL_ABI } from '@/services/nova/pool.js'
import { prove } from '@/services/nova/prover.js'
import { buildSpend, getL1Fee } from '@/services/nova/spend.js'
import { buildTree } from '@/services/nova/tree.js'
import { Utxo } from '@/services/nova/utxo.js'
import { randomBN } from '@/utils/index.js'

import { createOverrideRpc, FUNDS, hex32, mappingSlot } from './overrideRpc.js'

const ETH = 10n ** 18n
const AMOUNTS = ['0.1', '1', '10', '100']
const toWei = (eth) => (BigInt(Math.round(Number(eth) * 1000)) * ETH) / 1000n
const randomAddress = () => toFixedHex(randomBN(20), 20)
const ACCOUNT = randomAddress()
const RECIPIENT = randomAddress()
const RELAYER = randomAddress()
const RELAYER_FEE = ETH / 1000n

const rpc = createOverrideRpc()
const onTransactAbi = { ...NOVA_POOL_ABI.find((f) => f.name === 'transact'), name: 'onTransact' }
const report = []
let files
const proveLocal = (input, n) => prove(input, n, files[n])

beforeAll(async () => {
  files = {}
  for (const n of [2, 16]) {
    const load = async (kind) =>
      (await Jszip.loadAsync(fs.readFileSync(`static/nova-circuits/transaction${n}.${kind}.zip`)))
        .file(`transaction${n}.${kind}`)
        .async('uint8array')
    files[n] = { wasm: await load('wasm'), zkey: await load('zkey') }
  }
  rpc.fund(ACCOUNT)
}, 120000)

afterAll(() => {
  if (process.env.LIVE_REPORT_DIR) {
    fs.writeFileSync(
      `${process.env.LIVE_REPORT_DIR}/nova.md`,
      [
        '| amount | case | result |',
        '|---|---|---|',
        ...report.map((r) => `| ${r.amount} ETH | ${r.case} | ${r.result} |`)
      ].join('\n') + '\n'
    )
  }
})

/** WETH on Gnosis for `owner` (and its allowance for the pool), and extra WETH in the pool. */
async function wethOverride({ owner, poolExtra = 0n }) {
  const weth = NOVA_WETH[100]
  const slots = await rpc.getTokenSlots(100, weth)
  const stateDiff = {}
  if (owner) {
    stateDiff[mappingSlot(owner, slots.balance)] = hex32(FUNDS)
    stateDiff[mappingSlot(NOVA_POOL, mappingSlot(owner, slots.allowance))] = hex32(2n ** 256n - 1n)
  }
  if (poolExtra) {
    const held = BigInt(
      await rpc.upstream(100, 'eth_call', [
        { to: weth, data: '0x70a08231' + NOVA_POOL.slice(2).padStart(64, '0') },
        'latest'
      ])
    )
    stateDiff[mappingSlot(NOVA_POOL, slots.balance)] = hex32(held + poolExtra)
  }
  return { [weth]: { stateDiff } }
}

/** A tree where `owner` holds notes of `amounts` among other leaves. */
function poolWithNotes(owner, amounts) {
  const leaves = []
  const notes = []
  for (const amount of amounts) {
    leaves.push({ index: leaves.length, commitment: toFixedHex(new Utxo({ amount: 1n }).getCommitment()) })
    const note = new Utxo({ amount, keypair: owner, index: leaves.length })
    notes.push(note)
    leaves.push({ index: leaves.length, commitment: toFixedHex(note.getCommitment()) })
  }
  return { tree: buildTree(leaves), notes }
}

const call = (netId, tx, extra) => rpc.handle(netId, { method: 'eth_call', params: [tx, 'latest', extra] })

describe('Nova at 0.1, 1, 10 and 100 ETH (live, nothing is sent)', () => {
  for (const amountEth of AMOUNTS) {
    const amount = toWei(amountEth)

    it(`deposits ${amountEth} ETH from Gnosis Chain and from Ethereum`, async () => {
      const owner = new Keypair()
      if (amount > 10n * ETH) {
        await expect(buildDeposit({ keypair: owner, amount, proveFn: proveLocal })).rejects.toThrow(
          /at most 10 ETH/
        )
        report.push({
          amount: amountEth,
          case: 'deposit',
          result: 'refused before proving: above the 10 ETH pool limit'
        })
        return
      }
      const deposit = await buildDeposit({ keypair: owner, amount, proveFn: proveLocal })

      await call(
        100,
        { from: ACCOUNT, to: NOVA_POOL, data: encodeTransact(deposit) },
        await wethOverride({ owner: ACCOUNT })
      )
      report.push({ amount: amountEth, case: 'deposit on Gnosis Chain (WETH)', result: 'ok' })

      const data = encodeEthereumDeposit({ ...deposit })
      await call(1, { from: ACCOUNT, to: NOVA_L1_UNWRAPPER, data, value: '0x' + amount.toString(16) })
      // what the bridge delivers: the pool runs the same transaction on arrival
      await call(100, {
        from: NOVA_POOL,
        to: NOVA_POOL,
        data: encodeFunctionCall(onTransactAbi, [deposit.args, deposit.extData])
      })
      report.push({ amount: amountEth, case: 'deposit from Ethereum (bridge + arrival)', result: 'ok' })

      if (amountEth === AMOUNTS[0]) {
        // the arrival check means something: tampered data is refused
        const tampered = { ...deposit.extData, recipient: RECIPIENT }
        await expect(
          call(100, {
            from: NOVA_POOL,
            to: NOVA_POOL,
            data: encodeFunctionCall(onTransactAbi, [deposit.args, tampered])
          })
        ).rejects.toThrow(/external data hash/i)
      }
    }, 600000)

    it(`withdraws and transfers ${amountEth} ETH`, async () => {
      const owner = new Keypair()
      // 100 ETH needs 10 notes of 10 ETH (the per-deposit limit), plus one for the fee
      const big = amount > 10n * ETH
      const amounts = big ? [...Array(10).fill(10n * ETH), ETH / 100n] : [amount, ETH / 100n]
      const { tree, notes } = poolWithNotes(owner, amounts)
      const rootOverride = async (root) => {
        const { slot } = await rpc.getRootSlot(100, NOVA_POOL)
        return { [NOVA_POOL]: { stateDiff: { [slot]: root } } }
      }
      const simulate = async (spend, label) => {
        const extra = {
          ...(await wethOverride({ poolExtra: 200n * ETH })),
          ...(await rootOverride(spend.args.root))
        }
        await call(100, { from: RELAYER, to: NOVA_POOL, data: encodeTransact(spend) }, extra)
        report.push({ amount: amountEth, case: label, result: `ok (${spend.inputs.length} notes spent)` })
      }

      const common = {
        keypair: owner,
        unspent: notes,
        tree,
        amount,
        fee: RELAYER_FEE,
        relayer: RELAYER,
        proveFn: proveLocal
      }
      const toGnosis = await buildSpend({ ...common, recipient: RECIPIENT })
      await simulate(toGnosis, 'withdraw to Gnosis Chain (relayer)')
      if (amountEth === AMOUNTS[0]) {
        // and the spends mean something: without the notes' root the pool refuses
        await expect(
          call(
            100,
            { from: RELAYER, to: NOVA_POOL, data: encodeTransact(toGnosis) },
            await wethOverride({ poolExtra: 200n * ETH })
          )
        ).rejects.toThrow(/merkle root/i)
      }
      await simulate(
        await buildSpend({
          ...common,
          recipient: RECIPIENT,
          isL1Withdrawal: true,
          l1Fee: getL1Fee(10n ** 9n)
        }),
        'withdraw to Ethereum (relayer, bridge)'
      )
      await simulate(
        await buildSpend({ ...common, recipientKeypair: Keypair.fromAddress(new Keypair().address()) }),
        'private transfer (relayer)'
      )
    }, 1200000)
  }
})
