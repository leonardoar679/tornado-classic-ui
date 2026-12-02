/**
 * Nova account keypair, compatible with the original Nova app (tornadocash/tornado-nova
 * src/keypair.js and the nova.tornadocash.eth frontend):
 *  - pubkey: poseidon(privkey), the shielded-address part checked by the circuit
 *  - encryptionKey: x25519 public key (MetaMask/eth-sig-util scheme) used to encrypt
 *    UTXO data for the owner
 *  - address(): 0x + 32-byte pubkey + 32-byte encryption key (130 chars), what users share
 *    and what the pool's register() stores
 */
import { decrypt, encrypt, getEncryptionPublicKey } from '@metamask/eth-sig-util'
import { HDKey } from '@scure/bip32'
import { entropyToMnemonic, mnemonicToSeedSync } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { bytesToHex, hexToBytes, keccak256 } from 'web3-utils'

import { poseidon } from './poseidon.js'

const ENCRYPTION_VERSION = 'x25519-xsalsa20-poly1305'

export const toFixedHex = (value, length = 32) =>
  '0x' +
  BigInt(value)
    .toString(16)
    .padStart(length * 2, '0')

function randomPrivateKey() {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return bytesToHex(bytes)
}

/**
 * The original app's derivation: keccak256(signature) -> first 16 bytes as BIP-39
 * entropy -> 12-word mnemonic -> m/44'/60'/0'/0/0 (ethers Wallet.fromMnemonic default).
 * @param {string} signature 0x-hex personal_sign signature of NOVA_SIGN_MESSAGE
 */
export function privateKeyFromSignature(signature) {
  return privateKeyFromEntropy(hexToBytes(keccak256(signature)).slice(0, 16))
}

/** BIP-39 entropy -> English mnemonic -> m/44'/60'/0'/0/0 private key (0x-hex). */
export function privateKeyFromEntropy(entropy) {
  const mnemonic = entropyToMnemonic(entropy, wordlist)
  const child = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive("m/44'/60'/0'/0/0")
  return bytesToHex(child.privateKey)
}

export function packEncryptedMessage({ nonce, ephemPublicKey, ciphertext }) {
  const nonceBuf = Buffer.from(nonce, 'base64')
  const ephemPublicKeyBuf = Buffer.from(ephemPublicKey, 'base64')
  const ciphertextBuf = Buffer.from(ciphertext, 'base64')
  const messageBuff = Buffer.concat([
    Buffer.alloc(24 - nonceBuf.length),
    nonceBuf,
    Buffer.alloc(32 - ephemPublicKeyBuf.length),
    ephemPublicKeyBuf,
    ciphertextBuf
  ])
  return '0x' + messageBuff.toString('hex')
}

export function unpackEncryptedMessage(encryptedMessage) {
  const messageBuff = Buffer.from(encryptedMessage.replace(/^0x/, ''), 'hex')
  return {
    version: ENCRYPTION_VERSION,
    nonce: messageBuff.subarray(0, 24).toString('base64'),
    ephemPublicKey: messageBuff.subarray(24, 56).toString('base64'),
    ciphertext: messageBuff.subarray(56).toString('base64')
  }
}

export class Keypair {
  /** @param {string} [privkey] 0x-hex private key; random when omitted */
  constructor(privkey = randomPrivateKey()) {
    this.privkey = privkey
    this.pubkey = poseidon([BigInt(privkey)])
    this.encryptionKey = getEncryptionPublicKey(privkey.slice(2))
  }

  static fromSignature(signature) {
    return new Keypair(privateKeyFromSignature(signature))
  }

  /** A public-only keypair (can receive, cannot spend or decrypt) from a Nova address. */
  static fromAddress(address) {
    const str = address.replace(/^0x/, '')
    if (!/^[0-9a-fA-F]{128}$/.test(str)) {
      throw new Error('Invalid Nova address: expected 64 bytes of hex')
    }
    return Object.assign(Object.create(Keypair.prototype), {
      privkey: null,
      pubkey: BigInt('0x' + str.slice(0, 64)),
      encryptionKey: Buffer.from(str.slice(64), 'hex').toString('base64')
    })
  }

  address() {
    return toFixedHex(this.pubkey) + Buffer.from(this.encryptionKey, 'base64').toString('hex')
  }

  /** Signature that binds a UTXO's nullifier to this key (see circuits/keypair.circom). */
  sign(commitment, merklePath) {
    return poseidon([BigInt(this.privkey), commitment, merklePath])
  }

  /** @param {Buffer} bytes @returns {string} packed 0x-hex ciphertext */
  encrypt(bytes) {
    return packEncryptedMessage(
      encrypt({ publicKey: this.encryptionKey, data: bytes.toString('base64'), version: ENCRYPTION_VERSION })
    )
  }

  /** @returns {Buffer} throws when the data was not encrypted for this key */
  decrypt(data) {
    return Buffer.from(
      decrypt({ encryptedData: unpackEncryptedMessage(data), privateKey: this.privkey.slice(2) }),
      'base64'
    )
  }
}
