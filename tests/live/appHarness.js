/**
 * Runs the real store/application.js actions (deposit, tree building, proof, withdraw) with a
 * minimal store around them: the RPC is the given URL (the override layer), and transactions
 * the app hands to the wallet are captured instead of sent.
 */
import application from '@/store/application.js'
import { getters as tokenGetters } from '@/store/token.js'
import networkConfig from '@/networkConfig.js'

const t = (key) => key

export function createAppHarness({ netId, rpcUrl, account }) {
  const config = networkConfig[`netId${netId}`]
  const appState = application.state()
  const sent = []

  const rootState = {
    settings: { [`netId${netId}`]: { rpc: { name: 'live check', url: rpcUrl } } },
    metamask: { ethAccount: account, netId },
    relayer: { selectedRelayer: { address: null, tornadoServiceFee: 0.3 } },
    price: { prices: {} },
    application: appState
  }

  const rootGetters = {
    'metamask/netId': netId,
    'metamask/nativeCurrency': config.nativeCurrency,
    'metamask/networkConfig': config,
    'encryptedNote/isEnabledSaveFile': false,
    'encryptedNote/accounts': {},
    'gasPrices/gasPrice': '1000000000',
    'gasPrices/l1Fee': '0'
  }
  rootGetters['token/fromDecimals'] = tokenGetters.fromDecimals.call(
    { app: { i18n: { t } } },
    {},
    {},
    rootState,
    rootGetters
  )

  // Vuex caches getters; eventsInterface in particular holds the per-instance event services
  const cache = {}
  const getters = new Proxy(
    {},
    {
      get(_, name) {
        if (name === 'eventsInterface') {
          cache.eventsInterface ||= application.getters.eventsInterface(
            appState,
            getters,
            rootState,
            rootGetters
          )
          return cache.eventsInterface
        }
        return application.getters[name](appState, getters, rootState, rootGetters)
      }
    }
  )

  const self = { app: { i18n: { t } } }
  const commit = (type, payload) => {
    if (!type.includes('/')) {
      application.mutations[type](appState, payload)
    }
  }
  const dispatch = async (type, payload) => {
    if (type === 'metamask/sendTransaction') {
      sent.push(payload)
      return '0x' + 'ab'.repeat(32)
    }
    if (type.includes('/')) {
      return undefined // other modules (notices, failover, tx history) are not part of the check
    }
    return application.actions[type].call(self, context, payload)
  }
  const context = { state: appState, getters, commit, dispatch, rootState, rootGetters }

  return { state: appState, rootState, rootGetters, getters, dispatch, commit, sent }
}
