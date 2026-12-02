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
  action: null, // { type, step, detail } while a deposit/transfer/withdrawal is in progress
  pendingDeposit: null, // { txHash, amount, balanceBefore, since } bridged deposit not yet arrived
  relayers: [],
  relayersLoading: false,
  // withdrawals to Ethereum: { txHash, amount, recipient, addedAt, status, claimTxHash }
  // status: signing (bridge validators) | ready (can be completed) | claimed | error
  claims: [],
  notes: [], // { index, amount, spent, transactionHash } the account's notes, newest first
  // is the wallet address linked to this Nova account (others can send to the 0x address)?
  registration: { status: 'unknown', error: '' } // unknown | checking | linked | other | none | error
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
  SET_RELAYERS(state, { list, loading = false }) {
    if (list) {
      state.relayers = list
    }
    state.relayersLoading = loading
  },
  SET_CLAIMS(state, claims) {
    state.claims = claims
  },
  SET_NOTES(state, notes) {
    state.notes = notes
  },
  SET_REGISTRATION(state, registration) {
    state.registration = { error: '', ...registration }
  },
  UPDATE_CLAIM(state, { txHash, ...changes }) {
    state.claims = state.claims.map((c) => (c.txHash === txHash ? { ...c, ...changes } : c))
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
      pendingDeposit: null,
      claims: [],
      notes: [],
      registration: { status: 'unknown', error: '' }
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
        if (register) {
          commit('SET_REGISTRATION', { status: 'linked' })
        }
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

  /** Healthy Nova relayers (gnosis-nova records in the relayer registry). */
  async loadRelayers({ commit, rootGetters }) {
    commit('SET_RELAYERS', { loading: true })
    try {
      const { getNovaRelayers } = await import('@/services/nova/relayer.js')
      const relayers = await getNovaRelayers(rootGetters['relayer/ethProvider'])
      commit('SET_RELAYERS', {
        list: relayers.map((r) => ({
          ...r,
          serviceFee: { ...r.serviceFee, transfer: r.serviceFee.transfer.toString() }
        }))
      })
    } catch (err) {
      console.error('Nova relayers', err)
      commit('SET_RELAYERS', { list: [] })
    }
  },

  /**
   * Largest amount one transfer/withdrawal can send: what the 16 largest notes hold minus
   * the relayer fee for it (the fee only shrinks for a smaller amount), less a small cushion
   * so a gas price rise before sending cannot push amount + fee over the notes.
   */
  async maxAmount({ dispatch }, { type, method, relayerUrl }) {
    const { getMaxAmount, getSpendable } = await import('@/services/nova/spend.js')
    const spendable = getSpendable(session.unspent.map((u) => u.amount))
    if (spendable === 0n) {
      return 0n
    }
    const { fee } = await dispatch('quote', { type, amount: spendable, method, relayerUrl })
    return getMaxAmount({ spendable, fee, cushion: method === 'relayer' ? 10n ** 13n : 0n })
  },

  /**
   * Fees for a transfer/withdrawal now: relayer fee (0 from the wallet) and, for Ethereum
   * withdrawals, the bridge l1Fee.
   */
  async quote({ state, rootGetters }, { type, amount, toEthereum, method, relayerUrl }) {
    const [{ getRelayerFee }, { getL1Fee }, { withPool, retryRead }] = await Promise.all([
      import('@/services/nova/relayer.js'),
      import('@/services/nova/spend.js'),
      import('@/services/nova/pool.js')
    ])
    let relayer = null
    let fee = 0n
    if (method === 'relayer') {
      relayer = state.relayers.find((r) => r.url === relayerUrl) || state.relayers[0]
      if (!relayer) {
        throw new Error(
          'No Nova relayer is available right now. Send it from your wallet on Gnosis Chain instead.'
        )
      }
      const gasPrice = await withPool((_, web3) => web3.eth.getGasPrice())
      fee = getRelayerFee({ relayer, type, amount: BigInt(amount), gasPrice })
    }
    const l1Fee =
      type === 'withdraw' && toEthereum
        ? getL1Fee(
            await retryRead(
              () => rootGetters['relayer/ethProvider'].eth.getGasPrice(),
              'Reading the Ethereum gas price'
            )
          )
        : 0n
    return { relayer, fee, l1Fee }
  },

  /**
   * Shielded transfer or withdrawal.
   * @param {object} params
   * @param {'transfer'|'withdraw'} params.type
   * @param {bigint} params.amount wei the recipient gets (Ethereum withdrawals: before l1Fee)
   * @param {string} params.recipient transfer: Nova address or registered 0x address; withdraw: 0x address
   * @param {boolean} [params.toEthereum] withdraw through the bridge to Ethereum
   * @param {'relayer'|'wallet'} [params.method]
   */
  async spend({ commit, dispatch, state, rootState, rootGetters }, params) {
    const { type, recipient, toEthereum = false, method = 'relayer', relayerUrl } = params
    const keypair = session.keypair
    if (!keypair) {
      throw new Error('Open your Nova account first')
    }
    const amount = BigInt(params.amount)
    const [
      { buildSpend },
      { relayTransaction },
      { withPool },
      { encodeTransact },
      { findRegisteredKeypair }
    ] = await Promise.all([
      import('@/services/nova/spend.js'),
      import('@/services/nova/relayer.js'),
      import('@/services/nova/pool.js'),
      import('@/services/nova/deposit.js'),
      import('@/services/nova/registrations.js')
    ])

    try {
      commit('SET_ACTION', { type, step: 'checks' })
      let recipientKeypair = null
      let recipientAddress = null
      const value = String(recipient || '').trim()
      if (type === 'transfer') {
        if (/^0x[0-9a-fA-F]{128}$/.test(value)) {
          recipientKeypair = Keypair.fromAddress(value)
        } else if (/^0x[0-9a-fA-F]{40}$/.test(value)) {
          recipientKeypair = await findRegisteredKeypair(value)
          if (!recipientKeypair) {
            throw new Error(
              'This Ethereum address has no Nova account registered. Ask for their Nova address.'
            )
          }
        } else {
          throw new Error('Enter a Nova address (0x + 128 characters) or a registered Ethereum address')
        }
      } else {
        if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
          throw new Error('Enter the recipient Ethereum address (0x + 40 characters)')
        }
        recipientAddress = toChecksumAddress(value)
      }

      const { relayer, fee, l1Fee } = await dispatch('quote', {
        type,
        amount,
        toEthereum,
        method,
        relayerUrl
      })

      // prove against current notes and a verified tree
      await dispatch('refresh')
      if (state.status !== 'ready' || !session.tree) {
        throw new Error(state.error || 'Your Nova balance could not be synced. Try again.')
      }

      commit('SET_ACTION', { type, step: 'proving' })
      const { args, extData } = await buildSpend({
        keypair,
        unspent: session.unspent,
        tree: session.tree,
        amount,
        fee,
        recipientKeypair,
        recipient: recipientAddress,
        isL1Withdrawal: toEthereum,
        l1Fee,
        relayer: relayer?.rewardAddress
      })

      // the pool must accept the complete transaction before anyone sends it
      commit('SET_ACTION', { type, step: 'simulate' })
      try {
        await withPool((pool) =>
          pool.methods
            .transact(args, extData)
            .call({ from: rootState.metamask.ethAccount || relayer?.rewardAddress })
        )
      } catch (err) {
        throw new Error(
          `The pool would reject this transaction, so it was not sent: ${err.innerError?.message || err.message}`
        )
      }

      const label = { amount: fromWei(amount, 'ether'), currency: 'eth' }
      let txHash
      if (relayer) {
        commit('SET_ACTION', { type, step: 'relayer', detail: 'QUEUED' })
        txHash = await relayTransaction({
          relayer,
          args,
          extData,
          onStatus: (detail) => commit('SET_ACTION', { type, step: 'relayer', detail })
        })
      } else {
        commit('SET_ACTION', { type, step: 'network' })
        await dispatch('ensureWalletChain', NOVA_CHAIN_ID)
        const tx = { to: NOVA_POOL, data: encodeTransact({ args, extData }), value: '0x0' }
        commit('SET_ACTION', { type, step: 'confirm' })
        const gas = await dispatch('estimateGas', {
          tx,
          chainId: NOVA_CHAIN_ID,
          fallback: NOVA_GAS_LIMIT_FALLBACK.TRANSACT
        })
        const watcherParams =
          type === 'withdraw'
            ? { title: { path: 'withdrawing', ...label }, successTitle: { path: 'withdrawnValue', ...label } }
            : {
                title: { path: 'novaTransferring', ...label },
                successTitle: { path: 'novaTransferred', ...label }
              }
        txHash = await dispatch('sendWalletTransaction', { tx, chainId: NOVA_CHAIN_ID, gas, watcherParams })
      }

      if (type === 'withdraw' && toEthereum) {
        await dispatch('addClaim', {
          txHash,
          amount: (amount - l1Fee).toString(),
          recipient: recipientAddress
        })
      }
      await dispatch('refresh')
      return { txHash, fee, l1Fee }
    } finally {
      commit('SET_ACTION', null)
    }
  },

  /**
   * Whether the wallet address is registered to this Nova account. Reads all registrations
   * (cached after the first time), so it runs on request only.
   */
  async checkRegistration({ commit, state }) {
    const keypair = session.keypair
    if (!keypair || !state.owner) {
      return
    }
    commit('SET_REGISTRATION', { status: 'checking' })
    try {
      const { findRegisteredKeypair } = await import('@/services/nova/registrations.js')
      const registered = await findRegisteredKeypair(state.owner)
      const status = !registered ? 'none' : registered.address() === keypair.address() ? 'linked' : 'other'
      commit('SET_REGISTRATION', { status })
    } catch (err) {
      commit('SET_REGISTRATION', { status: 'error', error: err.message })
    }
  },

  /** Links the wallet address to this Nova account on Ethereum (L1Unwrapper.register). */
  async register({ commit, dispatch, state }) {
    const keypair = session.keypair
    if (!keypair) {
      throw new Error('Open your Nova account first')
    }
    const { encodeRegistration } = await import('@/services/nova/deposit.js')
    commit('SET_ACTION', { type: 'register', step: 'network' })
    try {
      await dispatch('ensureWalletChain', NOVA_L1_CHAIN_ID)
      const tx = {
        to: NOVA_L1_UNWRAPPER,
        data: encodeRegistration({ owner: state.owner, keypair }),
        value: '0x0'
      }
      commit('SET_ACTION', { type: 'register', step: 'confirm' })
      const gas = await dispatch('estimateGas', { tx, chainId: NOVA_L1_CHAIN_ID })
      await dispatch('sendWalletTransaction', {
        tx,
        chainId: NOVA_L1_CHAIN_ID,
        gas,
        watcherParams: { title: 'novaRegistering', successTitle: 'novaRegistered' }
      })
      commit('SET_REGISTRATION', { status: 'linked' })
    } finally {
      commit('SET_ACTION', null)
    }
  },

  /** Remembered withdrawals to Ethereum, stored encrypted with the account's key. */
  async loadClaims({ commit, dispatch }) {
    const keypair = session.keypair
    if (!keypair) {
      return
    }
    const storage = await import('@/services/nova/storage.js')
    const record = await storage.get('meta', `claims_${keypair.pubkey.toString(16)}`)
    let claims = []
    if (record?.data) {
      try {
        claims = JSON.parse(keypair.decrypt(record.data).toString('utf8'))
      } catch {
        claims = []
      }
    }
    commit(
      'SET_CLAIMS',
      claims.map((c) => ({ ...c, status: c.claimTxHash ? 'claimed' : 'checking' }))
    )
    await dispatch('refreshClaims')
  },

  async saveClaims({ state }) {
    const keypair = session.keypair
    if (!keypair) {
      return
    }
    const storage = await import('@/services/nova/storage.js')
    const plain = state.claims.map(({ txHash, amount, recipient, addedAt, claimTxHash }) => ({
      txHash,
      amount,
      recipient,
      addedAt,
      claimTxHash
    }))
    await storage.put('meta', {
      key: `claims_${keypair.pubkey.toString(16)}`,
      data: keypair.encrypt(Buffer.from(JSON.stringify(plain), 'utf8'))
    })
  },

  /** Adds a withdrawal to Ethereum (by its Gnosis transaction) to complete later. */
  async addClaim({ commit, dispatch, state }, { txHash, amount = '', recipient = '' }) {
    const { getWithdrawalMessage } = await import('@/services/nova/claim.js')
    // throws for anything but a Nova withdrawal to Ethereum; also reads amount and recipient
    const details = await getWithdrawalMessage(txHash)
    if (!state.claims.some((c) => c.txHash.toLowerCase() === txHash.toLowerCase())) {
      commit('SET_CLAIMS', [
        {
          txHash,
          amount: amount || details.amount || '',
          recipient: recipient || details.recipient || '',
          addedAt: Date.now(),
          status: 'checking',
          claimTxHash: ''
        },
        ...state.claims
      ])
      await dispatch('saveClaims')
    }
    await dispatch('refreshClaims')
  },

  async refreshClaims({ commit, state, rootGetters }) {
    const { getClaimStatus, getWithdrawalMessage } = await import('@/services/nova/claim.js')
    await Promise.all(
      state.claims
        .filter((c) => c.status !== 'claimed')
        .map(async (c) => {
          try {
            const message = await getWithdrawalMessage(c.txHash)
            commit('UPDATE_CLAIM', {
              txHash: c.txHash,
              status: await getClaimStatus(message, rootGetters['relayer/ethProvider']),
              error: ''
            })
          } catch (err) {
            commit('UPDATE_CLAIM', { txHash: c.txHash, status: 'error', error: err.message })
          }
        })
    )
  },

  /** Completes a withdrawal on Ethereum: the wallet sends executeSignatures to the bridge. */
  async claim({ commit, dispatch, rootGetters }, txHash) {
    const { buildClaimTransaction, getClaimStatus, getWithdrawalMessage } =
      await import('@/services/nova/claim.js')
    commit('SET_ACTION', { type: 'claim', step: 'checks', txHash })
    try {
      await dispatch('ensureWalletChain', NOVA_L1_CHAIN_ID)
      const message = await getWithdrawalMessage(txHash)
      const status = await getClaimStatus(message, rootGetters['relayer/ethProvider'])
      if (status !== 'ready') {
        commit('UPDATE_CLAIM', { txHash, status })
        throw new Error(
          status === 'claimed'
            ? 'This withdrawal was already completed on Ethereum'
            : 'The bridge validators have not signed this withdrawal yet. Try again later.'
        )
      }
      const tx = await buildClaimTransaction(message)
      commit('SET_ACTION', { type: 'claim', step: 'confirm', txHash })
      const gas = await dispatch('estimateGas', { tx, chainId: NOVA_L1_CHAIN_ID })
      const claimTxHash = await dispatch('sendWalletTransaction', {
        tx,
        chainId: NOVA_L1_CHAIN_ID,
        gas,
        watcherParams: { title: 'novaClaiming', successTitle: 'novaClaimed' }
      })
      commit('UPDATE_CLAIM', { txHash, status: 'claimed', claimTxHash })
      await dispatch('saveClaims')
      return claimTxHash
    } finally {
      commit('SET_ACTION', null)
    }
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
      const { utxos, unspent, balance } = await scanAccount({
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
      // the account's notes, newest first (zero-amount change notes are noise)
      const unspentIndexes = new Set(unspent.map((u) => u.index))
      commit(
        'SET_NOTES',
        utxos
          .filter((u) => u.amount > 0n)
          .sort((a, b) => b.index - a.index)
          .map((u) => ({
            index: u.index,
            amount: u.amount.toString(),
            spent: !unspentIndexes.has(u.index),
            transactionHash: commitments[u.index]?.transactionHash || ''
          }))
      )
      commit('SET_STATUS', { status: 'ready' })
    } catch (err) {
      console.error('Nova refresh failed', err)
      commit('SET_STATUS', { status: 'error', error: err.message })
    }
  }
}
