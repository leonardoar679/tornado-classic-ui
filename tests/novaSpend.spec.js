// @vitest-environment node
/**
 * Nova transfers and withdrawals.
 *
 * Spending needs notes in the pool. These tests put notes owned by a test account into a
 * tree of height 23 and spend them; the live TornadoPool on Gnosis (eth_call, nothing is
 * broadcast) verifies each proof. verifyProof checks everything except whether the root is
 * on-chain, which tests/novaSync.spec.js covers (the synced tree's root is a known root).
 */
import fs from 'node:fs'
import Jszip from 'jszip'
import { beforeAll, describe, expect, it } from 'vitest'

import { FIELD_SIZE } from '@/services/nova/constants.js'
import { Keypair, toFixedHex } from '@/services/nova/keypair.js'
import { withPool } from '@/services/nova/pool.js'
import { prove } from '@/services/nova/prover.js'
import { getRelayerFee, serializeTransaction } from '@/services/nova/relayer.js'
import { decryptNotes } from '@/services/nova/scan.js'
import { buildSpend, getL1Fee, getMaxAmount, getSpendable, selectInputs } from '@/services/nova/spend.js'
import { buildTree } from '@/services/nova/tree.js'
import { Utxo } from '@/services/nova/utxo.js'

const ETH = 10n ** 18n
const RELAYER = '0x9EDde74078Fba110c22922a925f653BCF1F60121'
const RECIPIENT = '0x000000000000000000000000000000000000bEEF'

let files
const proveLocal = (input, n) => prove(input, n, files[n])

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

const verify = (args) => withPool((pool) => pool.methods.verifyProof(args).call())

beforeAll(async () => {
  files = {}
  for (const n of [2, 16]) {
    const load = async (kind) =>
      (await Jszip.loadAsync(fs.readFileSync(`static/nova-circuits/transaction${n}.${kind}.zip`)))
        .file(`transaction${n}.${kind}`)
        .async('uint8array')
    files[n] = { wasm: await load('wasm'), zkey: await load('zkey') }
  }
}, 60000)

describe('fees and note selection', () => {
  it('computes the bridge fee like the original app (0.0085 ETH at <= 20 gwei)', () => {
    expect(getL1Fee(1000000000n)).toBe(8500000000000000n)
    expect(getL1Fee(50000000000n)).toBe(350000n * 50000000000n + 1500000000000000n)
  })

  it('offers relayers at least their service fee plus gas, with margin', () => {
    const relayer = { serviceFee: { transfer: '10000000000', withdrawal: 0.05 } }
    const gasPrice = 2000000000n // 2 gwei xDAI
    const withdraw = getRelayerFee({ relayer, type: 'withdraw', amount: ETH, gasPrice })
    // exactly 0.05% of 1 ETH (0.0005 ETH) plus the gas part with its margin:
    // 2 gwei x 2M gas = 0.004 xDAI, priced at 1/500 ETH = 0.000008 ETH, x 1.5
    expect(withdraw).toBe(500000000000000n + 12000000000000n)
    const transfer = getRelayerFee({ relayer, type: 'transfer', amount: ETH, gasPrice })
    expect(transfer).toBeGreaterThan(10000000000n)
  })

  it('computes a Max that, with its own fee, fits in the 16 largest notes', () => {
    const relayer = { serviceFee: { transfer: '10000000000', withdrawal: 0.05 } }
    const gasPrice = 2000000000n
    const amounts = [...Array(20).keys()].map((i) => BigInt(i + 1) * 10n ** 16n) // 0.01..0.20 ETH
    const spendable = getSpendable(amounts)
    expect(spendable).toBe([...Array(16).keys()].reduce((s, i) => s + BigInt(i + 5) * 10n ** 16n, 0n))

    for (const type of ['withdraw', 'transfer']) {
      const fee = getRelayerFee({ relayer, type, amount: spendable, gasPrice })
      const max = getMaxAmount({ spendable, fee, cushion: 10n ** 13n })
      const feeForMax = getRelayerFee({ relayer, type, amount: max, gasPrice })
      expect(max + feeForMax).toBeLessThanOrEqual(spendable)
      expect(spendable - max - feeForMax).toBeLessThan(10n ** 15n) // leaves almost nothing behind
    }
    expect(getMaxAmount({ spendable: 5n, fee: 10n })).toBe(0n)
  })

  it('spends the largest notes first and explains when it cannot', () => {
    const owner = new Keypair()
    const notes = [3n, 9n, 1n, 5n].map((amount, index) => new Utxo({ amount, keypair: owner, index }))
    expect(selectInputs(notes, 10n).map((n) => n.amount)).toEqual([9n, 5n])
    expect(() => selectInputs(notes, 100n)).toThrow(/Not enough/)
  })

  it('serializes for the relayer exactly as its validator requires', () => {
    // patterns from tornado-pool-relayer src/modules/api/api.validator.ts
    const proofType = /^0x[a-fA-F0-9]{512}$/
    const bytes32Type = /^0x[a-fA-F0-9]{64}$/
    const externalAmountType = /^(0x[a-fA-F0-9]{64}|-0x[a-fA-F0-9]{63})$/
    const encryptedOutputType = /^0x[a-fA-F0-9]{312}$/

    const owner = new Keypair()
    const extData = {
      recipient: RECIPIENT,
      extAmount: -123n * 10n ** 15n,
      relayer: RELAYER,
      fee: 5n * 10n ** 14n,
      encryptedOutput1: new Utxo({ amount: 1n, keypair: owner }).encrypt(),
      encryptedOutput2: new Utxo({ amount: 0n, keypair: owner }).encrypt(),
      isL1Withdrawal: true,
      l1Fee: 8500000000000000n
    }
    const args = {
      proof: '0x' + 'ab'.repeat(256),
      root: toFixedHex(1n),
      inputNullifiers: [toFixedHex(2n), toFixedHex(3n)],
      outputCommitments: [toFixedHex(4n), toFixedHex(5n)],
      publicAmount: toFixedHex(FIELD_SIZE - 1n),
      extDataHash: toFixedHex(6n)
    }
    const { args: a, extData: e } = serializeTransaction({ args, extData })

    expect(e.extAmount).toMatch(externalAmountType)
    expect(BigInt(e.extAmount.replace('-', ''))).toBe(123n * 10n ** 15n)
    expect(e.fee).toMatch(bytes32Type)
    expect(e.l1Fee).toMatch(bytes32Type)
    expect(e.encryptedOutput1).toMatch(encryptedOutputType)
    expect(e.encryptedOutput2).toMatch(encryptedOutputType)
    expect(a.proof).toMatch(proofType)
    expect(serializeTransaction({ args, extData: { ...extData, extAmount: 7n } }).extData.extAmount).toMatch(
      externalAmountType
    )
  })
})

