import { ApolloClient, HttpLink, InMemoryCache, gql } from '@apollo/client/core'

import {
  _META,
  GET_DEPOSITS,
  GET_STATISTIC,
  GET_REGISTERED,
  GET_WITHDRAWALS,
  GET_NOTE_ACCOUNTS,
  GET_ENCRYPTED_NOTES,
  GET_PROPOSALS,
  GET_DELEGATES,
  GET_UNDELEGATES,
  GET_VOTED
} from './queries.js'

const isEmptyArray = (arr) => !Array.isArray(arr) || !arr.length

const first = 1000

// Hosted-service names are dead; use decentralized gateway + API keys (classic-ui upstream).
const APIKEY_URLS = {
  1: '8b164501e1862078eff5fb9dda136c6c',
  10: 'd2db349f28c895aa2272421996404c8d',
  56: '30503850823438e04497429381e416f7',
  100: 'd2db349f28c895aa2272421996404c8d',
  137: 'd2db349f28c895aa2272421996404c8d',
  42161: 'd2db349f28c895aa2272421996404c8d',
  43114: 'd2db349f28c895aa2272421996404c8d',
  88888888: 'c978a2a9a36f30ba63457b707e821e6c'
}

/**
 * The Graph API key for a chain: a key saved in this browser, else this deployment's
 * GRAPH_API_KEY, else the upstream classic-ui keys. Those are shared by every copy of this
 * UI, so their quota can run out; pools without a bundled event cache then cannot load.
 */
export function getApiKey(chainId) {
  if (typeof window !== 'undefined') {
    const customApiKey = window.localStorage.getItem('graphApiKey')
    if (customApiKey) {
      return customApiKey
    }
  }
  return process.env.GRAPH_API_KEY || APIKEY_URLS[chainId]
}

const CHAIN_GRAPH_URLS = {
  1: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/Ec6fVMDVqXTDQZ3c4jxcyV3zBXqkdgMWfhdtCgtqn7Sh',
  10: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/GvkbnEVhLD6KArXpEzLFtSKRmspBW29ApKFqR5FjuP2P',
  56: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/CiwGzefDBZCavXRPnwarnnF8xDDoLw4boBuySomJWYnV',
  100: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/F1m8vxuGatCBRvP8fPnnWUJ1oK7kfE1DGdRacqoamLjF',
  137: 'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/HUMgwMYNrPQpnBJgesFXyy5u6jSiJ6u5nNWQng9ayCmD',
  42161:
    'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/8x8o6XFAqYZmiPwrJ51UxGTaZLYyW1fFtghvsEy7a1KJ',
  43114:
    'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/CqUYVKJT9Jsyt7qnGNrf4FJNHw75ZbFGuzaJgqdaFASo',
  88888888:
    'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/DgKwfAbLfynpiq7fDJy59LDnVnia4Y5nYeRDBYi9qezc'
}

const GOV_GRAPH_URL =
  'https://gateway.thegraph.com/api/{apiKey}/subgraphs/id/2Z6mFMqDdwHSvbMLS3Zy3egmrEwHXLxHaDgeAHt9NrnG'

// Apollo v4 removed the `uri` option on ApolloClient — routes go through an explicit HttpLink
const dynamicUri = ({ getContext }) => {
  const { chainId } = getContext()
  return CHAIN_GRAPH_URLS[chainId].replace('{apiKey}', getApiKey(chainId))
}

const registryUri = () => CHAIN_GRAPH_URLS[88888888].replace('{apiKey}', getApiKey(88888888))

const governanceUri = () => GOV_GRAPH_URL.replace('{apiKey}', getApiKey(10))

const defaultOptions = {
  query: {
    fetchPolicy: 'no-cache',
    errorPolicy: 'all'
  }
}

const client = new ApolloClient({
  link: new HttpLink({ uri: dynamicUri }),
  cache: new InMemoryCache(),
  defaultOptions
})

const registryClient = new ApolloClient({
  link: new HttpLink({ uri: registryUri }),
  cache: new InMemoryCache(),
  defaultOptions
})

