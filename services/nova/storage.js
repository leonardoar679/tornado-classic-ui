/**
 * Nova's own IndexedDB database. Kept separate from the classic `tornado_cash_<netId>`
 * databases because those delete every store whenever their schema version changes.
 *
 *  - meta: { key: 'events', lastBlock } sync progress
 *  - commitments: { index, commitment, encryptedOutput } every pool leaf (public data)
 *  - nullifiers: { nullifier } spent notes (public data)
 *  - accounts: { id, data } per-account scan results, encrypted with that account's own
 *    key so the device stores no readable balances or notes
 * Falls back to memory when IndexedDB is unavailable (e.g. private browsing).
 */
import { openDB } from 'idb'

const DB_NAME = 'tornado_nova_100'
const DB_VERSION = 1
const STORES = {
  meta: 'key',
  commitments: 'index',
  nullifiers: 'nullifier',
  accounts: 'id'
}

let dbPromise
const memory = Object.fromEntries(Object.keys(STORES).map((name) => [name, new Map()]))

async function getDb() {
  if (typeof indexedDB === 'undefined') {
    return null
  }
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        for (const [name, keyPath] of Object.entries(STORES)) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath })
          }
        }
      }
    }).catch((err) => {
      console.warn('Nova storage falls back to memory:', err.message)
      return null
    })
  }
  return dbPromise
}

export async function getAll(storeName) {
  const db = await getDb()
  return db ? db.getAll(storeName) : [...memory[storeName].values()]
}

export async function get(storeName, key) {
  const db = await getDb()
  return db ? db.get(storeName, key) : memory[storeName].get(key)
}

export async function put(storeName, value) {
  const db = await getDb()
  if (!db) {
    memory[storeName].set(value[STORES[storeName]], value)
    return
  }
  await db.put(storeName, value)
}

/** Writes many records and the sync progress in one transaction. */
export async function saveEvents({ commitments, nullifiers, lastBlock }) {
  const db = await getDb()
  if (!db) {
    commitments.forEach((c) => memory.commitments.set(c.index, c))
    nullifiers.forEach((n) => memory.nullifiers.set(n.nullifier, n))
    memory.meta.set('events', { key: 'events', lastBlock })
    return
  }
  const tx = db.transaction(['commitments', 'nullifiers', 'meta'], 'readwrite')
  for (const { index, commitment, encryptedOutput, transactionHash } of commitments) {
    tx.objectStore('commitments').put({ index, commitment, encryptedOutput, transactionHash })
  }
  for (const { nullifier } of nullifiers) {
    tx.objectStore('nullifiers').put({ nullifier })
  }
  tx.objectStore('meta').put({ key: 'events', lastBlock })
  await tx.done
}
