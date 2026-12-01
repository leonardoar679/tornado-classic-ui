import networkConfig from '@/networkConfig.js'
import { createWeb3 } from '@/utils/web3.js'

/**
 * Local replacement for the archived `nuxt-web3-provider` fork.
 * Keeps the same public API the store modules were written against:
 *   $provider.web3, $provider.provider, $provider.config,
 *   getWeb3, initProvider, initWeb3, sendRequest, getBalance,
 *   on, _onNetworkChanged, waitForTxReceipt
 */
class Web3ProviderService {
  constructor() {
    this.provider = null
    this.web3 = createWeb3(networkConfig.netId1.rpcUrls.Infura.url)
    this.config = { id: 1 }
  }

  getWeb3(url) {
    return createWeb3(url)
  }

  async initProvider(provider) {
    this.provider = provider

    const accounts = await this.sendRequest({ method: 'eth_requestAccounts', params: [] })
    const chainId = await this.sendRequest({ method: 'eth_chainId', params: [] })

    this.config = { id: Number(chainId) }

    return accounts[0]
  }

  initWeb3(url) {
    this.web3 = createWeb3(url)
  }

  async sendRequest({ method, params = [] }) {
    if (!this.provider) {
      throw new Error('Provider is not initialized')
    }
    return this.provider.request({ method, params })
  }

  async getBalance({ address }) {
    const balance = await this.web3.eth.getBalance(address)
    return balance.toString()
  }

  on({ method, callback }) {
    if (this.provider && typeof this.provider.on === 'function') {
      this.provider.on(method, callback)
    }
  }

  async _onNetworkChanged({ id }) {
    this.config = { id: Number(id) }
  }

  // Receipt from the connected wallet's own node (raw JSON-RPC: hex status/blockNumber).
  async getReceiptFromWallet(txHash) {
    if (!this.provider) {
      return null
    }
    try {
      return await this.sendRequest({ method: 'eth_getTransactionReceipt', params: [txHash] })
    } catch {
      return null
    }
  }

  /**
   * Polls until the transaction is mined. RPC errors (rate limits, network blips)
   * must not end the wait: a single 429 used to surface as "Transaction failed"
   * for transactions that succeeded. On errors the wallet's node is asked instead.
   * Throws only when no receipt is seen before `timeout` — i.e. status unknown.
   */
  async waitForTxReceipt({ txHash }, interval = 3000, timeout = 30 * 60 * 1000) {
    const deadline = Date.now() + timeout
    let lastError = null

    while (Date.now() < deadline) {
      let receipt
      try {
        receipt = await this.web3.eth.getTransactionReceipt(txHash)
      } catch (err) {
        lastError = err
        console.warn('waitForTxReceipt: RPC error, retrying', err?.message)
        receipt = await this.getReceiptFromWallet(txHash)
      }

      if (receipt) {
        return {
          status: receipt.status,
          blockNumber: Number(receipt.blockNumber)
        }
      }

      await new Promise((resolve) => setTimeout(resolve, interval))
    }

    throw new Error(
      `Transaction ${txHash} was not confirmed within ${Math.round(timeout / 60000)} min` +
        (lastError ? ` (last RPC error: ${lastError.message})` : '')
    )
  }
}

export default defineNuxtPlugin((nuxtApp) => {
  const service = new Web3ProviderService()

  nuxtApp.provide('provider', service)
})
