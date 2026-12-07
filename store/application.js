import networkConfig from '@/networkConfig.js'
import { cachedEventsLength, eventsType } from '@/constants/index.js'

import MulticallABI from '@/abis/Multicall.json'
import InstanceABI from '@/abis/Instance.abi.json'
import TornadoProxyABI from '@/abis/TornadoProxy.abi.json'

import { ACTION, ACTION_GAS } from '@/constants/variables.js'
import { graph, treesInterface, EventsFactory } from '@/services/index.js'

import {
  randomBN,
  parseNote,
  toFixedHex,
  saveAsFile,
  isEmptyArray,
  decimalPlaces,
  parseHexNote,
  checkCommitments,
  buffPedersenHash
} from '@/utils/index.js'

import { buildGroth16, download, getTornadoKeys } from './snark.js'
import { toWei, numberToHex, isAddress } from 'web3-utils'
import { toBN, pow10 } from '@/utils/bn.js'
import { createWeb3 } from '@/utils/web3.js'
import { formatRpcError, isRateLimitError } from '@/utils/rpcError.js'
import websnarkUtils from 'websnark/src/utils'

let groth16

const getStatisticStore = (acc, { tokens }) => {
  Object.entries(tokens).forEach(([currency, { instanceAddress }]) => {
    acc[currency] = Object.assign({}, acc[currency])

    Object.keys(instanceAddress).forEach((amount) => {
      if (!acc[currency][amount]) {
        acc[currency][amount] = {
          latestDeposits: [],
          nextDepositIndex: null,
          anonymitySet: null
        }
      }
    })
  })
  return acc
}

const defaultStatistics = Object.values(networkConfig).reduce(getStatisticStore, {})

const state = () => {
  return {
    note: null,
    commitment: null,
    prefix: null,
    notes: {},
    statistic: defaultStatistics,
    ip: {},
    selectedInstance: { currency: 'eth', amount: 0.1 },
    selectedStatistic: { currency: 'eth', amount: 0.1 },
    withdrawType: 'relayer',
    ethToReceive: '20000000000000000',
    defaultEthToReceive: '20000000000000000',
    withdrawNote: ''
  }
}

const mutations = {
  SAVE_DEPOSIT(state, { note, commitment, prefix }) {
    state.note = note
    state.commitment = commitment
    state.prefix = prefix
  },
  SAVE_PROOF(state, { proof, args, note }) {
    state.notes[note] = { proof, args }
  },
  REMOVE_PROOF(state, { note }) {
    delete state.notes[note]
  },
  SAVE_LAST_INDEX(state, { nextDepositIndex, anonymitySet, currency, amount }) {
    const currentState = state.statistic[currency][amount]
    state.statistic[currency][`${amount}`] = { ...currentState, nextDepositIndex, anonymitySet }
  },
  SAVE_LAST_EVENTS(state, { latestDeposits, currency, amount }) {
    const currentState = state.statistic[currency][amount]
    state.statistic[currency][`${amount}`] = { ...currentState, latestDeposits }
  },
  SET_SELECTED_INSTANCE(state, selectedInstance) {
    state.selectedInstance = selectedInstance
  },
  SET_SELECTED_STATISTIC(state, selectedStatistic) {
    state.selectedStatistic = selectedStatistic
  },
  SET_WITHDRAW_TYPE(state, { withdrawType }) {
    state['withdrawType'] = withdrawType
  },
  SAVE_ETH_TO_RECEIVE(state, { ethToReceive }) {
    state['ethToReceive'] = ethToReceive
  },
  SAVE_DEFAULT_ETH_TO_RECEIVE(state, { ethToReceive }) {
    state['defaultEthToReceive'] = ethToReceive
  },
  SET_WITHDRAW_NOTE(state, withdrawNote) {
    state.withdrawNote = withdrawNote
  }
}

