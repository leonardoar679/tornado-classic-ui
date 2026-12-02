// @vitest-environment node
/**
 * Tornado Nova core: Poseidon, account keys, UTXOs, transaction building and proofs.
 *
 * The "live pool" tests prove transactions with the official artifacts in static/nova-circuits and
 * ask the real TornadoPool on Gnosis Chain whether it accepts them, via eth_call only:
 * nothing is broadcast and no funds are involved.
 */
import fs from 'node:fs'
import Jszip from 'jszip'
import { mnemonicToEntropy } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { decodeParameters } from 'web3-eth-abi'
import { sign } from 'web3-eth-accounts'
import { beforeAll, describe, expect, it } from 'vitest'

import networkConfig from '@/networkConfig.js'
import { createWeb3 } from '@/utils/web3.js'
import { FIELD_SIZE, NOVA_POOL, NOVA_SIGN_MESSAGE, NOVA_ZERO_VALUE } from '@/services/nova/constants.js'
import { poseidon } from '@/services/nova/poseidon.js'
import {
  Keypair,
  privateKeyFromEntropy,
  privateKeyFromSignature,
  toFixedHex
} from '@/services/nova/keypair.js'
import { Utxo } from '@/services/nova/utxo.js'
import { encodeTransactData, getPublicAmount, prepareTransaction } from '@/services/nova/transaction.js'
import { prove } from '@/services/nova/prover.js'

describe('Nova Poseidon (tornadocash/circomlib@d20d534, 35 partial rounds)', () => {
  it('matches the pool hasher contract and the circuit zero leaf', () => {
    // values returned by the hasher at 0x94c92f096437ab9958fc0a37f09348f30389ae79 on Gnosis
    expect(poseidon([123456789n, 987654321n])).toBe(
      5679464407691548178155519498892385790188659406174288829619315390217844900112n
    )
    expect(poseidon([2n ** 250n + 7n, 31337n])).toBe(
      18025475075105151214118241213466028973144223509448175790229128839346516604976n
    )
    // zeroLeaf constant in circuits/transaction2.circom
    expect(poseidon([NOVA_ZERO_VALUE, NOVA_ZERO_VALUE])).toBe(
      11850551329423159860688778991827824730037759162201783566284850822760196767874n
    )
  })

  it('reduces inputs modulo the field and rejects unsupported arity', () => {
    expect(poseidon([FIELD_SIZE + 1n])).toBe(poseidon([1n]))
    expect(() => poseidon([])).toThrow()
    expect(() => poseidon([1, 2, 3, 4, 5])).toThrow()
  })
})

describe('Nova account key', () => {
  it("derives keys like the original app: entropy -> mnemonic -> m/44'/60'/0'/0/0", () => {
    // well-known vector: "test test ... junk" -> 0xf39F...2266
    const entropy = mnemonicToEntropy('test test test test test test test test test test test junk', wordlist)
    expect(privateKeyFromEntropy(entropy)).toBe(
      '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
    )
  })

  it('is deterministic per signature and differs between signatures', () => {
    const sig = '0x' + 'ab'.repeat(65)
    expect(privateKeyFromSignature(sig)).toBe(privateKeyFromSignature(sig))
    expect(privateKeyFromSignature(sig)).not.toBe(privateKeyFromSignature('0x' + 'ac'.repeat(65)))
  })

  it('keeps deriving the same account for a known wallet (regression vector)', () => {
    // Hardhat account #0 signs the Nova message (RFC 6979: deterministic). The browser
    // build derived this same address. A change here would lock users out of their notes.
    const { signature } = sign(
      NOVA_SIGN_MESSAGE,
      '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
    )
    expect(signature).toBe(
      '0x0b1c50a91b167f5f560e0cabc7b7d1631594eb371f56c5b8f5e4b9bcce323b7500d9ae195a294df37541745c7f2aa91f20401429589450f6d00f49d1d3d744aa1c'
    )
    expect(Keypair.fromSignature(signature).address()).toBe(
      '0x298c06a2854af344fdcd4eb8b69bd1af2360311c5bb7d5dd44c107a70cbfca482b8bc7f65c12e866d2fedd8aa9e6ad28897dbceac42dc82299eb6b651f15c773'
    )
  })

  it('exposes a 130-char address that round-trips to a public-only keypair', () => {
    const keypair = new Keypair()
    const address = keypair.address()

    expect(address).toMatch(/^0x[0-9a-f]{128}$/)
    expect(keypair.pubkey).toBe(poseidon([BigInt(keypair.privkey)]))

    const pub = Keypair.fromAddress(address)
    expect(pub.privkey).toBeNull()
    expect(pub.pubkey).toBe(keypair.pubkey)
    expect(pub.address()).toBe(address)
    expect(() => Keypair.fromAddress('0x1234')).toThrow(/Invalid Nova address/)
  })
})

