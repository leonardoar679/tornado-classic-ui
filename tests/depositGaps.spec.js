// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { findDepositGaps } from '@/utils/index.js'

vi.mock('@/services/idb.js', () => {
  const db = { isBlocked: true, getAll: async () => [], getFromIndex: async () => undefined }
  return { getIndexedDB: () => db }
})

const deposit = (leafIndex, blockNumber) => ({
  leafIndex,
  blockNumber,
  commitment: '0x' + leafIndex.toString(16).padStart(64, '0'),
  timestamp: '1700000000',
  transactionHash: '0x' + blockNumber.toString(16).padStart(64, '0')
})

describe('findDepositGaps', () => {
  it('finds nothing in a complete set', () => {
    expect(findDepositGaps([0, 1, 2].map((i) => deposit(i, 100 + i)))).toEqual([])
    expect(findDepositGaps([])).toEqual([])
  })

  it('gives the missing leaves and the blocks between their neighbours', () => {
    const events = [deposit(0, 100), deposit(1, 110), deposit(4, 140), deposit(5, 150), deposit(7, 170)]
    expect(findDepositGaps(events)).toEqual([
      { fromIndex: 2, toIndex: 3, fromBlock: 110, toBlock: 140 },
      { fromIndex: 6, toIndex: 6, fromBlock: 150, toBlock: 170 }
    ])
  })

  it('reads a gap at the start from the deployment block', () => {
    expect(findDepositGaps([deposit(2, 300)], { deployedBlock: 50 })).toEqual([
      { fromIndex: 0, toIndex: 1, fromBlock: 50, toBlock: 300 }
    ])
  })

  it('accepts indexes and blocks as strings and ignores duplicates', () => {
    const events = [
      deposit(0, 100),
      deposit(0, 100),
      { ...deposit(1, 110), leafIndex: '1', blockNumber: '110' }
    ]
    expect(findDepositGaps(events)).toEqual([])
  })
})

describe('event sync repairs deposits the indexer missed', () => {
  // BSC 0.1 BNB: the subgraph skips leaves 75950-75958 (blocks ~53.10M-53.15M)
  it('re-reads the missing blocks from the RPC, so the tree is complete', async () => {
    const { EventsFactory } = await import('@/services/events.js')
    const factory = new EventsFactory('http://127.0.0.1:1')
    const onChain = Array.from({ length: 12 }, (_, i) => deposit(i, 1000 + i * 10))
    const graphEvents = onChain.filter((e) => e.leafIndex < 4 || e.leafIndex > 8)
    const queried = []
    const contract = {
      getPastEvents: async (name, { fromBlock, toBlock }) => {
        queried.push([fromBlock, toBlock])
        return onChain
          .filter((e) => e.blockNumber >= fromBlock && e.blockNumber <= toBlock)
          .map((e) => ({
            blockNumber: e.blockNumber,
            transactionHash: e.transactionHash,
            returnValues: { commitment: e.commitment, leafIndex: String(e.leafIndex), timestamp: e.timestamp }
          }))
      }
    }
    factory.getContract = () => contract
    factory.getBlockNumber = async () => 5000
    const service = factory.getService({ netId: 56, currency: 'bnb', amount: '0.1' })
    service.getEventsFromGraph = async () => ({ events: graphEvents, lastBlock: 5000 })
    service.getEventsFromRpc = async () => []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { events } = await service.syncEvents('deposit', { events: [], lastBlock: 900 })
    warn.mockRestore()

    expect(events.map((e) => Number(e.leafIndex))).toEqual(onChain.map((e) => e.leafIndex))
    // only the blocks between leaf 3 and leaf 9 were read
    expect(queried).toEqual([[1030, 1090]])
  })

  it('leaves withdrawals alone (they have no index to check)', async () => {
    const { EventsFactory } = await import('@/services/events.js')
    const factory = new EventsFactory('http://127.0.0.1:1')
    factory.getContract = () => ({ getPastEvents: vi.fn() })
    const service = factory.getService({ netId: 56, currency: 'bnb', amount: '1' })
    const withdrawals = [{ nullifierHash: '0x01', blockNumber: 10 }]
    service.getEventsFromGraph = async () => ({ events: withdrawals, lastBlock: 20 })
    service.getEventsFromRpc = async () => []
    const { events } = await service.syncEvents('withdrawal', { events: [], lastBlock: 5 })
    expect(events).toEqual(withdrawals)
  })
})
