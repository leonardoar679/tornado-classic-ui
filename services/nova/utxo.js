/**
 * Nova UTXO (shielded note), compatible with tornadocash/tornado-nova src/utxo.js.
 *   commitment = poseidon(amount, pubkey, blinding)
 *   nullifier  = poseidon(commitment, index, poseidon(privkey, commitment, index))
 * Encrypted payload (NewCommitment event data): amount (31 bytes) || blinding (31 bytes).
 */
import { Keypair } from './keypair.js'
import { poseidon } from './poseidon.js'

export function randomBlinding(nbytes = 31) {
  const bytes = new Uint8Array(nbytes)
  globalThis.crypto.getRandomValues(bytes)
  return BigInt('0x' + Buffer.from(bytes).toString('hex'))
}

const toBuffer = (value, length) =>
  Buffer.from(
    BigInt(value)
      .toString(16)
      .padStart(length * 2, '0'),
    'hex'
  )

export class Utxo {
  /**
   * @param {object} [params]
   * @param {bigint|number|string} [params.amount] in wei
   * @param {Keypair} [params.keypair] owner; random (unspendable by anyone) when omitted
   * @param {bigint} [params.blinding]
   * @param {number|null} [params.index] leaf index in the pool's Merkle tree, once known
   */
  constructor({ amount = 0n, keypair = new Keypair(), blinding = randomBlinding(), index = null } = {}) {
    this.amount = BigInt(amount)
    this.blinding = BigInt(blinding)
    this.keypair = keypair
    this.index = index
  }

  getCommitment() {
    if (this._commitment === undefined) {
      this._commitment = poseidon([this.amount, this.keypair.pubkey, this.blinding])
    }
    return this._commitment
  }

  getNullifier() {
    if (this._nullifier === undefined) {
      if (this.amount > 0n && (this.index === null || this.index === undefined || !this.keypair.privkey)) {
        throw new Error('Can not compute nullifier without utxo index or private key')
      }
      const index = this.index || 0
      const signature = this.keypair.privkey ? this.keypair.sign(this.getCommitment(), index) : 0n
      this._nullifier = poseidon([this.getCommitment(), index, signature])
    }
    return this._nullifier
  }

  /** @returns {string} 0x-hex ciphertext for the owner's encryption key */
  encrypt() {
    return this.keypair.encrypt(Buffer.concat([toBuffer(this.amount, 31), toBuffer(this.blinding, 31)]))
  }

  /** Throws when `data` was not encrypted for `keypair`. */
  static decrypt(keypair, data, index) {
    const buf = keypair.decrypt(data)
    return new Utxo({
      amount: BigInt('0x' + buf.subarray(0, 31).toString('hex')),
      blinding: BigInt('0x' + buf.subarray(31, 62).toString('hex')),
      keypair,
      index
    })
  }
}
