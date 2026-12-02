// @vitest-environment node
/**
 * Transaction status regressions ("Transaction failed" shown for mined txs):
 *  - receipt polling survives RPC errors and asks the wallet's node instead
 *  - receipts map to success / fail; an unknown outcome is null, not "failed"
 *  - the notice for an unknown outcome is a warning, not "Transaction failed"
 */
import { beforeEach, describe, expect, it } from 'vitest'

const { actions: txActions } = await import('@/store/txHashKeeper.js')
const txStatus = (await import('@/store/txStatus.js')).default

describe('transaction receipt watcher', () => {
  let service

  beforeEach(async () => {
    globalThis.defineNuxtPlugin = (plugin) => plugin
    const plugin = (await import('@/plugins/07.provider.js')).default
    plugin({ provide: (_, value) => (service = value) })
  })

  it('keeps polling through RPC errors', async () => {
    let calls = 0
    service.web3 = {
      eth: {
        getTransactionReceipt: async () => {
          calls++
          if (calls <= 2) {
            throw new Error('429 Too Many Requests')
          }
          return calls === 3 ? null : { status: '1', blockNumber: '42' }
        }
      }
    }

    const receipt = await service.waitForTxReceipt({ txHash: '0x01' }, 1, 5000)
    expect(receipt).toEqual({ status: '1', blockNumber: 42 })
  })

  it('asks the wallet node when the RPC errors', async () => {
    service.web3 = { eth: { getTransactionReceipt: async () => Promise.reject(new Error('rpc down')) } }
    service.provider = { request: async () => ({ status: '0x1', blockNumber: '0x10' }) }

    const receipt = await service.waitForTxReceipt({ txHash: '0x01' }, 1, 5000)
    expect(receipt).toEqual({ status: '0x1', blockNumber: 16 })
  })

  it('throws (status unknown) only after the timeout', async () => {
    service.provider = null
    service.web3 = { eth: { getTransactionReceipt: async () => null } }

    await expect(service.waitForTxReceipt({ txHash: '0x01' }, 1, 30)).rejects.toThrow(/not confirmed/)
  })

  const watch = (waitForTxReceipt) =>
    txActions.runTxWatcher.call(
      { $provider: { waitForTxReceipt } },
      { commit: () => {} },
      { txHash: '0x01', netId: 1 }
    )

  it('maps receipts to success / fail and unknown to null', async () => {
    expect(await watch(async () => ({ status: '1', blockNumber: 1 }))).toBe(txStatus.success)
    expect(await watch(async () => ({ status: '0x1', blockNumber: 1 }))).toBe(txStatus.success)
    expect(await watch(async () => ({ status: '0', blockNumber: 1 }))).toBe(txStatus.fail)
    expect(await watch(async () => ({ status: '0x0', blockNumber: 1 }))).toBe(txStatus.fail)
    expect(await watch(() => Promise.reject(new Error('timeout')))).toBeNull()
  })

  it('shows "status unknown", not "Transaction failed", when the receipt never arrives', async () => {
    const notices = []
    const dispatch = async (type, payload) => {
      if (type === 'notice/addNotice') {
        return 'n1'
      }
      if (type === 'runTxWatcher') {
        return null
      }
      if (type === 'notice/updateNotice') {
        notices.push(payload.notice)
      }
    }

    const ok = await txActions.runTxWatcherWithNotifications.call(
      {},
      { dispatch },
      { title: 't', successTitle: 's', txHash: '0x01', netId: 1 }
    )

    expect(ok).toBe(false)
    expect(notices).toEqual([{ title: 'transactionStatusUnknown', type: 'warning' }])
  })
})
