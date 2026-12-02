/**
 * Tornado Cash Nova account state.
 *
 * The account key comes from signing NOVA_SIGN_MESSAGE (no transaction, no gas) and is
 * the same key the original Nova app derives, so existing Nova accounts open here.
 * It is kept outside reactive state and in sessionStorage only: it survives reloads in
 * this tab, not closing it.
 */
import { recover } from 'web3-eth-accounts'
import { toChecksumAddress, utf8ToHex } from 'web3-utils'

import { NOVA_SIGN_MESSAGE } from '@/services/nova/constants.js'
import { Keypair } from '@/services/nova/keypair.js'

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
  lastBlock: 0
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
      lastBlock: 0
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

  lock({ commit }) {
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
