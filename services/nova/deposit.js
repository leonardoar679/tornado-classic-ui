/**
 * Nova deposits: a transaction with no inputs and one output note for the depositor.
 *
 *  - From Ethereum: L1Unwrapper.wrapAndRelayTokens(pool, abi.encode(proof, extData), account)
 *    wraps the ETH, and the Omnibridge delivers WETH to the pool on Gnosis, which runs the
 *    transaction (TornadoPool.onTokenBridged). If that delivered transaction fails, the pool
 *    sends the funds to its multisig instead of reverting, so every check happens before
 *    sending: the live pool must accept the proof, the amount must be within the pool and
 *    bridge limits, and no existing note is spent (a note spent meanwhile would fail it).
 *  - On Gnosis Chain: approve WETH for the pool, then TornadoPool.transact.
 */
import { encodeFunctionCall } from 'web3-eth-abi'
import { fromWei } from 'web3-utils'

import { NOVA_L1_UNWRAPPER, NOVA_POOL, NOVA_WETH } from './constants.js'
import { getLastRoot, getMaximumDepositAmount, NOVA_POOL_ABI, retryRead, withPool } from './pool.js'
import { prove } from './prover.js'
import { encodeTransactData, prepareTransaction, ZERO_ADDRESS } from './transaction.js'
import { Utxo } from './utxo.js'

const ACCOUNT_TUPLE = {
  name: '_account',
  type: 'tuple',
  components: [
    { name: 'owner', type: 'address' },
    { name: 'publicKey', type: 'bytes' }
  ]
}
const WRAP_AND_RELAY_ABI = {
  name: 'wrapAndRelayTokens',
  type: 'function',
  inputs: [{ name: '_receiver', type: 'address' }, { name: '_data', type: 'bytes' }, ACCOUNT_TUPLE]
}
const ERC20_APPROVE_ABI = {
  name: 'approve',
  type: 'function',
  inputs: [
    { name: 'spender', type: 'address' },
    { name: 'amount', type: 'uint256' }
  ]
}
export const OMNIBRIDGE_L1 = '0x88ad09518695c6c3712AC10a214bE5109a655671'
const OMNIBRIDGE_LIMIT_ABI = [
  {
    name: 'withinLimit',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: '_token', type: 'address' },
      { name: '_amount', type: 'uint256' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  }
]

/** Proves a deposit of `amount` wei to `keypair` and has the live pool verify the proof. */
export async function buildDeposit({ keypair, amount, proveFn = prove }) {
  amount = BigInt(amount)
  if (amount <= 0n) {
    throw new Error('Enter an amount greater than zero')
  }
  const maximum = await getMaximumDepositAmount()
  if (amount > maximum) {
    throw new Error(`Nova accepts at most ${fromWei(maximum, 'ether')} ETH per deposit`)
  }

  const root = await getLastRoot()
  const output = new Utxo({ amount, keypair })
  const { args, extData } = await prepareTransaction({ outputs: [output], root, prove: proveFn })

  if (!(await withPool((pool) => pool.methods.verifyProof(args).call()))) {
    throw new Error('The Nova pool rejected the deposit proof; nothing was sent')
  }
  return { args, extData, output }
}

/** Calldata for L1Unwrapper.wrapAndRelayTokens; `register` also links `owner` to the Nova address. */
export function encodeEthereumDeposit({ args, extData, register = false, owner, keypair }) {
  const account = register
    ? { owner, publicKey: keypair.address() }
    : { owner: ZERO_ADDRESS, publicKey: '0x' }
  return encodeFunctionCall(WRAP_AND_RELAY_ABI, [NOVA_POOL, encodeTransactData({ args, extData }), account])
}

const REGISTER_ABI = { name: 'register', type: 'function', inputs: [ACCOUNT_TUPLE] }

/**
 * Calldata for L1Unwrapper.register: publicly links `owner` (must be the sender) to the
 * Nova address, so others can send to the 0x address.
 */
export const encodeRegistration = ({ owner, keypair }) =>
  encodeFunctionCall(REGISTER_ABI, [{ owner, publicKey: keypair.address() }])

/** Whether the Ethereum Omnibridge accepts this amount of WETH now (daily and per-tx limits). */
export async function isWithinBridgeLimit(ethWeb3, amount) {
  const bridge = new ethWeb3.eth.Contract(OMNIBRIDGE_LIMIT_ABI, OMNIBRIDGE_L1)
  return retryRead(
    () => bridge.methods.withinLimit(NOVA_WETH[1], BigInt(amount)).call(),
    'Checking the bridge limit'
  )
}

export const encodeWethApproval = (amount) =>
  encodeFunctionCall(ERC20_APPROVE_ABI, [NOVA_POOL, BigInt(amount)])

const ERC20_READ_ABI = [
  {
    name: 'balanceOf',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }]
  },
  {
    name: 'allowance',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' }
    ],
    outputs: [{ name: '', type: 'uint256' }]
  }
]

/** WETH balance of `owner` on Gnosis Chain and its allowance for the pool. */
export function getGnosisWeth(owner) {
  return withPool(async (_, web3) => {
    const weth = new web3.eth.Contract(ERC20_READ_ABI, NOVA_WETH[100])
    const [balance, allowance] = await Promise.all([
      weth.methods.balanceOf(owner).call(),
      weth.methods.allowance(owner, NOVA_POOL).call()
    ])
    return { balance: BigInt(balance), allowance: BigInt(allowance) }
  })
}

export const encodeTransact = ({ args, extData }) =>
  encodeFunctionCall(
    NOVA_POOL_ABI.find((f) => f.name === 'transact'),
    [args, extData]
  )

export { NOVA_L1_UNWRAPPER }