const getters = {
  eventsInterface: (state, getters, rootState, rootGetters) => {
    const netId = rootGetters['metamask/netId']
    const { url } = rootState.settings[`netId${netId}`].rpc
    return new EventsFactory(url)
  },
  instanceContract:
    (state, getters, rootState) =>
    ({ currency, amount, netId }) => {
      const config = networkConfig[`netId${netId}`]
      const { url } = rootState.settings[`netId${netId}`].rpc
      const address = config.tokens[currency].instanceAddress[amount]
      const web3 = createWeb3(url)
      return new web3.eth.Contract(InstanceABI, address)
    },
  multicallContract:
    (state, getters, rootState) =>
    ({ netId }) => {
      const config = networkConfig[`netId${netId}`]
      const { url } = rootState.settings[`netId${netId}`].rpc
      const web3 = createWeb3(url)
      return new web3.eth.Contract(MulticallABI, config.multicall)
    },
  tornadoProxyContract:
    (state, getters, rootState) =>
    ({ netId }) => {
      const {
        'tornado-proxy.contract.tornadocash.eth': tornadoProxy,
        'tornado-router.contract.tornadocash.eth': tornadoRouter,
        'tornado-proxy-light.contract.tornadocash.eth': tornadoProxyLight
      } = networkConfig[`netId${netId}`]

      const proxyContract = tornadoRouter || tornadoProxy || tornadoProxyLight
      const { url } = rootState.settings[`netId${netId}`].rpc
      const web3 = createWeb3(url)
      return new web3.eth.Contract(TornadoProxyABI, proxyContract)
    },
  currentContract: (state, getters) => (params) => {
    return getters.tornadoProxyContract(params)
  },
  withdrawGas: (state, getters) => {
    let action = ACTION.WITHDRAW_WITH_EXTRA

    if (getters.hasEnabledLightProxy) {
      action = ACTION.WITHDRAW
    }

    if (getters.isOptimismConnected) {
      action = ACTION.OP_WITHDRAW
    }

    if (getters.isArbitrumConnected) {
      action = ACTION.ARB_WITHDRAW
    }

    return ACTION_GAS[action]
  },
  networkFee: (state, getters, rootState, rootGetters) => {
    const gasPrice = rootGetters['gasPrices/gasPrice']

    const networkFee = toBN(gasPrice).mul(toBN(getters.withdrawGas))

    if (getters.isOptimismConnected) {
      const l1Fee = rootGetters['gasPrices/l1Fee']
      return networkFee.add(toBN(l1Fee))
    }

    return networkFee
  },
  relayerFee: (state, getters, rootState, rootGetters) => {
    const { currency, amount } = rootState.application.selectedStatistic
    const { decimals } = rootGetters['metamask/networkConfig'].tokens[currency]
    const nativeCurrency = rootGetters['metamask/nativeCurrency']
    const total = toBN(rootGetters['token/fromDecimals'](amount.toString()))
    const fee = rootState.relayer.selectedRelayer.tornadoServiceFee
    const decimalsPoint = decimalPlaces(fee)
    const roundDecimal = 10 ** decimalsPoint
    const aroundFee = toBN(parseInt(fee * roundDecimal, 10))
    const tornadoServiceFee = total.mul(aroundFee).div(toBN(roundDecimal * 100))
    const ethFee = getters.networkFee
    switch (currency) {
      case nativeCurrency: {
        return ethFee.add(tornadoServiceFee)
      }
      default: {
        const price = rootState.price.prices[currency]
        if (!price || price === '0') {
          return tornadoServiceFee
        }
        const tokenFee = ethFee.mul(pow10(decimals)).div(toBN(price))
        return tokenFee.add(tornadoServiceFee)
      }
    }
  },
  ethToReceiveInToken: (state, getters, rootState, rootGetters) => {
    const { currency } = rootState.application.selectedStatistic
    const { decimals } = rootGetters['metamask/networkConfig'].tokens[currency]
    const price = rootState.price.prices[currency]
    if (!price || price === '0') {
      return toBN(0)
    }
    const ethToReceive = toBN(state.ethToReceive)
    return ethToReceive.mul(pow10(decimals)).div(toBN(price))
  },
  isNotEnoughTokens: (state, getters, rootState, rootGetters) => {
    const { amount, currency } = rootState.application.selectedStatistic
    let total = toBN(rootGetters['token/fromDecimals'](amount.toString()))

    if (state.withdrawType === 'relayer') {
      const relayerFee = getters.relayerFee
      const nativeCurrency = rootGetters['metamask/nativeCurrency']

      if (currency === nativeCurrency) {
        total = total.sub(relayerFee)
      } else {
        const ethToReceiveInToken = getters.ethToReceiveInToken
        total = total.sub(relayerFee).sub(ethToReceiveInToken)
      }
    }

    return total.isNeg()
  },
  maxEthToReceive: (state, getters, rootState, rootGetters) => {
    const { currency, amount } = rootState.application.selectedStatistic
    const { decimals } = rootGetters['metamask/networkConfig'].tokens[currency]
    const total = toBN(rootGetters['token/fromDecimals'](amount.toString()))
    const price = rootState.price.prices[currency]
    const relayerFee = getters.relayerFee
    if (!price || price === '0') {
      return toBN(0)
    }
    return total.sub(relayerFee).mul(toBN(price)).div(pow10(decimals))
  },
  selectedCurrency: (state, getters, rootState, rootGetters) => {
    const tokens = rootGetters['metamask/networkConfig'].tokens
    return tokens[state.selectedInstance.currency].symbol
  },
  selectedStatisticCurrency: (state, getters, rootState, rootGetters) => {
    const tokens = rootGetters['metamask/networkConfig'].tokens
    return tokens[state.selectedStatistic.currency].symbol
  },
  lastEventIndex:
    (state) =>
    ({ currency, amount }) => {
      return state.statistic[currency][amount].anonymitySet
    },
  latestDeposits: (state) => {
    const { currency, amount } = state.selectedStatistic
    return state.statistic[currency][amount].latestDeposits
  },
  hasEnabledLightProxy: (state, getters, rootState, rootGetters) => {
    return Boolean(rootGetters['metamask/networkConfig']['tornado-proxy-light.contract.tornadocash.eth'])
  },
  isOptimismConnected: (state, getters, rootState, rootGetters) => {
    const netId = rootGetters['metamask/netId']
    return Number(netId) === 10
  },
  isArbitrumConnected: (state, getters, rootState, rootGetters) => {
    const netId = rootGetters['metamask/netId']
    return Number(netId) === 42161
  }
}

