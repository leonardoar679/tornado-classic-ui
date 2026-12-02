/**
 * Reads the pool's events from Gnosis Chain RPC.
 *
 * NewCommitment(bytes32 commitment, uint256 index, bytes encryptedOutput) is every leaf of
 * the Merkle tree (and every note: owners find theirs by decrypting encryptedOutput);
 * NewNullifier(bytes32 nullifier) marks spent notes. Nothing is indexed, so filtering is by
 * topic only. Ranges adapt: some public RPCs serve 10M blocks per eth_getLogs call,
 * others 10k or less, so a range error halves the range and other errors move on to the
 * next RPC.
 */
import { decodeParameters } from 'web3-eth-abi'
import { keccak256 } from 'web3-utils'

import networkConfig from '@/networkConfig.js'
import { NOVA_POOL, NOVA_POOL_DEPLOY_BLOCK } from './constants.js'

export const NOVA_TOPICS = {
  NewCommitment: keccak256('NewCommitment(bytes32,uint256,bytes)'),
  NewNullifier: keccak256('NewNullifier(bytes32)'),
  PublicKey: keccak256('PublicKey(address,bytes)')
}

const MAX_RANGE = 5000000
const MIN_RANGE = 100

// Serve 10M-block eth_getLogs ranges (a full sync in a handful of calls) but, as of
// 2026-12, refuse eth_call/transactions to the pool ("Address ... is blocked"): logs only.
const LOG_RPCS = ['https://rpc.gnosischain.com', 'https://rpc.gnosis.gateway.fm']

function configuredRpcUrls() {
  return Object.values(networkConfig.netId100.rpcUrls)
    .map((rpc) => rpc.url)
    .filter((url) => url && !/undefined|null/.test(url))
}

/** RPCs for reading events, fastest for large ranges first. */
export function getNovaRpcUrls() {
  return [...new Set([...LOG_RPCS, ...configuredRpcUrls()])]
}

/** RPCs for contract calls, without the ones that block the pool. */
export function getNovaCallRpcUrls() {
  const urls = configuredRpcUrls().filter((url) => !LOG_RPCS.includes(url))
  return urls.length ? urls : configuredRpcUrls()
}

async function rpcCall(url, method, params) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(60000)
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }
  const json = await response.json()
  if (json.error) {
    const err = new Error(json.error.message || 'RPC error')
    // the node answered: usually the range or result size is too big for it
    err.isNodeError = true
    throw err
  }
  return json.result
}

export async function getBlockNumber(urls = getNovaRpcUrls()) {
  let lastError
  for (const url of urls) {
    try {
      return Number(await rpcCall(url, 'eth_blockNumber', []))
    } catch (err) {
      lastError = err
    }
  }
  throw lastError
}

/**
 * All logs for `topic` from the pool between fromBlock and toBlock (inclusive).
 * @param {(progress: {fromBlock: number, toBlock: number, count: number}) => void} [onProgress]
 */
export async function fetchPoolLogs({ topic, fromBlock, toBlock, urls = getNovaRpcUrls(), onProgress }) {
  const logs = []
  let range = MAX_RANGE
  let urlIndex = 0
  let from = fromBlock

  while (from <= toBlock) {
    const to = Math.min(from + range - 1, toBlock)
    try {
      const chunk = await rpcCall(urls[urlIndex], 'eth_getLogs', [
        {
          address: NOVA_POOL,
          topics: [topic],
          fromBlock: '0x' + from.toString(16),
          toBlock: '0x' + to.toString(16)
        }
      ])
      logs.push(...chunk)
      onProgress?.({ fromBlock, toBlock: to, count: logs.length })
      from = to + 1
      // one dense stretch should not slow down the rest
      range = Math.min(MAX_RANGE, range * 2)
    } catch (err) {
      // a node error ("range too large", "invalid params", result too big, timeout): retry a
      // smaller range on the same node; a transport failure: try the next node
      const shrinkable = (err.isNodeError || err.name === 'TimeoutError') && range > MIN_RANGE
      if (shrinkable) {
        range = Math.max(MIN_RANGE, Math.floor(range / 4))
      } else if (urlIndex < urls.length - 1) {
        urlIndex++
        range = MAX_RANGE
      } else {
        throw new Error(`Could not read Nova events from Gnosis Chain: ${err.message}`)
      }
    }
  }
  return logs
}

export function parseCommitmentLog(log) {
  const [commitment, index, encryptedOutput] = Object.values(
    decodeParameters(['bytes32', 'uint256', 'bytes'], log.data)
  )
  return {
    index: Number(index),
    commitment,
    encryptedOutput,
    blockNumber: Number(log.blockNumber),
    transactionHash: log.transactionHash
  }
}

export function parseNullifierLog(log) {
  return { nullifier: decodeParameters(['bytes32'], log.data)[0], blockNumber: Number(log.blockNumber) }
}

/**
 * New commitments and nullifiers since `fromBlock` (defaults to the pool's deployment).
 * Commitments come back sorted by leaf index.
 */
export async function fetchNovaEvents({ fromBlock = NOVA_POOL_DEPLOY_BLOCK, toBlock, onProgress } = {}) {
  const urls = getNovaRpcUrls()
  const head = toBlock ?? (await getBlockNumber(urls))
  if (fromBlock > head) {
    return { commitments: [], nullifiers: [], lastBlock: head }
  }
  const [commitmentLogs, nullifierLogs] = await Promise.all([
    fetchPoolLogs({
      topic: NOVA_TOPICS.NewCommitment,
      fromBlock,
      toBlock: head,
      urls,
      onProgress: (p) => onProgress?.({ ...p, kind: 'commitments' })
    }),
    fetchPoolLogs({
      topic: NOVA_TOPICS.NewNullifier,
      fromBlock,
      toBlock: head,
      urls,
      onProgress: (p) => onProgress?.({ ...p, kind: 'nullifiers' })
    })
  ])
  return {
    commitments: commitmentLogs.map(parseCommitmentLog).sort((a, b) => a.index - b.index),
    nullifiers: nullifierLogs.map(parseNullifierLog),
    lastBlock: head
  }
}
