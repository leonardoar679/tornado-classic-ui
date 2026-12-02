/**
 * Nova accounts registered to Ethereum addresses (PublicKey(owner, key) events), so a transfer
 * can go to "0x..." instead of a 130-char Nova address. Registrations are few (the pool on
 * Gnosis and L1Unwrapper on Ethereum), so all of them are fetched and cached: looking someone
 * up never reveals which address was looked up.
 */
import { decodeParameters } from 'web3-eth-abi'

import { NOVA_L1_UNWRAPPER, NOVA_POOL_DEPLOY_BLOCK } from './constants.js'
import { fetchLogs, fetchPoolLogs, getBlockNumber, getEthereumRpcUrls, NOVA_TOPICS } from './events.js'
import { Keypair } from './keypair.js'
import * as storage from './storage.js'

// L1Unwrapper's first registration (Blockscout lists none before block 25,804,774)
const L1_REGISTRATIONS_FROM = 25800000
// Ethereum RPCs serve at most 10k blocks per eth_getLogs (some only 100: those are skipped)
const L1_RANGE = 9999
const L1_MIN_RANGE = 2000
// progress is saved after each segment, so an interrupted first scan resumes
const L1_SEGMENT = 100000

const parse = (log, chain) => ({
  chain,
  owner: '0x' + log.topics[1].slice(26).toLowerCase(),
  key: decodeParameters(['bytes'], log.data)[0],
  blockNumber: Number(log.blockNumber)
})

const BLOCKSCOUT_API = 'https://eth.blockscout.com/api'
// how far behind the head Blockscout's answer is trusted; the RPC scan covers the rest
const BLOCKSCOUT_LAG = 200

/**
 * All L1Unwrapper registrations in one request (an RPC scan needs ~75 calls of 10k blocks
 * on the first run). Every registration is fetched, so nothing reveals who is looked up.
 * @returns {Promise<{events: object[], lastBlock: number}|null>} null when Blockscout fails
 */
async function fetchL1RegistrationsFromBlockscout(head) {
  try {
    const params = new URLSearchParams({
      module: 'logs',
      action: 'getLogs',
      fromBlock: String(L1_REGISTRATIONS_FROM),
      toBlock: String(head),
      address: NOVA_L1_UNWRAPPER,
      topic0: NOVA_TOPICS.PublicKey
    })
    const response = await fetch(`${BLOCKSCOUT_API}?${params}`, { signal: AbortSignal.timeout(30000) })
    const json = await response.json()
    const logs = Array.isArray(json.result) ? json.result : null
    if (!response.ok || !logs || (json.status !== '1' && !/no logs/i.test(json.message || ''))) {
      return null
    }
    if (logs.length >= 1000) {
      return null // paginated: let the RPC scan read everything
    }
    const lastBlock = head - BLOCKSCOUT_LAG
    return {
      events: logs.map((log) => parse(log, 'ethereum')).filter((e) => e.blockNumber <= lastBlock),
      lastBlock
    }
  } catch {
    return null
  }
}

let l1LogsUrls = null

/**
 * Ethereum RPCs with the first one that serves a full 10k-block eth_getLogs range in front
 * (keyed Infura when configured; without keys e.g. rpc.mevblocker.io), found once per session.
 * Free tiers of others allow 10-100 blocks, which would take thousands of calls.
 */
async function getL1LogsUrls() {
  if (l1LogsUrls) {
    return l1LogsUrls
  }
  const urls = getEthereumRpcUrls()
  for (const url of urls) {
    try {
      await fetchLogs({
        address: NOVA_L1_UNWRAPPER,
        topics: [NOVA_TOPICS.PublicKey],
        fromBlock: L1_REGISTRATIONS_FROM,
        toBlock: L1_REGISTRATIONS_FROM + L1_RANGE - 1,
        urls: [url],
        maxRange: L1_RANGE,
        minRange: L1_RANGE
      })
      l1LogsUrls = [url, ...urls.filter((u) => u !== url)]
      return l1LogsUrls
    } catch {
      // try the next one
    }
  }
  throw new Error('No Ethereum RPC serves the event ranges needed to read Nova registrations right now')
}

async function syncChain({ chain, fetchFrom }) {
  const key = `registrations_${chain}`
  const cached = (await storage.get('meta', key)) || { lastBlock: null, events: [] }
  const save = (events, lastBlock) => {
    cached.events = [...cached.events, ...events]
    cached.lastBlock = lastBlock
    return storage.put('meta', { key, lastBlock, events: cached.events })
  }
  await fetchFrom(cached.lastBlock, save)
  return cached.events
}

/** All registrations on both chains. */
export async function getRegistrations() {
  const gnosis = syncChain({
    chain: 'gnosis',
    async fetchFrom(lastBlock, save) {
      const head = await getBlockNumber()
      const fromBlock = lastBlock === null ? NOVA_POOL_DEPLOY_BLOCK : lastBlock + 1
      const logs =
        fromBlock > head
          ? []
          : await fetchPoolLogs({ topic: NOVA_TOPICS.PublicKey, fromBlock, toBlock: head })
      await save(
        logs.map((log) => parse(log, 'gnosis')),
        head
      )
    }
  })
  const ethereum = syncChain({
    chain: 'ethereum',
    async fetchFrom(lastBlock, save) {
      if (lastBlock === null) {
        const snapshot = await fetchL1RegistrationsFromBlockscout(await getBlockNumber(getEthereumRpcUrls()))
        if (snapshot) {
          await save(snapshot.events, snapshot.lastBlock)
          lastBlock = snapshot.lastBlock
        }
      }
      const urls = await getL1LogsUrls()
      const head = await getBlockNumber(urls)
      for (let from = lastBlock === null ? L1_REGISTRATIONS_FROM : lastBlock + 1; from <= head;) {
        const to = Math.min(from + L1_SEGMENT - 1, head)
        const logs = await fetchLogs({
          address: NOVA_L1_UNWRAPPER,
          topics: [NOVA_TOPICS.PublicKey],
          fromBlock: from,
          toBlock: to,
          urls,
          maxRange: L1_RANGE,
          minRange: L1_MIN_RANGE,
          label: 'Nova registrations on Ethereum'
        })
        await save(
          logs.map((log) => parse(log, 'ethereum')),
          to
        )
        from = to + 1
      }
    }
  })
  return [...(await gnosis), ...(await ethereum)]
}

/**
 * The Nova account registered to `owner`, or null. If the address registered different Nova
 * keys there is no safe way to pick one (block numbers of two chains are not comparable), so
 * it throws and the sender must ask for the Nova address.
 */
export async function findRegisteredKeypair(owner) {
  const target = owner.toLowerCase()
  const keys = new Set()
  for (const { key } of (await getRegistrations()).filter((r) => r.owner === target)) {
    try {
      keys.add(Keypair.fromAddress(key).address())
    } catch {
      // malformed registration: ignore
    }
  }
  if (keys.size > 1) {
    throw new Error(
      'This address registered more than one Nova account. Ask the recipient for their Nova address.'
    )
  }
  return keys.size ? Keypair.fromAddress([...keys][0]) : null
}
