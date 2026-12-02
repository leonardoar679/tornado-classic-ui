/**
 * Pool state and account balance:
 *  1. syncPool(): stored events + new ones from Gnosis RPC (with overlap, deduplicated)
 *  2. the commitment tree, rebuilt in a worker, whose root must be known to the pool
 *  3. scanAccount(): the account's notes, verified against their on-chain commitments,
 *     minus spent ones
 */
import { NOVA_POOL_DEPLOY_BLOCK } from './constants.js'
import { fetchNovaEvents } from './events.js'
import { Keypair, toFixedHex } from './keypair.js'
import { isKnownRoot } from './pool.js'
import * as storage from './storage.js'
import { assertContiguous, rootHex } from './tree.js'
import { Utxo } from './utxo.js'
import { buildTreeInWorker, decryptNotesInWorkers } from './workers.js'

// re-read this many blocks on every sync: covers RPCs whose log index lags the head
const SYNC_OVERLAP_BLOCKS = 1000

/**
 * @param {(progress: object) => void} [onProgress]
 * @returns {Promise<{commitments: object[], nullifiers: Set<string>, lastBlock: number}>}
 */
export async function syncPool({ onProgress } = {}) {
  const [meta, storedCommitments, storedNullifiers] = await Promise.all([
    storage.get('meta', 'events'),
    storage.getAll('commitments'),
    storage.getAll('nullifiers')
  ])
  storedCommitments.sort((a, b) => a.index - b.index)
  assertContiguous(storedCommitments, 0)

  const fromBlock = meta
    ? Math.max(NOVA_POOL_DEPLOY_BLOCK, meta.lastBlock - SYNC_OVERLAP_BLOCKS)
    : NOVA_POOL_DEPLOY_BLOCK
  const fresh = await fetchNovaEvents({ fromBlock, onProgress })

  const newCommitments = fresh.commitments.filter((c) => c.index >= storedCommitments.length)
  assertContiguous(newCommitments, storedCommitments.length)

  const nullifiers = new Set(storedNullifiers.map((n) => n.nullifier))
  const newNullifiers = fresh.nullifiers.filter((n) => !nullifiers.has(n.nullifier))
  newNullifiers.forEach((n) => nullifiers.add(n.nullifier))

  await storage.saveEvents({
    commitments: newCommitments,
    nullifiers: newNullifiers,
    lastBlock: fresh.lastBlock
  })

  return { commitments: storedCommitments.concat(newCommitments), nullifiers, lastBlock: fresh.lastBlock }
}

/** Builds the tree and checks the pool knows its root (proofs against it will be accepted). */
export async function buildVerifiedTree(commitments) {
  const tree = await buildTreeInWorker(commitments)
  if (!(await isKnownRoot(rootHex(tree)))) {
    throw new Error('Nova data is out of sync with the pool (unknown Merkle root). Please try again.')
  }
  return tree
}

const accountId = (keypair) => toFixedHex(keypair.pubkey)

async function loadAccountCache(keypair) {
  const record = await storage.get('accounts', accountId(keypair))
  if (!record) {
    return { scannedTo: 0, notes: [] }
  }
  try {
    return JSON.parse(keypair.decrypt(record.data).toString('utf8'))
  } catch {
    return { scannedTo: 0, notes: [] }
  }
}

async function saveAccountCache(keypair, cache) {
  await storage.put('accounts', {
    id: accountId(keypair),
    data: keypair.encrypt(Buffer.from(JSON.stringify(cache), 'utf8'))
  })
}

/**
 * The account's notes. A decrypted note only counts when it recomputes to the commitment
 * actually stored at its index: anyone can encrypt garbage to a public key, but nobody can
 * fake a note that matches an on-chain commitment.
 * @param {Keypair} keypair with private key
 * @param {Array<{index: number, commitment: string, encryptedOutput: string}>} commitments all pool leaves
 * @param {Set<string>} nullifiers spent nullifiers (0x-hex)
 */
export async function scanAccount({ keypair, commitments, nullifiers, onProgress }) {
  const cache = await loadAccountCache(keypair)
  const pending = commitments.slice(cache.scannedTo)

  const decrypted = await decryptNotesInWorkers(
    keypair.privkey,
    pending.map(({ index, encryptedOutput }) => ({ index, encryptedOutput })),
    onProgress
  )
  const verified = decrypted.filter((note) => {
    const utxo = new Utxo({
      amount: BigInt(note.amount),
      blinding: BigInt(note.blinding),
      keypair,
      index: note.index
    })
    return toFixedHex(utxo.getCommitment()) === toFixedHex(commitments[note.index].commitment)
  })

  const notes = [...cache.notes, ...verified]
  await saveAccountCache(keypair, { scannedTo: commitments.length, notes })

  const utxos = notes.map(
    (note) =>
      new Utxo({ amount: BigInt(note.amount), blinding: BigInt(note.blinding), keypair, index: note.index })
  )
  const unspent = utxos.filter((utxo) => utxo.amount > 0n && !nullifiers.has(toFixedHex(utxo.getNullifier())))
  return {
    utxos,
    unspent,
    balance: unspent.reduce((sum, utxo) => sum + utxo.amount, 0n)
  }
}

export { Keypair }
