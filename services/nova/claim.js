/**
 * Completing Nova withdrawals to Ethereum.
 *
 * A withdrawal with isL1Withdrawal sends WETH into the Omnibridge on Gnosis; the Gnosis AMB
 * emits UserRequestForSignature(messageId, message), bridge validators sign it, and the
 * transfer is executed on Ethereum by anyone calling the Ethereum AMB's
 * executeSignatures(message, signatures). L1Unwrapper then pays amount - l1Fee to the
 * recipient and l1Fee to the caller. Checked against a real claim (Nov 2026): the message is
 * the exact Gnosis bytes and the signatures packed below are byte for byte the ones used.
 */
import { encodeFunctionCall } from 'web3-eth-abi'
import { keccak256 } from 'web3-utils'

import { NOVA_POOL } from './constants.js'
import { NOVA_POOL_ABI, retryRead, withPool } from './pool.js'

export const HOME_AMB = '0x75Df5AF045d91108662D8080fD1FEFAd6aA0bb59' // Gnosis
export const FOREIGN_AMB = '0x4C36d2919e407f0Cc2Ee3c993ccF8ac26d9CE64e' // Ethereum

const USER_REQUEST_FOR_SIGNATURE = keccak256('UserRequestForSignature(bytes32,bytes)')

const HOME_AMB_ABI = [
  {
    name: 'requiredSignatures',
    type: 'function',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }]
  },
  {
    name: 'numMessagesSigned',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: '_message', type: 'bytes32' }],
    outputs: [{ name: '', type: 'uint256' }]
  },
  {
    name: 'signature',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: '_hash', type: 'bytes32' },
      { name: '_index', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bytes' }]
  }
]
const FOREIGN_AMB_ABI = [
  {
    name: 'relayedMessages',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: '_messageId', type: 'bytes32' }],
    outputs: [{ name: '', type: 'bool' }]
  }
]
const EXECUTE_SIGNATURES_ABI = {
  name: 'executeSignatures',
  type: 'function',
  inputs: [
    { name: '_data', type: 'bytes' },
    { name: '_signatures', type: 'bytes' }
  ]
}

/** The bridge message of a Nova withdrawal to Ethereum, from its Gnosis transaction. */
export async function getWithdrawalMessage(gnosisTxHash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(gnosisTxHash || '')) {
    throw new Error('Enter the Gnosis Chain transaction hash of the withdrawal (0x + 64 characters)')
  }
  // web3 v4 throws "Transaction not found" for unknown hashes instead of returning null
  const receipt = await withPool((_, web3) => web3.eth.getTransactionReceipt(gnosisTxHash)).catch((err) => {
    if (/not found/i.test(err?.message || '')) {
      return null
    }
    throw err
  })
  if (!receipt) {
    throw new Error('That transaction is not on Gnosis Chain (yet)')
  }
  const fromPool = receipt.logs.some((log) => log.address.toLowerCase() === NOVA_POOL.toLowerCase())
  const request = receipt.logs.find(
    (log) =>
      log.address.toLowerCase() === HOME_AMB.toLowerCase() && log.topics[0] === USER_REQUEST_FOR_SIGNATURE
  )
  if (!fromPool || !request) {
    throw new Error('That transaction is not a Nova withdrawal to Ethereum')
  }
  return withPool(async (_, web3) => {
    const message = web3.eth.abi.decodeParameters(['bytes'], request.data)[0]
    return {
      messageId: request.topics[1],
      message,
      hash: keccak256(message),
      ...(await readWithdrawal(web3, gnosisTxHash))
    }
  })
}

/** Amount reaching the recipient (|extAmount| - l1Fee) and recipient, from the transact() call. */
async function readWithdrawal(web3, txHash) {
  try {
    const tx = await web3.eth.getTransaction(txHash)
    const transact = NOVA_POOL_ABI.find((f) => f.name === 'transact')
    const { _extData: extData } = web3.eth.abi.decodeParameters(transact.inputs, '0x' + tx.input.slice(10))
    return {
      amount: (-BigInt(extData.extAmount) - BigInt(extData.l1Fee)).toString(),
      recipient: extData.recipient
    }
  } catch {
    return {} // sent through another contract: details unknown, the claim still works
  }
}

/**
 * @returns {Promise<'claimed'|'ready'|'signing'>} claimed on Ethereum already; validators
 * have signed (anyone can claim); still being signed
 */
export async function getClaimStatus({ messageId, hash }, ethWeb3) {
  const foreign = new ethWeb3.eth.Contract(FOREIGN_AMB_ABI, FOREIGN_AMB)
  if (
    await retryRead(
      () => foreign.methods.relayedMessages(messageId).call(),
      'Checking the bridge on Ethereum'
    )
  ) {
    return 'claimed'
  }
  const signed = BigInt(
    await withPool((_, web3) =>
      new web3.eth.Contract(HOME_AMB_ABI, HOME_AMB).methods.numMessagesSigned(hash).call()
    )
  )
  // the top bit marks "enough signatures collected"
  return signed >> 255n === 1n ? 'ready' : 'signing'
}

/** Validator signatures packed as the AMB expects: count | v... | r... | s... */
export function packSignatures(signatures) {
  const parts = signatures.map((sig) => sig.replace(/^0x/, ''))
  return (
    '0x' +
    parts.length.toString(16).padStart(2, '0') +
    parts.map((p) => p.slice(128, 130)).join('') +
    parts.map((p) => p.slice(0, 64)).join('') +
    parts.map((p) => p.slice(64, 128)).join('')
  )
}

/** The Ethereum transaction that completes the withdrawal. */
export async function buildClaimTransaction({ message, hash }) {
  const signatures = await withPool(async (_, web3) => {
    const home = new web3.eth.Contract(HOME_AMB_ABI, HOME_AMB)
    const required = Number(await home.methods.requiredSignatures().call())
    const list = []
    for (let i = 0; i < required; i++) {
      list.push(await home.methods.signature(hash, i).call())
    }
    return list
  })
  return {
    to: FOREIGN_AMB,
    data: encodeFunctionCall(EXECUTE_SIGNATURES_ABI, [message, packSignatures(signatures)]),
    value: '0x0'
  }
}