const actions = {
  setAndUpdateStatistic({ dispatch, commit }, { currency, amount }) {
    commit('SET_SELECTED_STATISTIC', { currency, amount })
    dispatch('updateSelectEvents')
  },
  async updateSelectEvents({ dispatch, commit, state, rootGetters, getters }) {
    const netId = rootGetters['metamask/netId']
    const { currency, amount } = state.selectedStatistic

    const eventService = getters.eventsInterface.getService({ netId, amount, currency })

    let statistic = []
    try {
      const graphEvents = await eventService.getEventsFromGraph({ methodName: 'getStatistic' })
      statistic = graphEvents?.events || []

      if (!statistic.length) {
        const fresh = await eventService.getStatisticsRpc({ eventsCount: 10 })
        statistic = fresh || []
      }
    } catch (err) {
      console.warn('updateSelectEvents events fetch failed:', err.message)
    }

    statistic = statistic.sort((a, b) => Number(a.leafIndex) - Number(b.leafIndex))

    const latestDeposits = []
    for (const event of statistic.slice(-10)) {
      latestDeposits.unshift({
        index: event.leafIndex,
        depositTime: this.$moment.unix(event.timestamp).fromNow()
      })
    }

    if (latestDeposits.length) {
      commit('SAVE_LAST_EVENTS', {
        amount,
        currency,
        latestDeposits
      })
    }

    try {
      const { nextDepositIndex, anonymitySet } = await dispatch('getLastDepositIndex', {
        currency,
        amount,
        netId
      })
      if (nextDepositIndex != null) {
        commit('SAVE_LAST_INDEX', {
          amount,
          currency,
          anonymitySet: anonymitySet?.toString?.(10) ?? anonymitySet,
          nextDepositIndex
        })
      }
    } catch (err) {
      console.warn('updateSelectEvents getLastDepositIndex failed:', err.message)
    }
  },
  async updateEvents({ getters, rootGetters }, payload) {
    try {
      const eventService = getters.eventsInterface.getService(payload)

      const freshEvents = await eventService.updateEvents(payload.type)

      return freshEvents
    } catch (err) {
      console.warn(`updateEvents failed (${payload.type}):`, err.message)
      return null
    }
  },
  async updateCurrentEvents({ dispatch, rootGetters }, { amount, currency, lastEvent, type, netId }) {
    let lastBlock = lastEvent
    const nativeCurrency = rootGetters['metamask/nativeCurrency']
    const { deployedBlock } = networkConfig[`netId${netId}`]

    if (currency === nativeCurrency && !lastEvent) {
      lastBlock = await this.$indexedDB(netId).getFromIndex({
        indexName: 'name',
        storeName: 'lastEvents',
        key: `${type}s_${currency}_${amount}`
      })
    }

    const params = {
      type,
      netId,
      amount,
      currency,
      fromBlock: lastBlock ? Number(lastBlock.blockNumber) + 1 : deployedBlock
    }

    const events = await dispatch('updateEvents', params)

    return events
  },
  async getLastDepositIndex({ getters, dispatch }, params) {
    let lastError
    let failedOver = false

    // Retry a few times — Infura 429 / public RPC blips are common at startup
    // when price + gas + nextIndex jobs overlap. On sustained rate-limits, rotate RPC.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const contractInstance = getters.instanceContract(params)
        const nextDepositIndex = await contractInstance.methods.nextIndex().call()

        return {
          nextDepositIndex,
          anonymitySet: toBN(nextDepositIndex)
        }
      } catch (err) {
        lastError = err
        if (!failedOver && isRateLimitError(err)) {
          failedOver = true
          await dispatch(
            'settings/failoverRpc',
            { netId: params.netId, reason: 'nextIndex rate limit' },
            { root: true }
          )
          continue
        }
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)))
      }
    }

    // Do not throw: background callers (loadAllNotesData) fire many parallel
    // nextIndex RPCs and Infura 429s were bubbling as Nuxt error overlays.
    console.warn(
      `getLastDepositIndex failed (${params.currency} ${params.amount}):`,
      formatRpcError(lastError)
    )
    return {
      nextDepositIndex: null,
      anonymitySet: null
    }
  },
  async loadEncryptedEvents(_, { netId }) {
    try {
      const module = await download({
        contentType: 'string',
        name: `events/encrypted_notes_${netId}.json.zip`
      })

      if (module) {
        const events = JSON.parse(module)

        return {
          events,
          lastBlock: events[events.length - 1].blockNumber
        }
      }
    } catch (err) {
      throw new Error(`Method loadCachedEvents has error: ${err.message}`)
    }
  },
  prepareDeposit({ getters, dispatch, commit, rootGetters }, { prefix } = {}) {
    try {
      if (!prefix || typeof prefix !== 'string') {
        console.warn('prepareDeposit skipped: invalid deposit prefix')
        return false
      }

      const [, currency, amount, netId] = prefix.split('-')
      if (!currency || amount == null || !netId) {
        console.warn('prepareDeposit skipped: invalid deposit prefix', prefix)
        return false
      }

      const contractInstance = getters.instanceContract({ currency, amount, netId })

      const secret = randomBN(31)
      const nullifier = randomBN(31)

      const preimage = Buffer.concat([nullifier.toBuffer('le', 31), secret.toBuffer('le', 31)])

      const commitment = buffPedersenHash(preimage)
      const commitmentHex = toFixedHex(commitment)

      const note = `0x${preimage.toString('hex')}`

      commit('SAVE_DEPOSIT', { note, commitment: commitmentHex, prefix })

      // Download must stay synchronous with the Deposit click. A setTimeout here
      // loses browser user-activation and Chromium silently blocks the file.
      const isEnabled = rootGetters['encryptedNote/isEnabledSaveFile']
      if (isEnabled) {
        try {
          dispatch('saveFile', { prefix, note })
        } catch (err) {
          console.warn('Note backup file download failed', err?.message || err)
        }
      }

      if (!contractInstance.options.address) {
        throw new Error(this.app.i18n.t('networkIsNotSupported'))
      }
      return true
    } catch (e) {
      console.error('prepareDeposit', e)
      return false
    }
  },
  saveFile(_, { prefix, note }) {
    try {
      if (!prefix || !note) {
        return false
      }
      const data = new Blob([`${prefix}-${note}`], { type: 'text/plain;charset=utf-8' })
      return saveAsFile(data, `backup-${prefix}-${note.slice(0, 10)}.txt`)
    } catch (err) {
      console.error('saveFile', err.message)
      return false
    }
  },
  async getEncryptedEventsFromDb(_, { netId }) {
    try {
      const idb = this.$indexedDB(netId)

      if (idb.isBlocked) {
        return []
      }

      const cachedEvents = await idb.getAll({ storeName: 'encrypted_events' })

      return cachedEvents
    } catch (err) {
      console.warn(`Method getEventsFromDb has error: ${err.message}`)
    }
  },
  async getEncryptedNotes({ rootState, rootGetters, dispatch, getters }) {
    try {
      const { netId } = rootState.metamask
      const rpc = rootGetters['settings/currentRpc']
      let { ENCRYPTED_NOTES_BLOCK: deployedBlock } = networkConfig[`netId${netId}`].constants

      const contractInstance = getters.tornadoProxyContract({ netId })

      let cachedEvents = await dispatch('getEncryptedEventsFromDb', { netId })

      const networksWithCache = {
        1: cachedEventsLength.mainnet.ENCRYPTED_NOTES,
        56: cachedEventsLength.bsc.ENCRYPTED_NOTES
      }

      const LENGTH_CACHE = networksWithCache[Number(netId)]

      if (
        ((isEmptyArray(cachedEvents) || !cachedEvents) && networksWithCache[Number(netId)]) ||
        cachedEvents.length < LENGTH_CACHE
      ) {
        ;({ events: cachedEvents } = await dispatch('loadEncryptedEvents', { netId }))
      }

      const hasCache = Boolean(cachedEvents && cachedEvents.length)

      if (hasCache) {
        const [lastEvent] = cachedEvents
          .sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber))
          .slice(-1)

        deployedBlock = Number(lastEvent.blockNumber) + 1
      }

      const web3 = this.$provider.getWeb3(rpc.url)
      const currentBlockNumber = await web3.eth.getBlockNumber()

      let events = []

      const { events: graphEvents, lastSyncBlock } = await graph.getAllEncryptedNotes({
        netId,
        fromBlock: deployedBlock
      })

      if (lastSyncBlock) {
        deployedBlock = lastSyncBlock
      }

      const blockDifference = Math.ceil(currentBlockNumber - deployedBlock)
      const divisor = hasCache ? 2 : 10

      let blockRange = blockDifference > divisor ? blockDifference / divisor : blockDifference

      if (Number(netId) === 56) {
        blockRange = 4950
      }

      let numberParts = blockDifference === 0 ? 1 : Math.ceil(blockDifference / blockRange)
      const part = Math.ceil(blockDifference / numberParts)

      let fromBlock = deployedBlock
      let toBlock = deployedBlock + part

      if (Number(toBlock) >= Number(currentBlockNumber) || toBlock === deployedBlock) {
        toBlock = 'latest'
        numberParts = 1
      }

      for (let i = 0; i < numberParts; i++) {
        const partOfEvents = await contractInstance.getPastEvents('EncryptedNote', {
          toBlock,
          fromBlock
        })
        if (partOfEvents) {
          events = events.concat(partOfEvents)
        }
        fromBlock = toBlock
        toBlock += part
      }

      if (events && events.length) {
        events = events
          .filter((i) => i.returnValues.encryptedNote)
          .map((e) => ({
            txHash: e.transactionHash,
            transactionHash: e.transactionHash,
            blockNumber: Number(e.blockNumber),
            encryptedNote: e.returnValues.encryptedNote
          }))
      }

      const allEvents = [].concat(cachedEvents, graphEvents, events)

      await dispatch('saveEncryptedEventsToDB', { events: allEvents, netId })

      return allEvents
    } catch (err) {
      console.log('getEncryptedNotes', err)
    }
  },
  async saveEncryptedEventsToDB(_, { events, netId }) {
    const idb = this.$indexedDB(netId)

    if (!events || !events.length || idb.isBlocked) {
      return
    }

    await idb.createMultipleTransactions({
      data: events,
      storeName: `encrypted_events`
    })
  },
  async sendDeposit({ state, rootState, getters, rootGetters, dispatch, commit }, { isEncrypted }) {
    try {
      const { commitment, note, prefix } = state

      let [, currency, amount, netId] = prefix.split('-')
      const config = networkConfig[`netId${netId}`]
      const contractInstance = getters.tornadoProxyContract({ netId })

      if (!state.commitment) {
        throw new Error(this.app.i18n.t('failToGenerateNote'))
      }

      const { nextDepositIndex: index } = await dispatch('getLastDepositIndex', { netId, currency, amount })
      if (index == null) {
        throw new Error(this.app.i18n.t('rpcSelectError') || 'Failed to fetch deposit index from RPC')
      }

      const { ethAccount } = rootState.metamask
      const nativeCurrency = rootGetters['metamask/nativeCurrency']
      const isNative = currency === nativeCurrency

      const value = isNative ? toWei(amount, 'ether') : '0'
      const instance = config.tokens[currency].instanceAddress[amount]

      let params = [instance, commitment, []]

      if (isEncrypted) {
        const encryptedNote = await dispatch(
          'encryptedNote/getEncryptedNote',
          { data: `${instance}-${note}` },
          { root: true }
        )

        params = [instance, commitment, encryptedNote]
      }

      const data = contractInstance.methods.deposit(...params).encodeABI()
      const gas = await contractInstance.methods.deposit(...params).estimateGas({ from: ethAccount, value })

      const callParams = {
        method: 'eth_sendTransaction',
        params: {
          to: contractInstance.options.address,
          gas: numberToHex(Number(gas) + 50000),
          value: numberToHex(value),
          data
        },
        watcherParams: {
          title: { path: 'depositing', amount, currency },
          successTitle: {
            path: 'depositedValue',
            amount,
            currency
          },
          storeType: isEncrypted ? 'encryptedTxs' : 'txs'
        },
        isAwait: false
      }

      const txHash = await dispatch('metamask/sendTransaction', callParams, { root: true })

      // there may be a race condition, you need to request an index and a timestamp of the deposit after tx is mined
      const timestamp = Math.round(new Date().getTime() / 1000)

      const { nullifierHex, commitmentHex } = parseHexNote(state.note)
      const storeType = isEncrypted ? 'encryptedTxs' : 'txs'

      const accounts = rootGetters['encryptedNote/accounts']

      const tx = {
        txHash,
        type: 'Deposit',
        note,
        amount,
        storeType,
        prefix,
        netId,
        timestamp,
        index,
        nullifierHex,
        commitmentHex,
        currency
      }
      console.log('tx', tx)

      if (isEncrypted) {
        tx.note = params[2]
        tx.owner = isAddress(accounts.encrypt) ? accounts.encrypt : ''
        tx.backupAccount = isAddress(accounts.backup) ? accounts.backup : ''
      }

      commit('txHashKeeper/SAVE_TX_HASH', tx, { root: true })
    } catch (e) {
      console.error('sendDeposit', e)
      return false
    }
  },
  async checkSpentEventFromNullifier({ getters, dispatch }, parsedNote) {
    try {
      const isSpent = await dispatch('loadEvent', {
        note: parsedNote,
        eventName: 'nullifierHash',
        type: eventsType.WITHDRAWAL,
        methodName: 'getAllWithdrawals',
        eventToFind: parsedNote.nullifierHex
      })

      return Boolean(isSpent)
    } catch (err) {
      console.error(`Method checkSpentEventFromNullifier has error: ${err.message}`)
    }
  },
  async checkRoot({ getters, dispatch }, { root, parsedNote, loaded }) {
    const contractInstance = getters.instanceContract(parsedNote)

    const isKnownRoot = await contractInstance.methods.isKnownRoot(root).call()

    if (!isKnownRoot) {
      // almost always deposits that did not load, which "Invalid Root" did not tell anyone
      const incomplete =
        loaded == null ? null : await dispatch('incompleteDepositsMessage', { ...parsedNote, loaded })
      throw Object.assign(new Error(incomplete || this.app.i18n.t('invalidRoot')), {
        expected: Boolean(incomplete)
      })
    }
  },
  /**
   * The message for a pool whose deposits did not all load (`loaded` below the contract's
   * count), or null. The Graph can be down or a few minutes behind a new deposit; telling
   * the user the note is invalid would be wrong, and alarming.
   */
  async incompleteDepositsMessage({ dispatch }, { currency, amount, netId, loaded }) {
    const { nextDepositIndex } = await dispatch('getLastDepositIndex', { currency, amount, netId })
    if (nextDepositIndex == null || Number(loaded) >= Number(nextDepositIndex)) {
      return null
    }
    return this.app.i18n.t('depositsNotFullyLoaded', {
      loaded: Number(loaded),
      total: Number(nextDepositIndex)
    })
  },
  /** Why a note's deposit was not found: the pool's deposits did not all load, or it is not there. */
  async missingDepositMessage({ dispatch }, { currency, amount, netId }) {
    try {
      const synced = await dispatch('updateEvents', { currency, amount, netId, type: eventsType.DEPOSIT })
      const message = await dispatch('incompleteDepositsMessage', {
        currency,
        amount,
        netId,
        loaded: synced?.events?.length ?? 0
      })
      if (message) {
        return message
      }
    } catch (err) {
      console.warn('missingDepositMessage:', err.message)
    }
    return this.app.i18n.t('thereIsNoRelatedDeposit')
  },
  async buildTree({ dispatch }, { currency, amount, netId, commitmentHex }) {
    const treeInstanceName = `${currency}_${amount}`
    const params = { netId, amount, currency }

    const treeService = treesInterface.getService({
      ...params,
      commitment: commitmentHex,
      instanceName: treeInstanceName
    })

    const [cachedTree, eventsData] = await Promise.all([
      treeService.getTree(),
      dispatch('updateEvents', { ...params, type: eventsType.DEPOSIT })
    ])

    const commitments = eventsData.events.map((el) => el.commitment.toString(10))

    let tree = cachedTree
    if (tree) {
      const newLeaves = commitments.slice(tree.elements.length)
      tree.bulkInsert(newLeaves)
    } else {
      console.log('events', eventsData)
      checkCommitments(eventsData.events)
      tree = treeService.createTree({ events: commitments })
    }

    const root = toFixedHex(tree.root)
    await dispatch('checkRoot', { root, parsedNote: params, loaded: tree.elements.length })

    await treeService.saveTree({ tree })

    return { tree, root }
  },
  async createSnarkProof(
    { rootGetters, rootState, state, getters },
    { root, note, tree, recipient, leafIndex }
  ) {
    const { pathElements, pathIndices } = tree.path(leafIndex)
    console.log('pathElements, pathIndices', pathElements, pathIndices)

    const nativeCurrency = rootGetters['metamask/nativeCurrency']
    const withdrawType = state.withdrawType

    let relayer = BigInt(recipient)
    let fee = BigInt(0)
    let refund = BigInt(0)

    if (withdrawType === 'relayer') {
      let totalRelayerFee = getters.relayerFee
      relayer = BigInt(rootState.relayer.selectedRelayer.address)

      if (note.currency !== nativeCurrency) {
        refund = BigInt(state.ethToReceive.toString())
        totalRelayerFee = totalRelayerFee.add(getters.ethToReceiveInToken)
      }

      fee = BigInt(totalRelayerFee.toString())
    }

    const input = {
      // public
      fee,
      root,
      refund,
      relayer,
      recipient: BigInt(recipient),
      nullifierHash: note.nullifierHash,
      // private
      pathIndices,
      pathElements,
      secret: note.secret,
      nullifier: note.nullifier
    }

    const { circuit, provingKey } = await getTornadoKeys()

    if (!groth16) {
      groth16 = await buildGroth16()
    }

    console.log('Start generating SNARK proof', input)
    console.time('SNARK proof time')
    const proofData = await websnarkUtils.genWitnessAndProve(groth16, input, circuit, provingKey)
    const { proof } = websnarkUtils.toSolidityInput(proofData)

    const args = [
      toFixedHex(input.root),
      toFixedHex(input.nullifierHash),
      toFixedHex(input.recipient, 20),
      toFixedHex(input.relayer, 20),
      toFixedHex(input.fee),
      toFixedHex(input.refund)
    ]
    return { args, proof }
  },
  async prepareWithdraw({ dispatch, getters, commit }, { note, recipient }) {
    commit('REMOVE_PROOF', { note })
    try {
      const parsedNote = parseNote(note)

      // Prefer the cheap deposit lookup before building a full merkle tree.
      const depositEvent = await dispatch('loadDepositEvent', { withdrawNote: note })
      if (!depositEvent) {
        throw Object.assign(new Error(await dispatch('missingDepositMessage', parsedNote)), {
          expected: true
        })
      }

      // loadDepositEvent already ran the (withdrawal-events based) spent check
      if (depositEvent.isSpent) {
        throw new Error(this.app.i18n.t('noteHasBeenSpent'))
      }

      const { tree, root } = await dispatch('buildTree', parsedNote)

      const leafIndex = tree.indexOf(parsedNote.commitmentHex)
      if (leafIndex < 0) {
        throw new Error(this.app.i18n.t('thereIsNoRelatedDeposit'))
      }

      const { proof, args } = await dispatch('createSnarkProof', {
        root,
        tree,
        recipient,
        note: parsedNote,
        leafIndex
      })
      console.timeEnd('SNARK proof time')
      commit('SAVE_PROOF', { proof, args, note })
    } catch (e) {
      const message = e?.message || String(e)
      const expected =
        e?.expected ||
        message === this.app.i18n.t('thereIsNoRelatedDeposit') ||
        message === this.app.i18n.t('noteHasBeenSpent') ||
        /no related deposit|already spent|Index out of bounds/i.test(message)

      if (!expected) {
        console.error('prepareWithdraw', e)
      }
      throw new Error(message)
    }
  },
  async withdraw({ state, rootState, dispatch, getters }, { note }) {
    try {
      // only a note whose proof prepareWithdraw made (never an empty or other note)
      if (!note || !state.notes[note]) {
        throw new Error(this.app.i18n.t('internalError'))
      }
      const [, currency, amount, netId] = note.split('-')
      const config = networkConfig[`netId${netId}`]
      const { proof, args } = state.notes[note]
      const { ethAccount } = rootState.metamask

      const contractInstance = getters.tornadoProxyContract({ netId })

      const instance = config.tokens[currency].instanceAddress[amount]
      const params = [instance, proof, ...args]

      // args[5] is toFixedHex(refund) (32-byte padded). Wallets/RPCs expect a
      // quantity hex for `value`, matching the deposit path's numberToHex usage.
      const refundValue = numberToHex(BigInt(args[5]))

      const data = contractInstance.methods.withdraw(...params).encodeABI()
      const gas = await contractInstance.methods
        .withdraw(...params)
        .estimateGas({ from: ethAccount, value: refundValue })

      const callParams = {
        method: 'eth_sendTransaction',
        params: {
          data,
          value: refundValue,
          to: contractInstance.options.address,
          gas: numberToHex(Number(gas) + 200000)
        },
        watcherParams: {
          title: { path: 'withdrawing', amount, currency },
          successTitle: {
            amount,
            currency,
            path: 'withdrawnValue'
          },
          onSuccess: (txHash) => {
            dispatch('txHashKeeper/updateDeposit', { amount, currency, netId, note, txHash }, { root: true })
          }
        },
        isAwait: false,
        isSaving: false
      }

      await dispatch('metamask/sendTransaction', callParams, { root: true })
    } catch (e) {
      console.error(e)
      throw new Error(e.message)
    }
  },
  async loadAllNotesData({ dispatch, rootState }) {
    // The pools of the chain on screen now. Each lookup runs a moment later; if the wallet
    // moves to another chain meanwhile (the app starts on Ethereum, then the wallet connects
    // elsewhere), that chain's pools are loaded instead: asking the new chain about the old
    // chain's pools failed, four retries each, and held up the jobs queued after this.
    const netId = Number(rootState.metamask.netId)
    if (!networkConfig[`netId${netId}`]) {
      return
    }
    const { tokens } = networkConfig[`netId${netId}`]
    const jobs = []

    for (const [currency, { instanceAddress }] of Object.entries(tokens)) {
      for (const amount in instanceAddress) {
        if (instanceAddress[amount]) {
          jobs.push({ currency, amount })
        }
      }
    }

    // Cap concurrency — Infura 429s / browser "Failed to fetch" from parallel
    // nextIndex fan-out were common alongside price + gas polling.
    const concurrency = 1
    for (let i = 0; i < jobs.length; i += concurrency) {
      if (Number(rootState.metamask.netId) !== netId) {
        return dispatch('loadAllNotesData')
      }
      await Promise.all(
        jobs.slice(i, i + concurrency).map((job) => dispatch('updateLastIndex', { ...job, netId }))
      )
      if (i + concurrency < jobs.length) {
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
    }
  },
  async updateLastIndex(
    { dispatch, commit, rootState },
    { currency, amount, netId = rootState.metamask.netId }
  ) {
    try {
      const { nextDepositIndex, anonymitySet } = await dispatch('getLastDepositIndex', {
        currency,
        netId,
        amount
      })

      // statistics are kept per currency and amount: another chain's numbers would show
      // under the same pool name once the wallet has switched
      if (nextDepositIndex == null || Number(rootState.metamask.netId) !== Number(netId)) {
        return
      }

      commit('SAVE_LAST_INDEX', {
        amount,
        currency,
        anonymitySet,
        nextDepositIndex
      })
    } catch (err) {
      console.warn('updateLastIndex failed:', currency, amount, err.message)
    }
  },
  async loadEvent({ getters, rootGetters }, { note, type, eventName, eventToFind }) {
    try {
      const eventService = getters.eventsInterface.getService(note)

      const foundEvent = await eventService.findEvent({ eventName, eventToFind, type })

      return foundEvent
    } catch (err) {
      console.error(`Method loadEvent has error: ${err.message}`)
    }
  },
  async loadDepositEvent({ state, dispatch }, { withdrawNote }) {
    try {
      const note = parseNote(withdrawNote)

      const lastEvent = await dispatch('loadEvent', {
        note,
        eventName: 'commitment',
        type: eventsType.DEPOSIT,
        methodName: 'getAllDeposits',
        eventToFind: note.commitmentHex
      })

      if (lastEvent) {
        const poolStats = state.statistic?.[note.currency]?.[note.amount] || {}
        const nextDepositIndex = poolStats.nextDepositIndex
        const depositsPast =
          nextDepositIndex != null ? Number(nextDepositIndex) - Number(lastEvent.leafIndex) - 1 : 0

        const isSpent = await dispatch('checkSpentEventFromNullifier', note)

        return {
          isSpent,
          depositsPast,
          timestamp: lastEvent.timestamp,
          leafIndex: lastEvent.leafIndex,
          txHash: lastEvent.transactionHash,
          depositBlock: lastEvent.blockNumber
        }
      }
    } catch (err) {
      // Invalid / unknown notes are expected on the compliance + withdraw forms.
      const message = err?.message || String(err)
      if (!/invalid|hex|note/i.test(message)) {
        console.error(`Method loadDepositEvent has error: ${message}`)
      }
    }
  },
  async loadWithdrawalEvent({ dispatch }, { withdrawNote }) {
    try {
      const note = parseNote(withdrawNote)

      const lastEvent = await dispatch('loadEvent', {
        note,
        eventName: 'nullifierHash',
        type: eventsType.WITHDRAWAL,
        methodName: 'getAllWithdrawals',
        eventToFind: note.nullifierHex
      })

      if (lastEvent) {
        return {
          to: lastEvent.to,
          fee: lastEvent.fee,
          txHash: lastEvent.transactionHash,
          blockNumber: lastEvent.blockNumber
        }
      }
    } catch (err) {
      console.error(`Method loadWithdrawalEvent has error: ${err.message}`)
    }
  },
  async loadWithdrawalData({ commit, dispatch, rootGetters }, { withdrawNote }) {
    try {
      const toDecimals = rootGetters['token/toDecimals']

      const { currency, amount } = parseNote(withdrawNote)
      const withdrawalEvent = await dispatch('loadWithdrawalEvent', { withdrawNote })
      if (!withdrawalEvent) {
        return null
      }

      const { fee, txHash, blockNumber, to } = withdrawalEvent

      const decimals = rootGetters['metamask/networkConfig'].tokens[currency].decimals
      const withdrawalAmount = toBN(rootGetters['token/fromDecimals'](amount.toString(), decimals)).sub(
        toBN(fee)
      )

      return {
        to,
        txHash,
        withdrawalBlock: blockNumber,
        fee: toDecimals(fee, decimals, 4),
        amount: toDecimals(withdrawalAmount, decimals, 4)
      }
    } catch (e) {
      console.error(`Method loadWithdrawalData has error: ${e}`)
    }
  },
  calculateEthToReceive({ commit, state, rootGetters }, { currency }) {
    const gasLimit = rootGetters['metamask/networkConfig'].tokens[currency].gasLimit
    const gasPrice = toBN(rootGetters['gasPrices/gasPrice'])

    const ethToReceive = gasPrice.mul(toBN(gasLimit)).mul(toBN(2)).toString()
    return ethToReceive
  },
  async setDefaultEthToReceive({ dispatch, commit }, { currency }) {
    const ethToReceive = await dispatch('calculateEthToReceive', { currency })
    commit('SAVE_ETH_TO_RECEIVE', { ethToReceive })
    commit('SAVE_DEFAULT_ETH_TO_RECEIVE', { ethToReceive })
  },
  setNativeCurrency({ commit }, { netId }) {
    const currency = networkConfig[`netId${netId}`].nativeCurrency
    const amounts = Object.keys(networkConfig[`netId${netId}`].tokens[currency].instanceAddress)
    const amount = Math.min(...amounts)

    commit('SET_SELECTED_INSTANCE', { currency, amount })
    commit('SET_SELECTED_STATISTIC', { currency, amount })
  },
  async aggregateMulticall({ rootGetters, getters }, { params }) {
    try {
      const netId = rootGetters['metamask/netId']
      const multicallContract = getters.multicallContract({ netId })

      const result = await multicallContract.methods.aggregate(params).call()

      return result.returnData
    } catch (err) {
      console.log('err', err.message)
    }
  }
}
export default {
  namespaced: true,
  state,
  getters,
  mutations,
  actions
}
