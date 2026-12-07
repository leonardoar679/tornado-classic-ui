import { graph } from '@/services/index.js'
import { download } from '@/store/snark.js'
import networkConfig from '@/networkConfig.js'
import InstanceABI from '@/abis/Instance.abi.json'
import { CONTRACT_INSTANCES, eventsType } from '@/constants/index.js'
import { sleep, formatEvents, capitalizeFirstLetter, findDepositGaps } from '@/utils/index.js'
import { getIndexedDB } from '@/services/idb.js'
import { createWeb3 } from '@/utils/web3.js'

// eth_getLogs span the app uses with public RPCs, and the largest hole it repairs (bigger
// ones mean the source is down, not a few skipped blocks)
const GAP_BLOCK_RANGE = 4950
const MAX_GAP_BLOCKS = 1000000

class EventService {
  constructor({ netId, amount, currency, factoryMethods }) {
    this.idb = getIndexedDB(netId)

    const { nativeCurrency } = networkConfig[`netId${netId}`]

    this.netId = netId
    this.amount = amount
    this.currency = currency

    this.factoryMethods = factoryMethods
    this.contract = this.getContract({ netId, amount, currency })

    this.isNative = nativeCurrency === this.currency
    this.hasCache = this.isNative && (Number(this.netId) === 1 || Number(this.netId) === 56)

    // One sync per event type at a time: compliance, withdraw, tx history and
    // statistics all call updateEvents and would otherwise each page the Graph.
    this.pendingUpdates = new Map()
  }

  getInstanceName(type) {
    // IDB stores are always lowercase (`deposits_eth_0.1`). Callers must not
    // pass display labels like `Deposit` or IndexedDB throws "store was not found".
    const normalized = String(type || '')
      .toLowerCase()
      .replace(/s$/, '')
    return `${normalized}s_${this.currency}_${this.amount}`
  }

  async getEvents(type) {
    let cachedEvents = await this.getEventsFromDB(type)

    if (!cachedEvents && this.hasCache) {
      cachedEvents = await this.getEventsFromCache(type)
    }
    return cachedEvents
  }
  updateEvents(type, cachedEvents) {
    const key = this.getInstanceName(type)
    if (this.pendingUpdates.has(key)) {
      return this.pendingUpdates.get(key)
    }
    const update = this.syncEvents(type, cachedEvents).finally(() => {
      this.pendingUpdates.delete(key)
    })
    this.pendingUpdates.set(key, update)
    return update
  }
  async syncEvents(type, cachedEvents) {
    const { deployedBlock } = networkConfig[`netId${this.netId}`]

    const savedEvents = cachedEvents || (await this.getEvents(type))

    let fromBlock = deployedBlock
    if (savedEvents) {
      fromBlock = Number(savedEvents.lastBlock) + 1
    }

    const newEvents = await this.getEventsFromBlock({
      type,
      fromBlock,
      graphMethod: `getAll${capitalizeFirstLetter(type)}s`
    })

    let allEvents = [].concat(savedEvents?.events || [], newEvents?.events || []).sort((a, b) => {
      if (a.leafIndex && b.leafIndex) {
        return Number(a.leafIndex) - Number(b.leafIndex)
      }
      return Number(a.blockNumber) - Number(b.blockNumber)
    })

    let repaired = []
    if (this.getInstanceName(type).startsWith('deposits_')) {
      ;({ events: allEvents, added: repaired } = await this.fillDepositGaps(allEvents))
    }

    if (!allEvents.length) {
      return { events: [], lastBlock: savedEvents?.lastBlock || fromBlock - 1 }
    }

    const lastBlock = allEvents[allEvents.length - 1].blockNumber

    // Events already in IndexedDB don't need rewriting: re-putting ~75k events on
    // every sync cost tens of seconds per lookup. A set from the bundled cache
    // (or nothing) is written in full once.
    const eventsToSave = savedEvents?.fromDB ? [...(newEvents?.events || []), ...repaired] : allEvents

    // Await so the next lookup reads the fresh set from IndexedDB instead of
    // re-downloading the bundled cache and re-paging the Graph.
    await this.saveEvents({ events: eventsToSave, lastBlock, type })

    return {
      events: allEvents,
      lastBlock
    }
  }
  /**
   * Re-reads from the RPC the blocks where deposits are missing (leaf indexes skip). The
   * Graph can miss events: its BSC subgraph lacks deposits from blocks ~53.09M-53.16M, and
   * without them no proof from those pools matches a root the contract knows.
   * @returns {Promise<{ events: object[], added: object[] }>}
   */
  async fillDepositGaps(events) {
    const { deployedBlock } = networkConfig[`netId${this.netId}`]
    const gaps = findDepositGaps(events, { deployedBlock }).filter(
      ({ fromBlock, toBlock }) => toBlock - fromBlock <= MAX_GAP_BLOCKS
    )
    if (!gaps.length) {
      return { events, added: [] }
    }
    const byIndex = new Map(events.map((event) => [Number(event.leafIndex), event]))
    const added = []
    for (const { fromBlock, toBlock } of gaps) {
      for (let from = fromBlock; from <= toBlock; from += GAP_BLOCK_RANGE) {
        const part = await this.getEventsPartFromRpc({
          fromBlock: from,
          toBlock: Math.min(from + GAP_BLOCK_RANGE - 1, toBlock),
          type: eventsType.DEPOSIT
        })
        for (const event of part?.events || []) {
          if (!byIndex.has(Number(event.leafIndex))) {
            byIndex.set(Number(event.leafIndex), event)
            added.push(event)
          }
        }
      }
    }
    if (added.length) {
      console.warn(
        `Recovered ${added.length} deposit events the indexer missed (${this.currency} ${this.amount})`
      )
    }
    return {
      events: [...byIndex.values()].sort((a, b) => Number(a.leafIndex) - Number(b.leafIndex)),
      added
    }
  }
  async findEvent({ eventName, eventToFind, type }) {
    const instanceName = this.getInstanceName(type)

    let event = await this.idb.getFromIndex({
      storeName: instanceName,
      indexName: eventName,
      key: eventToFind
    })

    if (event) {
      return event
    }

    const savedEvents = await this.getEvents(type)
    if (savedEvents) {
      event = savedEvents.events.find((event) => event[eventName] === eventToFind)
      if (event) {
        return event
      }
    }

    // Reuse what was just loaded — getEvents may have downloaded and parsed the
    // bundled multi-MB cache, which updateEvents would otherwise do again.
    const freshEvents = await this.updateEvents(type, savedEvents)
    event = freshEvents && freshEvents?.events.find((event) => event[eventName] === eventToFind)

    return event
  }

