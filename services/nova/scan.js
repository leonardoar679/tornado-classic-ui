/**
 * Finding an account's notes: every NewCommitment carries an output encrypted for its
 * owner, so an account tries to decrypt all of them. This is the hot path (one x25519
 * key exchange per note, ~48k notes), so it uses tweetnacl directly with the same scheme
 * eth-sig-util uses (x25519-xsalsa20-poly1305, recipient secret = the Nova private key).
 * Plain function of plain data with no Node globals, so it runs in Web Workers.
 */
import nacl from 'tweetnacl'

function hexToBytes(hex) {
  const clean = hex.replace(/^0x/, '')
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.substr(i * 2, 2), 16)
  }
  return bytes
}

const bytesToBigInt = (bytes) => {
  let hex = ''
  for (const b of bytes) hex += b.toString(16).padStart(2, '0')
  return BigInt('0x' + (hex || '0'))
}

const textDecoder = new TextDecoder()

function base64ToBytes(base64) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/**
 * @param {string} privkey 0x-hex Nova private key
 * @param {Array<{index: number, encryptedOutput: string}>} items
 * @returns {Array<{index: number, amount: string, blinding: string}>} the notes for this key
 */
export function decryptNotes(privkey, items) {
  const secretKey = hexToBytes(privkey)
  const found = []

  for (const { index, encryptedOutput } of items) {
    const data = hexToBytes(encryptedOutput)
    if (data.length < 56 + nacl.box.overheadLength) {
      continue
    }
    const opened = nacl.box.open(data.subarray(56), data.subarray(0, 24), data.subarray(24, 56), secretKey)
    if (!opened) {
      continue
    }
    let bytes
    try {
      // plaintext is the base64 of amount (31 bytes) || blinding (31 bytes)
      bytes = base64ToBytes(textDecoder.decode(opened))
    } catch {
      continue
    }
    if (bytes.length !== 62) {
      continue
    }
    found.push({
      index,
      amount: bytesToBigInt(bytes.subarray(0, 31)).toString(),
      blinding: bytesToBigInt(bytes.subarray(31, 62)).toString()
    })
  }
  return found
}
