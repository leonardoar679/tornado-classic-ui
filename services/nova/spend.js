/**
 * Spending notes: shielded transfers and withdrawals.
 *
 *  - transfer: outputs = [recipient's note (amount), change]; extAmount = 0, the relayer fee
 *    (if any) is paid from the pool
 *  - withdrawal: outputs = [change]; extAmount = -amount goes to `recipient` on Gnosis, or with
 *    isL1Withdrawal through the bridge to Ethereum, where L1Unwrapper pays amount - l1Fee to the
 *    recipient and l1Fee to whoever completes the bridge transfer there
 *
 * Inputs are the largest unspent notes until amount + fee is covered: up to 2 use the
 * 2-input circuit, up to 16 the 16-input one.
 */
import { prove } from './prover.js'
import { prepareTransaction, ZERO_ADDRESS } from './transaction.js'
import { Utxo } from './utxo.js'

// The original app's L1 fee: 350k gas at the current Ethereum gas price (at least 20 gwei)
// plus 0.0015 ETH. Recent Nova withdrawals to Ethereum carry exactly 0.0085 ETH.
const L1_FEE_GAS = 350000n
const L1_FEE_MIN_GAS_PRICE = 20000000000n
const L1_FEE_EXTRA = 1500000000000000n

export function getL1Fee(l1GasPrice) {
  const gasPrice = BigInt(l1GasPrice) > L1_FEE_MIN_GAS_PRICE ? BigInt(l1GasPrice) : L1_FEE_MIN_GAS_PRICE
  return L1_FEE_GAS * gasPrice + L1_FEE_EXTRA
}

const sum = (utxos) => utxos.reduce((total, utxo) => total + utxo.amount, 0n)

/** What one transaction can spend: the 16 largest notes. */
export function getSpendable(amounts) {
  return [...amounts]
    .map(BigInt)
    .sort((a, b) => (b > a ? 1 : b < a ? -1 : 0))
    .slice(0, 16)
    .reduce((total, amount) => total + amount, 0n)
}

/**
 * Largest amount to send: spendable minus the fee for the whole spendable amount (fees only
 * shrink for smaller amounts) minus a cushion against gas price moves before sending.
 */
export function getMaxAmount({ spendable, fee, cushion = 0n }) {
  const max = BigInt(spendable) - BigInt(fee) - BigInt(cushion)
  return max > 0n ? max : 0n
}

/** Largest notes first until `target` is covered (at most 16). */
export function selectInputs(unspent, target) {
  const sorted = [...unspent].sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0))
  const picked = []
  for (const utxo of sorted) {
    if (sum(picked) >= target || picked.length === 16) {
      break
    }
    picked.push(utxo)
  }
  if (sum(picked) < target) {
    const reachable = sum(sorted.slice(0, 16))
    throw new Error(
      sum(sorted) >= target
        ? `One transaction can spend at most 16 notes (${reachable} wei). Send a smaller amount first to merge notes.`
        : 'Not enough shielded balance for this amount plus fees'
    )
  }
  return picked
}

/**
 * @param {object} params
 * @param {import('./keypair.js').Keypair} params.keypair spender (with private key)
 * @param {Utxo[]} params.unspent spender's unspent notes (with indices)
 * @param {object} params.tree verified pool tree
 * @param {bigint} params.amount amount the recipient gets (before l1Fee for Ethereum withdrawals)
 * @param {bigint} [params.fee] relayer fee
 * @param {import('./keypair.js').Keypair} [params.recipientKeypair] transfer recipient
 * @param {string} [params.recipient] withdrawal address
 * @param {boolean} [params.isL1Withdrawal]
 * @param {bigint} [params.l1Fee]
 * @param {string} [params.relayer] fee recipient address
 */
export async function buildSpend({
  keypair,
  unspent,
  tree,
  amount,
  fee = 0n,
  recipientKeypair,
  recipient,
  isL1Withdrawal = false,
  l1Fee = 0n,
  relayer = ZERO_ADDRESS,
  proveFn = prove
}) {
  amount = BigInt(amount)
  fee = BigInt(fee)
  if (amount <= 0n) {
    throw new Error('Enter an amount greater than zero')
  }
  if (isL1Withdrawal && amount <= BigInt(l1Fee)) {
    throw new Error('The amount must be larger than the Ethereum bridge fee')
  }
  if (!recipientKeypair && !recipient) {
    throw new Error('A recipient is required')
  }

  const inputs = selectInputs(unspent, amount + fee)
  const change = sum(inputs) - amount - fee
  const outputs = []
  if (recipientKeypair) {
    outputs.push(new Utxo({ amount, keypair: recipientKeypair }))
  }
  outputs.push(new Utxo({ amount: change, keypair }))

  const { args, extData } = await prepareTransaction({
    inputs,
    outputs,
    fee,
    recipient: recipientKeypair ? ZERO_ADDRESS : recipient,
    relayer,
    isL1Withdrawal: Boolean(isL1Withdrawal),
    l1Fee: isL1Withdrawal ? BigInt(l1Fee) : 0n,
    tree,
    prove: proveFn
  })
  return { args, extData, inputs, change }
}