  getContract({ netId, amount, currency }) {
    const config = networkConfig[`netId${netId}`]
    const address = config.tokens[currency].instanceAddress[amount]
    return this.factoryMethods.getContract(address)
  }

  async getEventsFromCache(type) {
    try {
      const instanceName = this.getInstanceName(type)
      if (!CONTRACT_INSTANCES.includes(String(this.amount))) {
        console.error(`Amount doesn't includes in contract instances`)
        return
      }

      const module = await download({
        contentType: 'string',
        name: `events/${instanceName}.json.zip`
      })

      if (module) {
        const events = JSON.parse(module)

        // Withdrawal caches are written newest-first (scripts/updateEvents.js),
        // so the last element is the *oldest* event. Using it as lastBlock made
        // every lookup re-fetch all withdrawals since 2019 from the Graph.
        const lastBlock = events.reduce((max, e) => Math.max(max, Number(e.blockNumber) || 0), 0)

        return {
          events,
          lastBlock
        }
      }

      return {
        events: [],
        lastBlock: ''
      }
    } catch (err) {
      return undefined
    }
  }

  async getEventsFromDB(type) {
    try {
      const instanceName = this.getInstanceName(type)

      const savedEvents = await this.idb.getAll({ storeName: instanceName })

      if (!savedEvents || !savedEvents.length) {
        return undefined
      }

      const event = await this.idb.getFromIndex({
        storeName: 'lastEvents',
        indexName: 'name',
        key: instanceName
      })

      return {
        events: savedEvents,
        lastBlock: event.blockNumber,
        fromDB: true
      }
    } catch (err) {
      return undefined
    }
  }

  async getStatisticsRpc({ eventsCount }) {
    const { deployedBlock } = networkConfig[`netId${this.netId}`]
    const savedEvents = await this.getEvents(eventsType.DEPOSIT)

    if (savedEvents?.events.length) {
      try {
        const { events } = await this.updateEvents(eventsType.DEPOSIT, savedEvents)
        return events
      } catch (err) {
        // Public RPCs often rate-limit eth_getLogs; keep the cached set so the
        // Statistics "Latest deposits" panel still renders.
        console.warn('getStatisticsRpc updateEvents failed, using cache:', err.message)
        return savedEvents.events
      }
    }

    const blockRange = 4950
    const fromBlock = deployedBlock
    const { blockDifference, currentBlockNumber } = await this.getBlocksDiff({ fromBlock })

    let numberParts = blockDifference === 0 ? 1 : Math.ceil(blockDifference / blockRange)
    const part = Math.ceil(blockDifference / numberParts)

    let events = []
    let toBlock = currentBlockNumber

    if (fromBlock < currentBlockNumber) {
      for (let i = 0; i < numberParts; i++) {
        try {
          await sleep(200)
          const partOfEvents = await this.getEventsPartFromRpc({
            fromBlock: toBlock - part,
            toBlock,
            type: eventsType.DEPOSIT
          })

          if (partOfEvents) {
            events = events.concat(partOfEvents.events)
            if (eventsCount <= events.length) {
              break
            }
          }
          toBlock -= part
        } catch {
          numberParts = numberParts + 1
        }
      }
      if (eventsCount !== events.length) {
        const savedEvents = await this.getEvents(eventsType.DEPOSIT)
        events = events.concat(savedEvents?.events || [])
      }
    }

    return events
  }

