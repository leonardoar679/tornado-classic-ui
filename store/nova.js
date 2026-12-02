/**
 * Tornado Cash Nova account state.
 *
 * The account key comes from signing NOVA_SIGN_MESSAGE (no transaction, no gas) and is
 * the same key the original Nova app derives, so existing Nova accounts open here.
 * It is kept outside reactive state and in sessionStorage only: it survives reloads in
 * this tab, not closing it.
 */
import { recover } from 'web3-eth-accounts'
import { fromWei, numberToHex, toChecksumAddress, utf8ToHex } from 'web3-utils'

import {
  NOVA_CHAIN_ID,
  NOVA_GAS_LIMIT_FALLBACK,
  NOVA_L1_CHAIN_ID,
  NOVA_L1_UNWRAPPER,
  NOVA_POOL,
  NOVA_SIGN_MESSAGE,
  NOVA_WETH,
  withGasMargin
} from '@/services/nova/constants.js'
import { Keypair } from '@/services/nova/keypair.js'

const CHAIN_NAMES = { [NOVA_L1_CHAIN_ID]: 'Ethereum', [NOVA_CHAIN_ID]: 'Gnosis Chain' }
const BRIDGE_POLL_MS = 60000
const BRIDGE_POLL_FOR_MS = 90 * 60000
let bridgePoller = null

/** Explains wallet RPC refusals instead of a bare "forbidden". */
function describeWalletError(err, chainId) {
  const message = err?.message || String(err)
  if (/blocked|forbidden|sanction/i.test(message)) {
    return new Error(
      `Your wallet's ${CHAIN_NAMES[chainId]} RPC refuses Tornado Nova transactions. ` +
        'Change that network’s RPC in your wallet (for Gnosis Chain, e.g. https://gnosis-rpc.publicnode.com) and try again.'
    )
  }
  return err instanceof Error ? err : new Error(message)
}

const SESSION_KEY = 'tornado_nova_key'

// Non-reactive session data: the key, the verified tree, spendable notes
const session = {
  keypair: null,
  tree: null,
  unspent: [],
  commitments: [],
  nullifiers: new Set()
}

export function getNovaSession() {
  return session
}

function readStoredKey() {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(SESSION_KEY) || 'null')
    return stored?.privkey ? stored : null
  } catch {
    return null
  }
}

export const state = () => ({
  address: '', // Nova address (shareable, receives transfers)
  owner: '', // Ethereum account that signed the key
  status: 'locked', // locked | unlocking | syncing | scanning | ready | error
  progress: null, // { stage, done, total }
  error: '',
  balance: '0', // wei, unspent notes
  noteCount: 0,
  lastBlock: 0,
  action: null, // { type, step } while a deposit/transfer/withdrawal is being prepared
  pendingDeposit: null // { txHash, amount, balanceBefore, since } bridged deposit not yet arrived
})

export const getters = {
  isUnlocked: (state) => Boolean(state.address),
  isBusy: (state) => ['unlocking', 'syncing', 'scanning'].includes(state.status)
}

export const mutations = {
  SET_ACCOUNT(state, { address, owner }) {
    state.address = address
    state.owner = owner
  },
  SET_STATUS(state, { status, error = '' }) {
    state.status = status
    state.error = error
    if (status !== 'syncing' && status !== 'scanning') {
      state.progress = null
    }
  },
  SET_PROGRESS(state, progress) {
    state.progress = progress
  },
  SET_BALANCE(state, { balance, noteCount, lastBlock }) {
    state.balance = balance
    state.noteCount = noteCount
    state.lastBlock = lastBlock
    if (
      state.pendingDeposit &&
      BigInt(balance) >= BigInt(state.pendingDeposit.balanceBefore) + BigInt(state.pendingDeposit.amount)
    ) {
      state.pendingDeposit = null
    }
  },
  SET_ACTION(state, action) {
    state.action = action
  },
  SET_PENDING_DEPOSIT(state, pending) {
    state.pendingDeposit = pending
  },
  CLEAR(state) {
    Object.assign(state, {
      address: '',
      owner: '',
      status: 'locked',
      progress: null,
      error: '',
      balance: '0',
      noteCount: 0,
      lastBlock: 0,
      action: null,
      pendingDeposit: null
    })
  }
}

