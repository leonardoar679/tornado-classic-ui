// @vitest-environment node
/**
 * Nova pool sync and account scanning.
 * Offline: note decryption, forged/spent note handling, incremental tree.
 * Live (Gnosis Chain, read-only): a full event sync whose tree root the pool knows.
 */
import { describe, expect, it } from 'vitest'

import { scanAccount, syncPool, buildVerifiedTree } from '@/services/nova/account.js'
import { Keypair, toFixedHex } from '@/services/nova/keypair.js'
import { withPool } from '@/services/nova/pool.js'
import { decryptNotes } from '@/services/nova/scan.js'
import { buildTree, extendTree, rootHex } from '@/services/nova/tree.js'
import { Utxo } from '@/services/nova/utxo.js'

const leaf = (utxo, index) => ({
  index,
  commitment: toFixedHex(utxo.getCommitment()),
  encryptedOutput: utxo.encrypt()
})

/** A pool where `owner` holds some notes among other people's. */
function makePool(owner, ownerAmounts, othersCount) {
  const commitments = []
  const ownerUtxos = []
  let i = 0
  for (let k = 0; k < othersCount; k++) {
    commitments.push(leaf(new Utxo({ amount: BigInt(k + 1) }), i++))
    if (k < ownerAmounts.length) {
      const utxo = new Utxo({ amount: ownerAmounts[k], keypair: owner, index: i })
      ownerUtxos.push(utxo)
      commitments.push(leaf(utxo, i++))
    }
  }
  return { commitments, ownerUtxos }
}

describe('note scanning', () => {
  it('decrypts exactly the notes encrypted for the key', () => {
    const owner = new Keypair()
    const { commitments, ownerUtxos } = makePool(owner, [5n, 7n, 11n], 30)

    const found = decryptNotes(owner.privkey, commitments)
    expect(found.map((n) => n.index)).toEqual(ownerUtxos.map((u) => u.index))
    expect(found.map((n) => BigInt(n.amount))).toEqual([5n, 7n, 11n])
    expect(found.map((n) => BigInt(n.blinding))).toEqual(ownerUtxos.map((u) => u.blinding))
  })

  it('counts only notes matching their on-chain commitment, minus spent ones, and resumes from its cache', async () => {
    const owner = new Keypair()
    const { commitments, ownerUtxos } = makePool(owner, [5n, 7n, 11n], 20)

    // someone encrypts a fake 1000-wei note to the owner: its commitment is someone else's
    const forged = new Utxo({ amount: 1000n, keypair: owner })
    commitments.push({
      index: commitments.length,
      commitment: toFixedHex(123n),
      encryptedOutput: forged.encrypt()
    })

    // the 7-wei note was spent
    const nullifiers = new Set([toFixedHex(ownerUtxos[1].getNullifier())])

    const first = await scanAccount({ keypair: owner, commitments, nullifiers })
    expect(first.utxos.map((u) => u.amount)).toEqual([5n, 7n, 11n])
    expect(first.balance).toBe(16n)

    // later: one more note arrives; only the new leaf needs scanning
    const late = new Utxo({ amount: 100n, keypair: owner, index: commitments.length })
    commitments.push(leaf(late, commitments.length))
    const second = await scanAccount({ keypair: owner, commitments, nullifiers })
    expect(second.balance).toBe(116n)
    expect(second.unspent.map((u) => u.index)).toEqual([ownerUtxos[0].index, ownerUtxos[2].index, late.index])
  })
})

describe('commitment tree', () => {
  it('extends incrementally to the same root as a full build, and rejects gaps', () => {
    const { commitments } = makePool(new Keypair(), [], 12)
    const full = buildTree(commitments)
    const grown = extendTree(buildTree(commitments.slice(0, 5)), commitments.slice(5))

    expect(rootHex(grown)).toBe(rootHex(full))
    expect(() => extendTree(buildTree(commitments.slice(0, 5)), commitments.slice(6))).toThrow(/incomplete/)
  })
})

describe('live pool (Gnosis Chain, read-only)', () => {
  it('syncs every commitment and builds a tree whose root the pool knows', async () => {
    const { commitments, nullifiers } = await syncPool()
    const nextIndex = Number(await withPool((pool) => pool.methods.nextIndex().call()))

    expect(commitments.length).toBeGreaterThan(47000)
    expect(commitments.length).toBeLessThanOrEqual(nextIndex)
    expect(nullifiers.size).toBeGreaterThan(60000)
    // kept for the account's note list (links to the transaction that created a note)
    expect(commitments.at(-1).transactionHash).toMatch(/^0x[0-9a-f]{64}$/)

    // throws unless pool.isKnownRoot(root)
    const tree = await buildVerifiedTree(commitments)
    expect(tree.elements).toHaveLength(commitments.length)

    // real encrypted outputs parse; a random key owns none of them
    expect(decryptNotes(new Keypair().privkey, commitments.slice(0, 1000))).toEqual([])
  }, 300000)
})
