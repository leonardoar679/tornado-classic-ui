/**
 * Groth16 proving for Nova's transaction2 / transaction16 circuits (snarkjs 0.7).
 *
 * static/nova-circuits/transaction{2,16}.{wasm,zkey}.zip are the official artifacts, byte for byte
 * the files the original app serves from IPFS (nova.tornadocash.eth): their verification
 * keys are the ones in the verifier contracts deployed on Gnosis Chain. They cannot be
 * rebuilt: the trusted setup included a random contribution.
 */
import { toFixedHex } from './keypair.js'

const artifacts = {}

/** Proof in the byte layout TornadoPool's verifiers expect (pi_b coordinates swapped). */
export function formatProof(proof) {
  return (
    '0x' +
    [
      proof.pi_a[0],
      proof.pi_a[1],
      proof.pi_b[0][1],
      proof.pi_b[0][0],
      proof.pi_b[1][1],
      proof.pi_b[1][0],
      proof.pi_c[0],
      proof.pi_c[1]
    ]
      .map((value) => toFixedHex(value).slice(2))
      .join('')
  )
}

async function loadArtifacts(inputCount) {
  if (!artifacts[inputCount]) {
    const { download } = await import('@/store/snark.js')
    const get = (kind) =>
      download({
        name: `nova-circuits/transaction${inputCount}.${kind}.zip`,
        contentType: 'uint8array',
        eventName: 'nova-circuits'
      })
    artifacts[inputCount] = Promise.all([get('wasm'), get('zkey')]).catch((err) => {
      delete artifacts[inputCount]
      throw err
    })
  }
  return artifacts[inputCount]
}

/**
 * @param {object} input circuit input (see transaction.js)
 * @param {2|16} inputCount
 * @param {{ wasm: Uint8Array, zkey: Uint8Array }} [files] artifacts, e.g. in tests; downloaded otherwise
 */
export async function prove(input, inputCount, files) {
  const [wasm, zkey] = files ? [files.wasm, files.zkey] : await loadArtifacts(inputCount)
  const { groth16 } = await import('snarkjs-0.7')
  const { proof } = await groth16.fullProve(input, { type: 'mem', data: wasm }, { type: 'mem', data: zkey })
  return formatProof(proof)
}