export const actions = {
  /** Restores this tab's key, if the same wallet is still connected. */
  restoreSession({ commit, dispatch, rootState }) {
    const stored = readStoredKey()
    const owner = rootState.metamask.ethAccount
    if (!stored || !owner || toChecksumAddress(stored.owner) !== toChecksumAddress(owner)) {
      return false
    }
    session.keypair = new Keypair(stored.privkey)
    commit('SET_ACCOUNT', { address: session.keypair.address(), owner: stored.owner })
    dispatch('refresh')
    return true
  },

  /** Signs the Nova message with the connected wallet and derives the account key. */
  async unlock({ commit, dispatch, rootState }) {
    const owner = rootState.metamask.ethAccount
    if (!owner) {
      throw new Error('Connect a wallet first')
    }
    commit('SET_STATUS', { status: 'unlocking' })
    try {
      const signature = await this.$provider.sendRequest({
        method: 'personal_sign',
        params: [utf8ToHex(NOVA_SIGN_MESSAGE), owner]
      })
      // as the original app: the key is only valid if the connected account signed it
      if (toChecksumAddress(recover(NOVA_SIGN_MESSAGE, signature)) !== toChecksumAddress(owner)) {
        throw new Error('The signature does not belong to the connected account')
      }
      session.keypair = Keypair.fromSignature(signature)
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ privkey: session.keypair.privkey, owner }))
      commit('SET_ACCOUNT', { address: session.keypair.address(), owner })
    } catch (err) {
      commit('SET_STATUS', { status: 'locked', error: err.message })
      throw err
    }
    await dispatch('refresh')
  },

  /** Switches the wallet to `chainId` (via the app's network handling) or throws. */
  async ensureWalletChain({ dispatch, rootState }, chainId) {
    if (Number(rootState.metamask.netId) !== chainId) {
      await dispatch('metamask/networkChangeHandler', { netId: chainId }, { root: true })
    }
    if (Number(rootState.metamask.netId) !== chainId) {
      throw new Error(`Switch your wallet to ${CHAIN_NAMES[chainId]} and try again`)
    }
  },

  /**
   * Estimates gas through the wallet and adds the margin. A failed estimate means the
   * transaction would fail on-chain: nothing is sent.
   */
  async estimateGas({ rootState }, { tx, chainId, fallback }) {
    try {
      const estimate = await this.$provider.sendRequest({
        method: 'eth_estimateGas',
        params: [{ from: rootState.metamask.ethAccount, ...tx }]
      })
      return withGasMargin(estimate)
    } catch (err) {
      const reason = describeWalletError(err, chainId)
      if (fallback && !/revert|fail|insufficient|blocked|forbidden/i.test(err?.message || '')) {
        return fallback
      }
      throw new Error(`This transaction would fail, so it was not sent: ${reason.message}`)
    }
  },

  /** Sends through the app's transaction flow (gas prices, watcher, notices). */
  async sendWalletTransaction({ dispatch }, { tx, chainId, gas, watcherParams }) {
    try {
      return await dispatch(
        'metamask/sendTransaction',
        { method: 'eth_sendTransaction', params: { ...tx, gas: numberToHex(gas) }, watcherParams },
        { root: true }
      )
    } catch (err) {
      throw describeWalletError(err, chainId)
    }
  },

  /**
   * Deposits `amount` wei into the account.
   * @param {object} params
   * @param {'ethereum'|'gnosis'} params.source ETH from Ethereum via the bridge, or WETH on Gnosis
   * @param {boolean} [params.register] publicly link the wallet address to the Nova address (Ethereum only)
   */
  async deposit({ commit, dispatch, rootState, rootGetters, state }, { amount, source, register = false }) {
    const keypair = session.keypair
    if (!keypair) {
      throw new Error('Open your Nova account first')
    }
    amount = BigInt(amount)
    const chainId = source === 'gnosis' ? NOVA_CHAIN_ID : NOVA_L1_CHAIN_ID
    const owner = rootState.metamask.ethAccount
    const label = { amount: fromWei(amount, 'ether'), currency: 'eth' }
    const watcherParams = {
      title: { path: 'depositing', ...label },
      successTitle: { path: 'depositedValue', ...label }
    }
    const deposit = await import('@/services/nova/deposit.js')

    try {
      commit('SET_ACTION', { type: 'deposit', step: 'network' })
      await dispatch('ensureWalletChain', chainId)

      commit('SET_ACTION', { type: 'deposit', step: 'checks' })
      if (source === 'ethereum') {
        if (!(await deposit.isWithinBridgeLimit(rootGetters['relayer/ethProvider'], amount))) {
          throw new Error(
            'The Gnosis bridge does not accept this amount right now (bridge limits). Try a smaller amount.'
          )
        }
      } else {
        const { balance, allowance } = await deposit.getGnosisWeth(owner)
        if (balance < amount) {
          throw new Error(`Not enough WETH on Gnosis Chain: you have ${fromWei(balance, 'ether')}`)
        }
        if (allowance < amount) {
          commit('SET_ACTION', { type: 'deposit', step: 'approve' })
          const approveTx = {
            to: NOVA_WETH[NOVA_CHAIN_ID],
            data: deposit.encodeWethApproval(amount),
            value: '0x0'
          }
          const gas = await dispatch('estimateGas', {
            tx: approveTx,
            chainId,
            fallback: NOVA_GAS_LIMIT_FALLBACK.APPROVE
          })
          await dispatch('sendWalletTransaction', {
            tx: approveTx,
            chainId,
            gas,
            watcherParams: { title: 'approve', successTitle: 'approved' }
          })
        }
      }

      commit('SET_ACTION', { type: 'deposit', step: 'proving' })
      const { args, extData } = await deposit.buildDeposit({ keypair, amount })

      const tx =
        source === 'ethereum'
          ? {
              to: NOVA_L1_UNWRAPPER,
              data: deposit.encodeEthereumDeposit({ args, extData, register, owner, keypair }),
              value: numberToHex(amount)
            }
          : { to: NOVA_POOL, data: deposit.encodeTransact({ args, extData }), value: '0x0' }

      commit('SET_ACTION', { type: 'deposit', step: 'confirm' })
      const gas = await dispatch('estimateGas', {
        tx,
        chainId,
        fallback: source === 'gnosis' ? NOVA_GAS_LIMIT_FALLBACK.TRANSACT : undefined
      })
      const balanceBefore = state.balance
      const txHash = await dispatch('sendWalletTransaction', { tx, chainId, gas, watcherParams })

      if (source === 'ethereum') {
        commit('SET_PENDING_DEPOSIT', { txHash, amount: amount.toString(), balanceBefore, since: Date.now() })
        dispatch('watchBridge')
      } else {
        await dispatch('refresh')
      }
      return txHash
    } finally {
      commit('SET_ACTION', null)
    }
  },

  /** Refreshes every minute until a bridged deposit shows up in the balance. */
  watchBridge({ dispatch, state }) {
    clearInterval(bridgePoller)
    bridgePoller = setInterval(() => {
      const pending = state.pendingDeposit
      if (!pending || Date.now() - pending.since > BRIDGE_POLL_FOR_MS || !session.keypair) {
        clearInterval(bridgePoller)
        return
      }
      dispatch('refresh')
    }, BRIDGE_POLL_MS)
  },

  lock({ commit }) {
    clearInterval(bridgePoller)
    window.sessionStorage.removeItem(SESSION_KEY)
    Object.assign(session, { keypair: null, tree: null, unspent: [], commitments: [], nullifiers: new Set() })
    commit('CLEAR')
  },

  /** Syncs the pool, verifies the tree against the chain and recomputes the balance. */
  async refresh({ commit, state }) {
    if (!session.keypair || state.status === 'syncing' || state.status === 'scanning') {
      return
    }
    const { syncPool, buildVerifiedTree, scanAccount } = await import('@/services/nova/account.js')
    const keypair = session.keypair
    try {
      commit('SET_STATUS', { status: 'syncing' })
      const { commitments, nullifiers, lastBlock } = await syncPool({
        onProgress: ({ kind, count }) =>
          commit('SET_PROGRESS', { stage: kind === 'nullifiers' ? 'nullifiers' : 'commitments', done: count })
      })
      commit('SET_PROGRESS', { stage: 'tree', done: commitments.length })
      const tree = await buildVerifiedTree(commitments)

      commit('SET_STATUS', { status: 'scanning' })
      const { unspent, balance } = await scanAccount({
        keypair,
        commitments,
        nullifiers,
        onProgress: (done, total) => commit('SET_PROGRESS', { stage: 'notes', done, total })
      })

      if (session.keypair !== keypair) {
        return // locked or switched while syncing
      }
      Object.assign(session, { tree, unspent, commitments, nullifiers })
      commit('SET_BALANCE', { balance: balance.toString(), noteCount: unspent.length, lastBlock })
      commit('SET_STATUS', { status: 'ready' })
    } catch (err) {
      console.error('Nova refresh failed', err)
      commit('SET_STATUS', { status: 'error', error: err.message })
    }
  }
}
