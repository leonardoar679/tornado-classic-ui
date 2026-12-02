// Web Worker for Nova's CPU-heavy steps: building the 48k-leaf Merkle tree and trying to
// decrypt every note. Loaded inline (blob: URL), which the page's CSP allows for workers.
import { decryptNotes } from './scan.js'
import { buildTree, serializeTree } from './tree.js'

self.onmessage = ({ data: { id, type, payload } }) => {
  try {
    let result
    if (type === 'decryptNotes') {
      result = decryptNotes(payload.privkey, payload.items)
    } else if (type === 'buildTree') {
      result = serializeTree(buildTree(payload.commitments))
    } else {
      throw new Error(`Unknown task ${type}`)
    }
    self.postMessage({ id, result })
  } catch (err) {
    self.postMessage({ id, error: err.message })
  }
}