describe('Nova UTXO', () => {
  it('encrypts for the owner only and decrypts with its index', () => {
    const owner = new Keypair()
    const utxo = new Utxo({ amount: 123456789000000000n, keypair: Keypair.fromAddress(owner.address()) })
    const data = utxo.encrypt()

    const decrypted = Utxo.decrypt(owner, data, 42)
    expect(decrypted.amount).toBe(utxo.amount)
    expect(decrypted.blinding).toBe(utxo.blinding)
    expect(decrypted.index).toBe(42)
    expect(decrypted.getCommitment()).toBe(utxo.getCommitment())
    expect(() => Utxo.decrypt(new Keypair(), data, 42)).toThrow()
  })

  it('computes commitment and nullifier as the circuit does', () => {
    const keypair = new Keypair()
    const utxo = new Utxo({ amount: 5n, keypair, index: 7 })
    const commitment = poseidon([5n, keypair.pubkey, utxo.blinding])

    expect(utxo.getCommitment()).toBe(commitment)
    expect(utxo.getNullifier()).toBe(
      poseidon([commitment, 7, poseidon([BigInt(keypair.privkey), commitment, 7])])
    )
    expect(() => new Utxo({ amount: 5n, keypair }).getNullifier()).toThrow(/index/)
  })

  it('wraps negative public amounts into the field like calculatePublicAmount', () => {
    expect(getPublicAmount(10n, 3n)).toBe(7n)
    expect(getPublicAmount(-10n, 3n)).toBe(FIELD_SIZE - 13n)
  })
})

describe('Nova transactions against the live pool (Gnosis Chain, eth_call only)', () => {
  const files = {}
  let pool
  let root

  const loadArtifact = async (name) => {
    const zip = await Jszip.loadAsync(fs.readFileSync(`static/nova-circuits/${name}.zip`))
    return zip.file(name).async('uint8array')
  }
  const proveLocal = async (input, inputCount) => prove(input, inputCount, files[inputCount])

  beforeAll(async () => {
    for (const n of [2, 16]) {
      files[n] = {
        wasm: await loadArtifact(`transaction${n}.wasm`),
        zkey: await loadArtifact(`transaction${n}.zkey`)
      }
    }
    const rpc = Object.values(networkConfig.netId100.rpcUrls)
      .map((r) => r.url)
      .find((url) => url.includes('publicnode'))
    const web3 = createWeb3(rpc)
    pool = new web3.eth.Contract(POOL_ABI, NOVA_POOL)
    root = await pool.methods.getLastRoot().call()
  }, 120000)

  for (const inputCount of [2, 16]) {
    it(`${inputCount}-input proof is accepted and transact() would succeed`, async () => {
      const inputs = Array.from({ length: inputCount }, () => new Utxo())
      const { args, extData } = await prepareTransaction({ inputs, root, prove: proveLocal })

      expect(args.inputNullifiers).toHaveLength(inputCount)
      expect(extData.extAmount).toBe(0n)
      expect(await pool.methods.verifyProof(args).call()).toBe(true)
      // reverts with the pool's reason if root, extDataHash, publicAmount or proof are wrong
      await pool.methods.transact(args, extData).call({ from: '0x000000000000000000000000000000000000dEaD' })
    }, 120000)
  }

  it('proves a deposit-shaped transaction (publicAmount = deposited amount)', async () => {
    const owner = new Keypair()
    const amount = 100000000000000000n // 0.1 ETH
    const { args, extData } = await prepareTransaction({
      outputs: [new Utxo({ amount, keypair: owner })],
      root,
      prove: proveLocal
    })

    expect(extData.extAmount).toBe(amount)
    expect(BigInt(args.publicAmount)).toBe(amount)
    expect(await pool.methods.verifyProof(args).call()).toBe(true)

    // the owner can find the new note in the encrypted outputs
    const mine = [extData.encryptedOutput1, extData.encryptedOutput2]
      .map((data) => {
        try {
          return Utxo.decrypt(owner, data, 0)
        } catch {
          return null
        }
      })
      .filter(Boolean)
    expect(mine.map((u) => u.amount)).toEqual([amount])

    // the bridged-deposit payload decodes back to the same proof and data
    const decoded = decodeParameters(
      [
        'tuple(bytes,bytes32,bytes32[],bytes32[2],uint256,bytes32)',
        'tuple(address,int256,address,uint256,bytes,bytes,bool,uint256)'
      ],
      encodeTransactData({ args, extData })
    )
    expect(decoded[0][0]).toBe(args.proof)
    expect(BigInt(decoded[1][1])).toBe(amount)
    expect(toFixedHex(decoded[0][5])).toBe(args.extDataHash)
  }, 120000)
})

const PROOF_COMPONENTS = [
  { name: 'proof', type: 'bytes' },
  { name: 'root', type: 'bytes32' },
  { name: 'inputNullifiers', type: 'bytes32[]' },
  { name: 'outputCommitments', type: 'bytes32[2]' },
  { name: 'publicAmount', type: 'uint256' },
  { name: 'extDataHash', type: 'bytes32' }
]
const EXT_DATA_COMPONENTS = [
  { name: 'recipient', type: 'address' },
  { name: 'extAmount', type: 'int256' },
  { name: 'relayer', type: 'address' },
  { name: 'fee', type: 'uint256' },
  { name: 'encryptedOutput1', type: 'bytes' },
  { name: 'encryptedOutput2', type: 'bytes' },
  { name: 'isL1Withdrawal', type: 'bool' },
  { name: 'l1Fee', type: 'uint256' }
]
const POOL_ABI = [
  {
    name: 'getLastRoot',
    type: 'function',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'bytes32' }]
  },
  {
    name: 'verifyProof',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: '_args', type: 'tuple', components: PROOF_COMPONENTS }],
    outputs: [{ name: '', type: 'bool' }]
  },
  {
    name: 'transact',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: '_args', type: 'tuple', components: PROOF_COMPONENTS },
      { name: '_extData', type: 'tuple', components: EXT_DATA_COMPONENTS }
    ],
    outputs: []
  }
]