const governanceClient = new ApolloClient({
  link: new HttpLink({ uri: governanceUri }),
  cache: new InMemoryCache(),
  defaultOptions
})

async function getStatistic({ currency, amount, netId }) {
  try {
    const { data } = await client.query({
      context: {
        chainId: netId
      },
      query: gql(GET_STATISTIC),
      variables: {
        currency,
        first: 10,
        orderBy: 'index',
        orderDirection: 'desc',
        amount: String(amount)
      }
    })

    if (!data) {
      return {
        lastSyncBlock: '',
        events: []
      }
    }

    const { deposits } = data

    const lastSyncBlock = await getMeta({ netId })

    const events = deposits
      .map((e) => ({
        timestamp: e.timestamp,
        leafIndex: Number(e.index),
        blockNumber: Number(e.blockNumber)
      }))
      .reverse()

    const [lastEvent] = events.slice(-1)

    return {
      lastSyncBlock: lastEvent?.blockNumber >= lastSyncBlock ? lastEvent.blockNumber + 1 : lastSyncBlock,
      events
    }
  } catch {
    return {
      lastSyncBlock: '',
      events: []
    }
  }
}

async function getAllRegisters(fromBlock) {
  try {
    const relayers = await getRegisters(fromBlock)

    if (!relayers) {
      return { lastSyncBlock: '', events: [] }
    }

    const lastSyncBlock = await getRegisteredMeta()

    return { lastSyncBlock, events: relayers }
  } catch {
    return { lastSyncBlock: '', events: [] }
  }
}

async function withRetry(fn, attempts = 3) {
  let lastError
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      if (i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)))
      }
    }
  }
  throw lastError
}

/**
 * Pages a blockNumber-ordered entity in chunks of `first`. On a page that keeps
 * failing, returns what was fetched so far (complete for blocks < nextBlock)
 * instead of discarding it — callers resume from nextBlock rather than
 * re-downloading tens of thousands of events.
 */
async function paginateByBlock(fetchPage, fromBlock) {
  let items = []

  while (true) {
    let result
    try {
      result = await withRetry(() => fetchPage(fromBlock))
    } catch (err) {
      console.warn(`graph pagination stopped at block ${fromBlock}:`, err?.message)
      return { items, complete: false, nextBlock: fromBlock }
    }

    if (isEmptyArray(result)) {
      break
    }

    if (result.length < first) {
      items = items.concat(result)
      break
    }

    const [lastEvent] = result.slice(-1)

    // the last block may be cut off mid-page; re-fetch it in full next round
    result = result.filter((e) => e.blockNumber !== lastEvent.blockNumber)
    fromBlock = Number(lastEvent.blockNumber)

    items = items.concat(result)
  }

  return { items, complete: true, nextBlock: fromBlock }
}

async function getAllDeposits({ currency, amount, fromBlock, netId }) {
  try {
    const {
      items: deposits,
      complete,
      nextBlock
    } = await paginateByBlock(
      (block) => getDeposits({ currency, amount, fromBlock: block, netId }),
      fromBlock
    )

    // Partial result: everything below nextBlock is complete, continue from there.
    const lastSyncBlock = complete ? ((await getMeta({ netId })) ?? nextBlock) : nextBlock

    const data = deposits.map((e) => ({
      timestamp: e.timestamp,
      commitment: e.commitment,
      leafIndex: Number(e.index),
      blockNumber: Number(e.blockNumber),
      transactionHash: e.transactionHash
    }))

    const [lastEvent] = data.slice(-1)

    return {
      events: data,
      lastSyncBlock: lastEvent?.blockNumber >= lastSyncBlock ? lastEvent.blockNumber + 1 : lastSyncBlock
    }
  } catch {
    return {
      lastSyncBlock: '',
      events: []
    }
  }
}

async function getMeta({ netId }) {
  try {
    const { data } = await client.query({
      context: {
        chainId: netId
      },
      query: gql(_META)
    })

    if (!data) {
      return undefined
    }

    return data._meta.block.number
  } catch {
    return undefined
  }
}

