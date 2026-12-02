/**
 * Runs Nova's heavy steps in Web Workers (browser), splitting note decryption across
 * cores. Falls back to the main thread where workers are unavailable.
 */
import { decryptNotes } from './scan.js'
import { buildTree, deserializeTree } from './tree.js'

let WorkerConstructor

async function getWorkerConstructor() {
  if (typeof Worker === 'undefined') {
    return null
  }
  if (WorkerConstructor === undefined) {
    try {
      WorkerConstructor = (await import('./nova.worker.js?worker')).default
    } catch (err) {
      console.warn('Nova workers unavailable, using the main thread:', err.message)
      WorkerConstructor = null
    }
  }
  return WorkerConstructor
}

function runTask(worker, type, payload) {
  return new Promise((resolve, reject) => {
    const id = Math.random().toString(36).slice(2)
    worker.onmessage = ({ data }) => {
      if (data.id !== id) {
        return
      }
      data.error ? reject(new Error(data.error)) : resolve(data.result)
    }
    worker.onerror = (event) => {
      event.preventDefault?.()
      const where = event.filename ? ` (${event.filename}:${event.lineno})` : ''
      reject(new Error(`Nova worker failed: ${event.message || 'could not start'}${where}`))
    }
    worker.postMessage({ id, type, payload })
  })
}

/** @returns {Promise<MerkleTree>} */
export async function buildTreeInWorker(commitments) {
  const Ctor = await getWorkerConstructor()
  if (!Ctor) {
    return buildTree(commitments)
  }
  const worker = new Ctor()
  try {
    const plain = commitments.map(({ index, commitment }) => ({ index, commitment }))
    return deserializeTree(await runTask(worker, 'buildTree', { commitments: plain }))
  } finally {
    worker.terminate()
  }
}

/**
 * Tries every encrypted output; returns the notes that decrypt with `privkey`.
 * @param {(done: number, total: number) => void} [onProgress]
 */
export async function decryptNotesInWorkers(privkey, items, onProgress) {
  const Ctor = await getWorkerConstructor()
  if (!Ctor || items.length < 500) {
    const found = decryptNotes(privkey, items)
    onProgress?.(items.length, items.length)
    return found
  }

  const cores = Math.max(1, Math.min(8, (globalThis.navigator?.hardwareConcurrency || 4) - 1))
  const chunkSize = Math.ceil(items.length / (cores * 4))
  const chunks = []
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize))
  }

  const workers = Array.from({ length: Math.min(cores, chunks.length) }, () => new Ctor())
  const found = []
  let done = 0
  let next = 0
  try {
    await Promise.all(
      workers.map(async (worker) => {
        while (next < chunks.length) {
          const chunk = chunks[next++]
          found.push(...(await runTask(worker, 'decryptNotes', { privkey, items: chunk })))
          done += chunk.length
          onProgress?.(done, items.length)
        }
      })
    )
  } finally {
    workers.forEach((worker) => worker.terminate())
  }
  return found.sort((a, b) => a.index - b.index)
}
