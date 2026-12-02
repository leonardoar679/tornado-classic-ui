/**
 * Builds a Nova transaction (deposit, transfer or withdrawal) and its proof.
 * Mirrors tornadocash/tornado-nova src/index.js; values are BigInt.
 *
 * Every transaction spends 2 or 16 inputs and creates 2 outputs (zero-amount
 * UTXOs pad the rest). extAmount = fee + sum(outputs) - sum(inputs): positive is a
 * deposit, negative a withdrawal, zero a shielded transfer.
 */
import { encodeParameters } from 'web3-eth-abi'
import { keccak256 } from 'web3-utils'

import { FIELD_SIZE, NOVA_MERKLE_TREE_HEIGHT } from './constants.js'
import { toFixedHex } from './keypair.js'
import { Utxo } from './utxo.js'

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

const EXT_DATA_TUPLE = 'tuple(address,int256,address,uint256,bytes,bytes,bool,uint256)'
const PROOF_TUPLE = 'tuple(bytes,bytes32,bytes32[],bytes32[2],uint256,bytes32)'

const extDataValues = (e) => [
  e.recipient,
  e.extAmount,
  e.relayer,
  e.fee,
  e.encryptedOutput1,
  e.encryptedOutput2,
  e.isL1Withdrawal,
  e.l1Fee
]
const argsValues = (a) => [
  a.proof,
  a.root,
  a.inputNullifiers,
  a.outputCommitments,
  a.publicAmount,
  a.extDataHash
]

/** keccak256(abi.encode(extData)) % FIELD_SIZE, as TornadoPool._transact checks it. */
export function getExtDataHash(extData) {
  return BigInt(keccak256(encodeParameters([EXT_DATA_TUPLE], [extDataValues(extData)]))) % FIELD_SIZE
}

/** abi.encode(Proof, ExtData): the payload a bridged deposit carries to TornadoPool.onTokenBridged. */
export function encodeTransactData({ args, extData }) {
  return encodeParameters([PROOF_TUPLE, EXT_DATA_TUPLE], [argsValues(args), extDataValues(extData)])
}

/** (extAmount - fee) mod FIELD_SIZE, as TornadoPool.calculatePublicAmount. */
export function getPublicAmount(extAmount, fee) {
  return (((extAmount - fee) % FIELD_SIZE) + FIELD_SIZE) % FIELD_SIZE
}

function shuffle(items) {
  const array = [...items]
  for (let i = array.length - 1; i > 0; i--) {
    const random = new Uint32Array(1)
    globalThis.crypto.getRandomValues(random)
    const j = random[0] % (i + 1)
    ;[array[i], array[j]] = [array[j], array[i]]
  }
  return array
}

const sum = (utxos) => utxos.reduce((total, utxo) => total + utxo.amount, 0n)

/**
 * @param {object} params
 * @param {Utxo[]} [params.inputs] owned, unspent UTXOs to spend (at most 16)
 * @param {Utxo[]} [params.outputs] new UTXOs (at most 2)
 * @param {bigint} [params.fee] relayer fee, paid from the pool
 * @param {string} [params.recipient] withdrawal recipient
 * @param {string} [params.relayer] fee recipient
 * @param {boolean} [params.isL1Withdrawal] withdraw to Ethereum through the bridge
 * @param {bigint} [params.l1Fee] part of the withdrawal paid to whoever executes it on Ethereum
 * @param {object} [params.tree] fixed-merkle-tree of all pool commitments; required when spending inputs
 * @param {bigint|string} [params.root] Merkle root to prove against when no input is spent
 * @param {(input: object, inputCount: number) => Promise<string>} params.prove
 */
export async function prepareTransaction({
  inputs = [],
  outputs = [],
  fee = 0n,
  recipient = ZERO_ADDRESS,
  relayer = ZERO_ADDRESS,
  isL1Withdrawal = false,
  l1Fee = 0n,
  tree,
  root,
  prove
}) {
  if (inputs.length > 16 || outputs.length > 2) {
    throw new Error('Incorrect inputs/outputs count')
  }
  inputs = [...inputs]
  outputs = [...outputs]
  while (inputs.length !== 2 && inputs.length < 16) {
    inputs.push(new Utxo())
  }
  while (outputs.length < 2) {
    outputs.push(new Utxo())
  }
  for (const output of outputs) {
    if (output.amount < 0n || output.amount >= 2n ** 248n) {
      throw new Error('Output amount out of range')
    }
  }

  fee = BigInt(fee)
  l1Fee = BigInt(l1Fee)
  const extAmount = fee + sum(outputs) - sum(inputs)

  inputs = shuffle(inputs)
  outputs = shuffle(outputs)

  const inPathIndices = []
  const inPathElements = []
  for (const input of inputs) {
    if (input.amount > 0n) {
      if (!tree) {
        throw new Error('A Merkle tree is required to spend inputs')
      }
      const commitment = input.getCommitment().toString()
      const index = tree.indexOf(commitment)
      if (index < 0) {
        throw new Error(`Input commitment ${toFixedHex(input.getCommitment())} was not found in the tree`)
      }
      if (input.index !== index) {
        input.index = index
        input._nullifier = undefined
      }
      const { pathElements } = tree.path(index)
      inPathIndices.push(index)
      inPathElements.push(pathElements.map(String))
    } else {
      inPathIndices.push(0)
      inPathElements.push(new Array(NOVA_MERKLE_TREE_HEIGHT).fill('0'))
    }
  }

  const merkleRoot = BigInt(tree ? tree.root : root)

  const extData = {
    recipient,
    extAmount,
    relayer,
    fee,
    encryptedOutput1: outputs[0].encrypt(),
    encryptedOutput2: outputs[1].encrypt(),
    isL1Withdrawal,
    l1Fee
  }
  const extDataHash = getExtDataHash(extData)
  const publicAmount = getPublicAmount(extAmount, fee)

  const input = {
    root: merkleRoot.toString(),
    publicAmount: publicAmount.toString(),
    extDataHash: extDataHash.toString(),
    inputNullifier: inputs.map((x) => x.getNullifier().toString()),
    inAmount: inputs.map((x) => x.amount.toString()),
    inPrivateKey: inputs.map((x) => BigInt(x.keypair.privkey).toString()),
    inBlinding: inputs.map((x) => x.blinding.toString()),
    inPathIndices: inPathIndices.map(String),
    inPathElements,
    outputCommitment: outputs.map((x) => x.getCommitment().toString()),
    outAmount: outputs.map((x) => x.amount.toString()),
    outPubkey: outputs.map((x) => x.keypair.pubkey.toString()),
    outBlinding: outputs.map((x) => x.blinding.toString())
  }

  const proof = await prove(input, inputs.length)

  const args = {
    proof,
    root: toFixedHex(merkleRoot),
    inputNullifiers: inputs.map((x) => toFixedHex(x.getNullifier())),
    outputCommitments: outputs.map((x) => toFixedHex(x.getCommitment())),
    publicAmount: toFixedHex(publicAmount),
    extDataHash: toFixedHex(extDataHash)
  }

  return { args, extData, outputs }
}
