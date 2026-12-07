/**
 * Refreshes the bundled deposit/withdrawal caches (static/events/*.json) from
 * The Graph instead of eth_getLogs. update:events needs one getLogs call per
 * 10k blocks per instance and event type (thousands of RPC calls once the cache
 * is a few years old); this needs ~1 Graph query per 1000 events.
 *
 * Graph data is not trusted blindly. Before anything is written:
 *  - deposits must continue the cached leaf indexes without gaps, match the
 *    cache where they overlap, and their Merkle root must be a known root of
 *    the instance contract (isKnownRoot)
 *  - every new withdrawal nullifier must be spent on-chain (isSpentArray)
 *
 * The Graph can miss events (the BSC subgraph lacks blocks ~53.09M-53.16M). Missing leaves
 * are read from the RPC for the blocks between their neighbours, and withdrawals for the
 * same blocks too. Old BSC logs need an archive RPC: the free ones in networkConfig refuse
 * them, so pass one in EVENTS_RPC_URL (used for these reads and the on-chain checks).
 *
 * Usage: [EVENTS_RPC_URL=...] npm run update:events:graph [-- <chainId>]
 *        then npm run update:zip (and npm run update:tree for chain 1)
 */
import 'dotenv/config'

import fs from 'fs'
import { MerkleTree } from 'fixed-merkle-tree'
import { buildMimcSponge } from 'circomlibjs'

import networkConfig from '../networkConfig.js'
import ABI from '../abis/Instance.abi.json' with { type: 'json' }
import graph from '../services/graph.js'
import { createWeb3 } from '../utils/web3.js'
import { findDepositGaps } from '../utils/depositGaps.js'
import { loadCachedEvents } from './helpers/index.js'

const EVENTS_PATH = './static/events/'
const PAGE_SIZE = 1000 // `first` in services/graph.js
const SPENT_CHECK_CHUNK = 500
const LOG_RANGE = 5000 // blocks per eth_getLogs when filling gaps
const enabledChains = ['1', '56']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function withRetry(fn, label, attempts = 5) {
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (err) {
      if (i >= attempts) {
        throw new Error(`${label}: ${err.message}`)
      }
      console.warn(`  ${label} failed (${err.message}), retry ${i}/${attempts - 1}`)
      await sleep(2000 * i)
    }
  }
}

// Unlike graph.getAll*, which return partial results so the UI can resume later,
// this fails on any page that cannot be fetched.
async function fetchAllFromGraph(getPage, params) {
  const items = []
  let fromBlock = params.fromBlock

  while (true) {
    const page = await withRetry(
      () => getPage({ ...params, fromBlock }),
      `graph page from block ${fromBlock}`
    )
    if (!Array.isArray(page)) {
      throw new Error(`graph returned no data for block ${fromBlock}`)
    }

    if (page.length < PAGE_SIZE) {
      items.push(...page)
      return items
    }

    // the last block may be cut off mid-page; fetch it again in full
    const lastBlock = page[page.length - 1].blockNumber
    const complete = page.filter((e) => e.blockNumber !== lastBlock)
    if (!complete.length) {
      throw new Error(`more than ${PAGE_SIZE} events in block ${lastBlock}`)
    }
    items.push(...complete)
    fromBlock = Number(lastBlock)
    process.stdout.write(`  ...${items.length} events, block ${fromBlock}\r`)
  }
}

/** Events of `contract` in the given block ranges, read from the RPC. */
async function readRanges(contract, eventName, ranges) {
  const events = []
  for (const { fromBlock, toBlock } of ranges) {
    for (let from = fromBlock; from <= toBlock; from += LOG_RANGE) {
      const to = Math.min(from + LOG_RANGE - 1, toBlock)
      events.push(
        ...(await withRetry(
          () => contract.getPastEvents(eventName, { fromBlock: from, toBlock: to }),
          `${eventName} logs ${from}-${to}`
        ))
      )
    }
  }
  return events
}

async function loadCache(name, deployedBlock) {
  const cache = await loadCachedEvents({ name, directory: EVENTS_PATH, deployedBlock })
  if (!cache?.events?.length) {
    throw new Error(`cannot read ${EVENTS_PATH}${name}.zip`)
  }
  return cache
}

