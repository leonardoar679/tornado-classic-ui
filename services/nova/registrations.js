/**
 * Nova accounts registered to Ethereum addresses (PublicKey(owner, key) events), so a transfer
 * can go to "0x..." instead of a 130-char Nova address. Registrations are few (the pool on
 * Gnosis and L1Unwrapper on Ethereum), so all of them are fetched and cached: looking someone
 * up never reveals which address was looked up.
 */
import { decodeParameters } from 'web3-eth-abi'

import { NOVA_L1_UNWRAPPER, NOVA_POOL_DEPLOY_BLOCK } from './constants.js'
import { fetchPoolLogs, getBlockNumber, NOVA_TOPICS } from './events.js'
import { Keypair } from './keypair.js'
import * as storage from './storage.js'

// L1Unwrapper's first registration (Blockscout lists none before block 25,804,774)
const L1_REGISTRATIONS_FROM = 25800000
const L1_CHUNK = 9999

const parse = (log, chain) => ({
  chain,
  owner: '0x' + log.topics[1].slice(26).toLowerCase(),
  key: decodeParameters(['bytes'], log.data)[0],
  blockNumber: Number(log.blockNumber)
})

async function syncChain({ chain, fetchFrom }) {
  const cached = (await storage.get('meta', `registrations_${chain}`)) || { lastBlock: null, events: [] }
  const { events, lastBlock } = await fetchFrom(cached.lastBlock)
  const merged = [...cached.events, ...events]
  await storage.put('meta', { key: `registrations_${chain}`, lastBlock, events: merged })
  return merged
}

/** All registrations on both chains. */
export async function getRegistrations(ethWeb3) {
  const gnosis = syncChain({
    chain: 'gnosis',
    async fetchFrom(lastBlock) {
      const head = await getBlockNumber()
      const fromBlock = lastBlock === null ? NOVA_POOL_DEPLOY_BLOCK : lastBlock + 1
      const logs =
        fromBlock > head
          ? []
          : await fetchPoolLogs({ topic: NOVA_TOPICS.PublicKey, fromBlock, toBlock: head })
      return { events: logs.map((log) => parse(log, 'gnosis')), lastBlock: head }
    }
  })
  const ethereum = syncChain({
    chain: 'ethereum',
    async fetchFrom(lastBlock) {
      const head = Number(await ethWeb3.eth.getBlockNumber())
      const events = []
      for (
        let from = lastBlock === null ? L1_REGISTRATIONS_FROM : lastBlock + 1;
        from <= head;
        from += L1_CHUNK + 1
      ) {
        const logs = await ethWeb3.eth.getPastLogs({
          address: NOVA_L1_UNWRAPPER,
          topics: [NOVA_TOPICS.PublicKey],
          fromBlock: from,
          toBlock: Math.min(from + L1_CHUNK, head)
        })
        events.push(...logs.map((log) => parse(log, 'ethereum')))
      }
      return { events, lastBlock: head }
    }
  })
  return [...(await gnosis), ...(await ethereum)]
}

/**
 * The Nova account registered to `owner`, or null. If the address registered different Nova
 * keys there is no safe way to pick one (block numbers of two chains are not comparable), so
 * it throws and the sender must ask for the Nova address.
 */
export async function findRegisteredKeypair(owner, ethWeb3) {
  const target = owner.toLowerCase()
  const keys = new Set()
  for (const { key } of (await getRegistrations(ethWeb3)).filter((r) => r.owner === target)) {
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