async function getRegisteredMeta() {
  try {
    const { data } = await registryClient.query({
      context: {
        chainId: 1
      },
      query: gql(_META)
    })

    if (!data) {
      return undefined
    }

    return data._meta.block.number
  } catch {
    return undefined
  }
}

async function getRegisters(fromBlock) {
  const { data } = await registryClient.query({
    context: {
      chainId: 1
    },
    query: gql(GET_REGISTERED),
    variables: { first, fromBlock }
  })

  if (!data) {
    return []
  }

  return data.relayers
}

// errorPolicy 'all' resolves failed queries (rate limit, indexer error) with
// `error` instead of throwing. Treating that as an empty page would end the
// pagination early and silently drop every event after it.
function assertQueryOk({ data, error, errors }, entity) {
  if (data?.[entity]) {
    return
  }
  const err = error || errors?.[0]
  if (err) {
    throw new Error(err.message || String(err))
  }
}

async function getDeposits({ currency, amount, fromBlock, netId }) {
  const result = await client.query({
    context: {
      chainId: netId
    },
    query: gql(GET_DEPOSITS),
    variables: { currency, amount: String(amount), first, fromBlock }
  })
  assertQueryOk(result, 'deposits')
  const { data } = result

  if (!data) {
    return []
  }

  return data.deposits
}

async function getAllWithdrawals({ currency, amount, fromBlock, netId }) {
  try {
    const {
      items: withdrawals,
      complete,
      nextBlock
    } = await paginateByBlock(
      (block) => getWithdrawals({ currency, amount, fromBlock: block, netId }),
      fromBlock
    )

    const lastSyncBlock = complete ? ((await getMeta({ netId })) ?? nextBlock) : nextBlock

    const data = withdrawals.map((e) => ({
      to: e.to,
      fee: e.fee,
      timestamp: e.timestamp,
      nullifierHash: e.nullifier,
      blockNumber: Number(e.blockNumber),
      transactionHash: e.transactionHash
    }))

    const [lastEvent] = data.slice(-1)

    return {
      events: data,
      lastSyncBlock: lastEvent?.blockNumber >= lastSyncBlock ? lastEvent.blockNumber + 1 : lastSyncBlock
    }
  } catch {
    return {
      lastSyncBlock: '',
      events: []
    }
  }
}

async function getWithdrawals({ currency, amount, fromBlock, netId }) {
  const result = await client.query({
    context: {
      chainId: netId
    },
    query: gql(GET_WITHDRAWALS),
    variables: { currency, amount: String(amount), fromBlock, first }
  })
  assertQueryOk(result, 'withdrawals')
  const { data } = result

  if (!data) {
    return []
  }

  return data.withdrawals
}

async function getNoteAccounts({ address, netId }) {
  try {
    const { data } = await client.query({
      context: {
        chainId: netId
      },
      query: gql(GET_NOTE_ACCOUNTS),
      variables: { address }
    })

    if (!data) {
      return {
        lastSyncBlock: '',
        events: []
      }
    }

    const lastSyncBlock = await getMeta({ netId })

    return {
      lastSyncBlock,
      events: data.noteAccounts
    }
  } catch {
    return {
      lastSyncBlock: '',
      events: []
    }
  }
}

async function getAllEncryptedNotes({ fromBlock, netId }) {
  try {
    let encryptedNotes = []

    while (true) {
      let result = await getEncryptedNotes({ fromBlock, netId })

      if (isEmptyArray(result)) {
        break
      }

      if (result.length < first) {
        encryptedNotes = encryptedNotes.concat(result)
        break
      }

      const [lastEvent] = result.slice(-1)

      result = result.filter((e) => e.blockNumber !== lastEvent.blockNumber)
      fromBlock = Number(lastEvent.blockNumber)

      encryptedNotes = encryptedNotes.concat(result)

      if (isEmptyArray(result)) {
        break
      }
    }

    if (!encryptedNotes) {
      return {
        lastSyncBlock: '',
        events: []
      }
    }

    const lastSyncBlock = await getMeta({ netId })

    const data = encryptedNotes.map((e) => ({
      txHash: e.transactionHash,
      encryptedNote: e.encryptedNote,
      transactionHash: e.transactionHash,
      blockNumber: Number(e.blockNumber)
    }))

    const [lastEvent] = data.slice(-1)

    return {
      events: data,
      lastSyncBlock: lastEvent?.blockNumber >= lastSyncBlock ? lastEvent.blockNumber + 1 : lastSyncBlock
    }
  } catch {
    return {
      lastSyncBlock: '',
      events: []
    }
  }
}

