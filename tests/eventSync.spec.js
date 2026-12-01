// @vitest-environment node
/**
 * Event sync + tx-status regressions (compliance / withdraw / deposit notice):
 *  - bundled withdrawal caches are newest-first; lastBlock must be the max block
 *  - concurrent updateEvents calls share one sync
 *  - Graph unavailable -> RPC fallback starts at fromBlock, not `undefined`
 *  - Graph pagination keeps fetched pages on failure and treats GraphQL errors as errors
 *  - receipt polling survives RPC errors; unknown status is not reported as "failed"
 */
import fs from 'node:fs'
import Jszip from 'jszip'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const graphQuery = vi.fn()

vi.mock('@apollo/client/core', () => ({
  ApolloClient: class {
    query(opts) {
      return graphQuery(opts)
    }
  },
  HttpLink: class {},
  InMemoryCache: class {},
  gql: (source) => source
}))

vi.mock('@/services/idb.js', () => ({
  getIndexedDB: () => ({ isBlocked: true, getAll: async () => [], getFromIndex: async () => undefined })
}))

vi.mock('@/store/snark.js', () => ({
  // the app requests `events/<file>.json.zip`
  download: async ({ name }) => {
    const zip = await Jszip.loadAsync(fs.readFileSync(`static/${name}`))
    return zip.file(name.replace('events/', '').replace('.zip', '')).async('string')
  }
}))

const { EventsFactory } = await import('@/services/events.js')
const graph = (await import('@/services/graph.js')).default
const { actions: txActions } = await import('@/store/txHashKeeper.js')
const txStatus = (await import('@/store/txStatus.js')).default

const newService = () =>
  new EventsFactory('http://127.0.0.1:1').getService({ netId: 1, amount: '0.1', currency: 'eth' })

describe('EventService', () => {
  it('uses the newest block of a newest-first withdrawal cache', async () => {
    const service = newService()
    const cached = await service.getEventsFromCache('withdrawal')

    const blocks = cached.events.map((e) => Number(e.blockNumber))
    expect(blocks[0]).toBeGreaterThan(blocks[blocks.length - 1]) // file really is newest-first
    expect(cached.lastBlock).toBe(Math.max(...blocks))
  }, 60000)

  it('shares one in-flight sync between concurrent updateEvents calls', async () => {
    const service = newService()
    service.getEvents = vi.fn(async () => ({ events: [], lastBlock: 100 }))
    service.getEventsFromBlock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { events: [{ leafIndex: 0, blockNumber: 101, commitment: '0x01' }], lastBlock: 101 }
    })

    const [a, b] = await Promise.all([service.updateEvents('deposit'), service.updateEvents('deposit')])

    expect(service.getEventsFromBlock).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    expect(a.lastBlock).toBe(101)

    // a later call starts a new sync
    await service.updateEvents('deposit')
    expect(service.getEventsFromBlock).toHaveBeenCalledTimes(2)
  })

  it('writes only new events when the rest are already in IndexedDB', async () => {
    const saved = [
      { leafIndex: 0, blockNumber: 100, commitment: '0x00' },
      { leafIndex: 1, blockNumber: 101, commitment: '0x01' }
    ]
    const fresh = [{ leafIndex: 2, blockNumber: 105, commitment: '0x02' }]

    const service = newService()
    service.getEventsFromBlock = vi.fn(async () => ({ events: fresh, lastBlock: 105 }))
    service.saveEvents = vi.fn(async () => {})

    const fromDb = await service.updateEvents('deposit', { events: saved, lastBlock: 101, fromDB: true })
    expect(fromDb.events).toHaveLength(3)
    expect(service.saveEvents).toHaveBeenLastCalledWith({ events: fresh, lastBlock: 105, type: 'deposit' })

    // a set from the bundled cache is not in IndexedDB yet: write all of it
    await service.updateEvents('deposit', { events: saved, lastBlock: 101 })
    expect(service.saveEvents.mock.lastCall[0].events).toHaveLength(3)
  })

  it('falls back to RPC from fromBlock when the Graph is unavailable', async () => {
    const service = newService()
    service.getEventsFromGraph = vi.fn(async () => undefined)
    service.getEventsFromRpc = vi.fn(async () => [])

    await service.getEventsFromBlock({ fromBlock: 123, graphMethod: 'getAllDeposits', type: 'deposit' })

    expect(service.getEventsFromRpc).toHaveBeenCalledWith({ fromBlock: 123, type: 'deposit' })
  })
})

describe('Graph pagination', () => {
  beforeEach(() => {
    graphQuery.mockReset()
  })

  const deposit = (i, blockNumber) => ({
    index: String(i),
    timestamp: '1',
    commitment: `0x${i.toString(16)}`,
    blockNumber: String(blockNumber),
    transactionHash: '0x'
  })
  // 1000 deposits, 10 per block, blocks 1000..1099
  const fullPage = Array.from({ length: 1000 }, (_, i) => deposit(i, 1000 + Math.floor(i / 10)))

  it('keeps fetched pages and resumes from the cut block when a page keeps failing', async () => {
    graphQuery.mockImplementation(async ({ variables }) => {
      if (variables.fromBlock === 500) {
        return { data: { deposits: fullPage } }
      }
      return { data: undefined, error: new Error('rate limited') }
    })

    const result = await graph.getAllDeposits({ currency: 'eth', amount: '0.1', fromBlock: 500, netId: 1 })

    // the boundary block (1099) is dropped and must be re-fetched from there
    expect(result.events).toHaveLength(990)
    expect(result.events[989].blockNumber).toBe(1098)
    expect(result.lastSyncBlock).toBe(1099)
  }, 20000)

  it('does not mistake a GraphQL error for "no more events"', async () => {
    graphQuery.mockImplementation(async ({ query }) => {
      if (query.includes('_meta')) {
        return { data: { _meta: { block: { number: 99999 } } } }
      }
      return { data: undefined, error: new Error('indexer unavailable') }
    })

    const result = await graph.getAllDeposits({ currency: 'eth', amount: '0.1', fromBlock: 500, netId: 1 })

    expect(result.events).toEqual([])
    // previously this reported the Graph head (99999) as synced, hiding the gap
    expect(result.lastSyncBlock).toBe(500)
  }, 20000)

  it('reports the Graph head after a complete sync', async () => {
    graphQuery.mockImplementation(async ({ query, variables }) => {
      if (query.includes('_meta')) {
        return { data: { _meta: { block: { number: 5000 } } } }
      }
      if (variables.fromBlock === 500) {
        return { data: { deposits: fullPage } }
      }
      return { data: { deposits: [deposit(1000, 1099), deposit(1001, 1200)] } }
    })

    const result = await graph.getAllDeposits({ currency: 'eth', amount: '0.1', fromBlock: 500, netId: 1 })

    expect(result.events).toHaveLength(992)
    expect(result.lastSyncBlock).toBe(5000)
  })
})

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
