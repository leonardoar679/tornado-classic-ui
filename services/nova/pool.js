/**
 * Read-only access to the Nova pool on Gnosis Chain (via the RPCs in events.js).
 */
import { createWeb3 } from '@/utils/web3.js'

import { NOVA_POOL } from './constants.js'
import { getNovaCallRpcUrls } from './events.js'

const PROOF_COMPONENTS = [
  { name: 'proof', type: 'bytes' },
  { name: 'root', type: 'bytes32' },
  { name: 'inputNullifiers', type: 'bytes32[]' },
  { name: 'outputCommitments', type: 'bytes32[2]' },
  { name: 'publicAmount', type: 'uint256' },
  { name: 'extDataHash', type: 'bytes32' }
]
const EXT_DATA_COMPONENTS = [
  { name: 'recipient', type: 'address' },
  { name: 'extAmount', type: 'int256' },
  { name: 'relayer', type: 'address' },
  { name: 'fee', type: 'uint256' },
  { name: 'encryptedOutput1', type: 'bytes' },
  { name: 'encryptedOutput2', type: 'bytes' },
  { name: 'isL1Withdrawal', type: 'bool' },
  { name: 'l1Fee', type: 'uint256' }
]
const ACCOUNT_COMPONENTS = [
  { name: 'owner', type: 'address' },
  { name: 'publicKey', type: 'bytes' }
]
const view = (name, inputs, outputType) => ({
  name,
  type: 'function',
  stateMutability: 'view',
  inputs,
  outputs: [{ name: '', type: outputType }]
})

export const NOVA_POOL_ABI = [
  view('getLastRoot', [], 'bytes32'),
  view('isKnownRoot', [{ name: '_root', type: 'bytes32' }], 'bool'),
  view('isSpent', [{ name: '_nullifierHash', type: 'bytes32' }], 'bool'),
  view('nextIndex', [], 'uint32'),
  view('maximumDepositAmount', [], 'uint256'),
  view('verifyProof', [{ name: '_args', type: 'tuple', components: PROOF_COMPONENTS }], 'bool'),
  {
    name: 'transact',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: '_args', type: 'tuple', components: PROOF_COMPONENTS },
      { name: '_extData', type: 'tuple', components: EXT_DATA_COMPONENTS }
    ],
    outputs: []
  },
  {
    name: 'register',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [{ name: '_account', type: 'tuple', components: ACCOUNT_COMPONENTS }],
    outputs: []
  },
  {
    name: 'registerAndTransact',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: '_account', type: 'tuple', components: ACCOUNT_COMPONENTS },
      { name: '_proofArgs', type: 'tuple', components: PROOF_COMPONENTS },
      { name: '_extData', type: 'tuple', components: EXT_DATA_COMPONENTS }
    ],
    outputs: []
  }
]

/** Runs `fn(poolContract)` against the first Gnosis RPC that answers. */
export async function withPool(fn) {
  let lastError
  for (const url of getNovaCallRpcUrls()) {
    try {
      const web3 = createWeb3(url)
      return await fn(new web3.eth.Contract(NOVA_POOL_ABI, NOVA_POOL), web3)
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

export const isKnownRoot = (root) => withPool((pool) => pool.methods.isKnownRoot(root).call())
export const getLastRoot = () => withPool((pool) => pool.methods.getLastRoot().call())
export const getMaximumDepositAmount = async () =>
  BigInt(await withPool((pool) => pool.methods.maximumDepositAmount().call()))