async function getEncryptedNotes({ fromBlock, netId }) {
  const { data } = await client.query({
    context: {
      chainId: netId
    },
    query: gql(GET_ENCRYPTED_NOTES),
    variables: { fromBlock, first }
  })

  if (!data) {
    return []
  }

  return data.encryptedNotes
}

async function queryProposals({ first: pageSize, skip }) {
  const { data } = await governanceClient.query({
    query: gql(GET_PROPOSALS),
    variables: { first: pageSize, skip }
  })

  if (!data) {
    return []
  }

  return data.proposals
}

async function getProposalCreateds() {
  try {
    let proposals = []

    while (true) {
      const result = await queryProposals({ first, skip: proposals.length })

      if (isEmptyArray(result)) {
        break
      }

      if (result.length < first) {
        proposals = proposals.concat(result)
        break
      }

      proposals = proposals.concat(result)
    }

    if (!proposals) {
      return []
    }

    return proposals.map((p) => ({
      proposalId: p.proposalId,
      proposer: p.proposer,
      target: p.target,
      startTime: p.startTime,
      endTime: p.endTime,
      description: p.description,
      blockNumber: Number(p.blockNumber),
      transactionHash: p.transactionHash,
      executed: p.executed
    }))
  } catch {
    return []
  }
}

async function queryProposalVotes({ proposalId, fromBlock, skip }) {
  const { data } = await governanceClient.query({
    query: gql(GET_VOTED),
    variables: { proposalId, first, skip, fromBlock }
  })

  if (!data) {
    return []
  }

  return data.votes
}

async function getProposalVotes({ proposalId, fromBlock }) {
  try {
    let votes = []

    while (true) {
      const result = await queryProposalVotes({ proposalId, fromBlock, skip: votes.length })

      if (isEmptyArray(result)) {
        break
      }

      if (result.length < first) {
        votes = votes.concat(result)
        break
      }

      votes = votes.concat(result)
    }

    return votes
  } catch {
    return []
  }
}

async function getDelegators({ delegatee }) {
  try {
    const [{ data: delegated }, { data: undelegated }] = await Promise.all([
      governanceClient.query({
        query: gql(GET_DELEGATES),
        variables: { delegatee }
      }),
      governanceClient.query({
        query: gql(GET_UNDELEGATES),
        variables: { delegatee }
      })
    ])

    const allEvents = [
      ...(delegated?.delegates || []).map(({ account, blockNumber }) => ({
        account,
        blockNumber: Number(blockNumber),
        type: 'delegate'
      })),
      ...(undelegated?.undelegates || []).map(({ account, blockNumber }) => ({
        account,
        blockNumber: Number(blockNumber),
        type: 'undelegate'
      }))
    ].sort((a, b) => b.blockNumber - a.blockNumber)

    const latestEvents = new Map()

    for (const { account, type } of allEvents) {
      if (!latestEvents.has(account)) {
        latestEvents.set(account, type)
      }
    }

    return [...latestEvents.entries()].filter(([, type]) => type === 'delegate').map(([account]) => account)
  } catch {
    return []
  }
}

export default {
  getDeposits,
  getStatistic,
  getAllDeposits,
  getWithdrawals,
  getNoteAccounts,
  getAllRegisters,
  getAllWithdrawals,
  getAllEncryptedNotes,
  getProposalCreateds,
  getProposalVotes,
  getDelegators
}
