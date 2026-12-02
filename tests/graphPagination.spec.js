// @vitest-environment node
/**
 * Graph pagination regressions:
 *  - pages fetched before a persistently failing page are kept, and the sync
 *    resumes from the cut block instead of starting over
 *  - a GraphQL error is an error, not "no more events" with the head reported as synced
 */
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

const graph = (await import('@/services/graph.js')).default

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