describe('spend proofs accepted by the live pool (eth_call)', () => {
  it('withdraws to Gnosis through a relayer, with change back to the owner (2 inputs)', async () => {
    const owner = new Keypair()
    const { tree, notes } = poolWithNotes(owner, [ETH / 2n, ETH / 4n, ETH / 10n])
    const fee = 5n * 10n ** 14n

    const { args, extData, inputs, change } = await buildSpend({
      keypair: owner,
      unspent: notes,
      tree,
      amount: ETH / 2n,
      fee,
      recipient: RECIPIENT,
      relayer: RELAYER,
      proveFn: proveLocal
    })

    expect(inputs).toHaveLength(2) // 0.5 + 0.25 cover 0.5 + fee
    expect(change).toBe(ETH / 4n - fee)
    expect(extData.extAmount).toBe(-(ETH / 2n))
    expect(BigInt(args.publicAmount)).toBe(FIELD_SIZE - (ETH / 2n + fee))
    expect(await verify(args)).toBe(true)

    // the change note is the owner's (the padding output belongs to a random key)
    const mine = decryptNotes(owner.privkey, [
      { index: 0, encryptedOutput: extData.encryptedOutput1 },
      { index: 1, encryptedOutput: extData.encryptedOutput2 }
    ])
    expect(mine.map((n) => BigInt(n.amount))).toEqual([ETH / 4n - fee])
  }, 180000)

  it('withdraws to Ethereum with the bridge fee, spending 3 notes (16-input circuit)', async () => {
    const owner = new Keypair()
    const { tree, notes } = poolWithNotes(owner, [ETH / 10n, ETH / 10n, ETH / 10n])
    const l1Fee = getL1Fee(10n ** 9n)

    const { args, extData, inputs } = await buildSpend({
      keypair: owner,
      unspent: notes,
      tree,
      amount: (ETH * 25n) / 100n,
      fee: 0n,
      recipient: RECIPIENT,
      isL1Withdrawal: true,
      l1Fee,
      proveFn: proveLocal
    })

    expect(inputs).toHaveLength(3)
    expect(args.inputNullifiers).toHaveLength(16)
    expect(extData.isL1Withdrawal).toBe(true)
    expect(extData.l1Fee).toBe(l1Fee)
    expect(await verify(args)).toBe(true)
  }, 180000)

  it('transfers privately to another Nova address (extAmount 0, recipient can decrypt)', async () => {
    const owner = new Keypair()
    const friend = new Keypair()
    const { tree, notes } = poolWithNotes(owner, [ETH])
    const fee = 10n ** 10n

    const { args, extData } = await buildSpend({
      keypair: owner,
      unspent: notes,
      tree,
      amount: ETH / 3n,
      fee,
      recipientKeypair: Keypair.fromAddress(friend.address()),
      relayer: RELAYER,
      proveFn: proveLocal
    })

    expect(extData.extAmount).toBe(0n)
    expect(extData.recipient).toBe('0x0000000000000000000000000000000000000000')
    expect(await verify(args)).toBe(true)

    const received = decryptNotes(friend.privkey, [
      { index: 0, encryptedOutput: extData.encryptedOutput1 },
      { index: 1, encryptedOutput: extData.encryptedOutput2 }
    ])
    expect(received.map((n) => BigInt(n.amount))).toEqual([ETH / 3n])
  }, 180000)

  it('rejects a withdrawal to Ethereum that does not cover the bridge fee', async () => {
    const owner = new Keypair()
    const { tree, notes } = poolWithNotes(owner, [ETH])
    await expect(
      buildSpend({
        keypair: owner,
        unspent: notes,
        tree,
        amount: 10n ** 15n,
        recipient: RECIPIENT,
        isL1Withdrawal: true,
        l1Fee: getL1Fee(0n),
        proveFn: proveLocal
      })
    ).rejects.toThrow(/bridge fee/)
  })
})