async function updateDeposits({ netId, currency, amount, contract, deployedBlock, mimcHash }) {
  const name = `deposits_${currency}_${amount}.json`
  const cache = await loadCache(name, deployedBlock)

  const fetched = await fetchAllFromGraph(graph.getDeposits, {
    netId,
    currency,
    amount,
    fromBlock: Number(cache.lastBlock) // inclusive: overlap is checked below
  })

  const byIndex = new Map(cache.events.map((e) => [Number(e.leafIndex), e]))
  let added = 0
  for (const e of fetched) {
    const leafIndex = Number(e.index)
    const known = byIndex.get(leafIndex)
    if (known) {
      if (known.commitment.toLowerCase() !== e.commitment.toLowerCase()) {
        throw new Error(`${name}: graph commitment for leaf ${leafIndex} differs from the cache`)
      }
      continue
    }
    byIndex.set(leafIndex, {
      timestamp: e.timestamp,
      commitment: e.commitment,
      blockNumber: Number(e.blockNumber),
      transactionHash: e.transactionHash,
      leafIndex
    })
    added++
  }

  let events = [...byIndex.values()].sort((a, b) => a.leafIndex - b.leafIndex)

  // leaves the Graph missed: read the blocks between their neighbours from the RPC
  const gaps = findDepositGaps(events, { deployedBlock })
  for (const gap of gaps) {
    console.log(
      `  ${name}: leaves ${gap.fromIndex}-${gap.toIndex} missing from the Graph, reading blocks ${gap.fromBlock}-${gap.toBlock}`
    )
  }
  for (const log of await readRanges(contract, 'Deposit', gaps)) {
    const leafIndex = Number(log.returnValues.leafIndex)
    if (byIndex.has(leafIndex)) {
      continue
    }
    byIndex.set(leafIndex, {
      timestamp: log.returnValues.timestamp,
      commitment: log.returnValues.commitment,
      blockNumber: Number(log.blockNumber),
      transactionHash: log.transactionHash,
      leafIndex
    })
    added++
  }
  events = [...byIndex.values()].sort((a, b) => a.leafIndex - b.leafIndex)

  events.forEach((e, i) => {
    if (e.leafIndex !== i) {
      throw new Error(`${name}: missing leaf ${i}`)
    }
  })

  const { merkleTreeHeight, emptyElement } = networkConfig[`netId${netId}`]
  const tree = new MerkleTree(
    merkleTreeHeight,
    events.map((e) => BigInt(e.commitment).toString()),
    { zeroElement: emptyElement, hashFunction: mimcHash }
  )
  const root = '0x' + BigInt(tree.root).toString(16).padStart(64, '0')
  const [isKnownRoot, nextIndex] = await withRetry(
    () => Promise.all([contract.methods.isKnownRoot(root).call(), contract.methods.nextIndex().call()]),
    'isKnownRoot'
  )
  if (!isKnownRoot) {
    throw new Error(`${name}: merkle root of ${events.length} deposits is not known to the contract`)
  }

  console.log(
    `  ${name}: ${cache.events.length} -> ${events.length} (+${added}), root verified on-chain, contract nextIndex ${nextIndex}`
  )
  return { name, events, gaps }
}

async function updateWithdrawals({ netId, currency, amount, contract, deployedBlock, web3, gaps = [] }) {
  const name = `withdrawals_${currency}_${amount}.json`
  const cache = await loadCache(name, deployedBlock)

  const fetched = await fetchAllFromGraph(graph.getWithdrawals, {
    netId,
    currency,
    amount,
    fromBlock: Number(cache.lastBlock)
  })

  // where the Graph missed deposits it may have missed withdrawals too
  for (const log of await readRanges(contract, 'Withdrawal', gaps)) {
    fetched.push({
      to: log.returnValues.to,
      fee: log.returnValues.fee,
      nullifier: log.returnValues.nullifierHash,
      blockNumber: Number(log.blockNumber),
      transactionHash: log.transactionHash
    })
  }

  const byNullifier = new Map(cache.events.map((e) => [e.nullifierHash.toLowerCase(), e]))
  const added = []
  for (const e of fetched) {
    const key = e.nullifier.toLowerCase()
    if (byNullifier.has(key)) {
      continue
    }
    const event = {
      to: web3.utils.toChecksumAddress(e.to),
      fee: e.fee,
      blockNumber: Number(e.blockNumber),
      nullifierHash: e.nullifier,
      transactionHash: e.transactionHash
    }
    byNullifier.set(key, event)
    added.push(event)
  }

  for (let i = 0; i < added.length; i += SPENT_CHECK_CHUNK) {
    const nullifiers = added.slice(i, i + SPENT_CHECK_CHUNK).map((e) => e.nullifierHash)
    const spent = await withRetry(() => contract.methods.isSpentArray(nullifiers).call(), 'isSpentArray')
    const bad = nullifiers.filter((_, j) => !spent[j])
    if (bad.length) {
      throw new Error(`${name}: ${bad.length} graph withdrawals are not spent on-chain, e.g. ${bad[0]}`)
    }
  }

  // same order as update:events (newest first)
  const events = [...byNullifier.values()].sort((a, b) => Number(b.blockNumber) - Number(a.blockNumber))
  console.log(
    `  ${name}: ${cache.events.length} -> ${events.length} (+${added.length}), all new nullifiers spent on-chain`
  )
  return { name, events }
}

async function main() {
  const [, , , chainArg] = process.argv
  const netId = chainArg || '1'
  if (!enabledChains.includes(netId)) {
    throw new Error(`Supported chain ids ${enabledChains.join(', ')}`)
  }

  const { tokens, nativeCurrency, deployedBlock, rpcUrls } = networkConfig[`netId${netId}`]
  const [{ url: configuredRpc }] = Object.values(rpcUrls)
  const web3 = createWeb3(process.env.EVENTS_RPC_URL || configuredRpc)

  const mimcSponge = await buildMimcSponge()
  const mimcHash = (left, right) => mimcSponge.F.toString(mimcSponge.multiHash([BigInt(left), BigInt(right)]))

  const results = []
  for (const [amount, address] of Object.entries(tokens[nativeCurrency].instanceAddress)) {
    console.log(`${nativeCurrency} ${amount}`)
    const params = {
      netId: Number(netId),
      currency: nativeCurrency,
      amount,
      deployedBlock,
      contract: new web3.eth.Contract(ABI, address),
      mimcHash,
      web3
    }
    const deposits = await updateDeposits(params)
    results.push(deposits, await updateWithdrawals({ ...params, gaps: deposits.gaps }))
  }

  // write only after every instance verified
  for (const { name, events } of results) {
    fs.writeFileSync(`${EVENTS_PATH}${name}`, JSON.stringify(events, null, 2) + '\n')
  }
  console.log(`wrote ${results.length} files; next: npm run update:zip && npm run update:tree`)
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
