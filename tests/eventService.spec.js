// @vitest-environment node
/**
 * EventService sync regressions (compliance / withdraw could not find recent notes):
 *  - bundled withdrawal caches are newest-first; lastBlock must be the max block
 *  - concurrent updateEvents calls share one sync
 *  - only new events are written when the rest came from IndexedDB
 *  - Graph unavailable -> RPC fallback starts at fromBlock, not `undefined`
 */
import fs from 'node:fs'
import Jszip from 'jszip'
import { describe, expect, it, vi } from 'vitest'

// no network: none of these tests may reach the Graph
vi.mock('@apollo/client/core', () => ({
  ApolloClient: class {
    query() {
      throw new Error('unexpected Graph query')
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