  async getEventsFromGraph({ fromBlock, methodName }) {
    try {
      const { events, lastSyncBlock } = await graph[methodName]({
        fromBlock,
        netId: this.netId,
        amount: this.amount,
        currency: this.currency
      })
      return {
        events,
        lastBlock: lastSyncBlock
      }
    } catch (err) {
      return undefined
    }
  }

  async getBlocksDiff({ fromBlock }) {
    const currentBlockNumber = await this.factoryMethods.getBlockNumber()

    return {
      currentBlockNumber,
      blockDifference: Math.ceil(Number(currentBlockNumber) - Number(fromBlock))
    }
  }

  async getEventsPartFromRpc({ fromBlock, toBlock, type }) {
    try {
      const { currentBlockNumber } = await this.getBlocksDiff({ fromBlock })

      if (fromBlock > currentBlockNumber) {
        return {
          events: [],
          lastBlock: fromBlock
        }
      }

      const events = await this.contract.getPastEvents(capitalizeFirstLetter(type), {
        fromBlock,
        toBlock
      })

      if (!events?.length) {
        return {
          events: [],
          lastBlock: fromBlock
        }
      }
      return {
        events: formatEvents(events, type),
        lastBlock: events[events.length - 1].blockNumber
      }
    } catch (err) {
      return undefined
    }
  }

  async getBatchEventsFromRpc({ fromBlock, type }) {
    try {
      const blockRange = 4950
      const { blockDifference, currentBlockNumber } = await this.getBlocksDiff({ fromBlock })

      let numberParts = blockDifference === 0 ? 1 : Math.ceil(blockDifference / blockRange)
      const part = Math.ceil(blockDifference / numberParts)

      let events = []
      let toBlock = Number(fromBlock) + part

      if (fromBlock < currentBlockNumber) {
        if (Number(toBlock) >= Number(currentBlockNumber)) {
          toBlock = 'latest'
          numberParts = 1
        }

        for (let i = 0; i < numberParts; i++) {
          try {
            await sleep(200)
            const partOfEvents = await this.getEventsPartFromRpc({ fromBlock, toBlock, type })
            if (partOfEvents) {
              events = events.concat(partOfEvents.events)
            }
            fromBlock = toBlock
            toBlock += part
          } catch {
            numberParts = numberParts + 1
          }
        }
        if (events.length) {
          return {
            events,
            lastBlock: toBlock === 'latest' ? currentBlockNumber : toBlock
          }
        }
      }
      return undefined
    } catch (err) {
      return undefined
    }
  }

  async getEventsFromRpc({ fromBlock, type }) {
    try {
      let events

      if (Number(this.netId) === 56) {
        const rpcEvents = await this.getBatchEventsFromRpc({ fromBlock, type })
        events = rpcEvents?.events || []
      } else {
        const rpcEvents = await this.getEventsPartFromRpc({ fromBlock, toBlock: 'latest', type })
        events = rpcEvents?.events || []
      }
      return events
    } catch (err) {
      return []
    }
  }

  async getEventsFromBlock({ fromBlock, graphMethod, type }) {
    try {
      // ToDo think about undefined
      const graphEvents = await this.getEventsFromGraph({ fromBlock, methodName: graphMethod })
      // Graph returns '' / undefined when unavailable; never let that become the
      // RPC fromBlock (an undefined fromBlock only scans the latest block).
      const lastSyncBlock = Math.max(Number(fromBlock), Number(graphEvents?.lastBlock) || 0)
      const rpcEvents = await this.getEventsFromRpc({ fromBlock: lastSyncBlock, type })

      const allEvents = [].concat(graphEvents?.events || [], rpcEvents || [])
      if (allEvents.length) {
        return {
          events: allEvents,
          lastBlock: allEvents[allEvents.length - 1].blockNumber
        }
      }
      return undefined
    } catch (err) {
      return undefined
    }
  }

  async saveEvents({ events, lastBlock, type }) {
    try {
      if (!events || !events.length || this.idb.isBlocked) {
        return
      }

      const instanceName = this.getInstanceName(type)

      await this.idb.createMultipleTransactions({
        data: events,
        storeName: instanceName
      })

      await this.idb.putItem({
        data: {
          blockNumber: lastBlock,
          name: instanceName
        },
        storeName: 'lastEvents'
      })
    } catch (err) {
      // Missing/wrong store names are programming errors; keep them visible but
      // do not treat expected empty writes as fatal overlays.
      console.warn('saveEvents has error:', err.message)
    }
  }
}

class EventsFactory {
  instances = new Map()

  constructor(rpcUrl) {
    this.provider = createWeb3(rpcUrl).eth
  }

  getBlockNumber = () => {
    return this.provider.getBlockNumber()
  }

  getContract = (address) => {
    return new this.provider.Contract(InstanceABI, address)
  }

  getService = (payload) => {
    const instanceName = `${payload.currency}_${payload.amount}`
    if (this.instances.has(instanceName)) {
      return this.instances.get(instanceName)
    }

    const instance = new EventService({
      ...payload,
      factoryMethods: {
        getContract: this.getContract,
        getBlockNumber: this.getBlockNumber
      }
    })
    this.instances.set(instanceName, instance)
    return instance
  }
}

export { EventsFactory }
