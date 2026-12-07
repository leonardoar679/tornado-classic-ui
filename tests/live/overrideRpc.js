/**
 * A JSON-RPC layer over the real chains that lets the app run its deposit and withdraw code
 * end to end without funds. Nothing is ever broadcast; it only changes what read-only
 * simulations see:
 *
 * - eth_call / eth_estimateGas run with a state override that funds the test accounts
 *   (native balance, and token balance + allowance on chains with ERC20 pools);
 * - a test deposit can be registered: eth_getLogs then also returns its Deposit event (as if
 *   the deposit transaction had been mined), and calls that check a root of that instance
 *   (isKnownRoot, withdraw) see it in the instance's root history, and the pool holding its
 *   funds. Instances without a test deposit are not touched, so their roots are checked for
 *   real.
 *
 * Used by the live checks in this folder (through a local HTTP server) and by the browser
 * end-to-end run (through request interception).
 */
import { decodeParameters, encodeFunctionSignature, encodeParameters } from 'web3-eth-abi'
import { keccak256 } from 'web3-utils'

import networkConfig from '@/networkConfig.js'

export const FUNDS = 10n ** 30n
// A test deposit is dated this many blocks past the head. Every sync starts at most at The
// Graph's head, which keeps moving (BNB Chain: ~2 blocks a second), so this is never behind
// it during a run; and once the app has stored the event its next sync starts past it.
const TEST_DEPOSIT_BLOCK_LEAD = 1000000
const TEST_HEAD_LEAD = 1000
const MAX_UINT = 2n ** 256n - 1n

const SEL = {
  isKnownRoot: encodeFunctionSignature('isKnownRoot(bytes32)'),
  proxyWithdraw: encodeFunctionSignature(
    'withdraw(address,bytes,bytes32,bytes32,address,address,uint256,uint256)'
  ),
  instanceWithdraw: encodeFunctionSignature(
    'withdraw(bytes,bytes32,bytes32,address,address,uint256,uint256)'
  ),
  currentRootIndex: encodeFunctionSignature('currentRootIndex()'),
  roots: encodeFunctionSignature('roots(uint256)'),
  rootHistorySize: encodeFunctionSignature('ROOT_HISTORY_SIZE()'),
  denomination: encodeFunctionSignature('denomination()'),
  balanceOf: encodeFunctionSignature('balanceOf(address)'),
  allowance: encodeFunctionSignature('allowance(address,address)')
}
export const DEPOSIT_TOPIC = keccak256('Deposit(bytes32,uint32,uint256)')

const word = (value) => BigInt(value).toString(16).padStart(64, '0')
export const hex32 = (value) => '0x' + word(value)
/** Storage slot of mapping[key] for a mapping declared at `slot`. */
export const mappingSlot = (key, slot) => keccak256('0x' + word(key) + word(slot))

/** Public (keyless) RPC URLs of a chain, in the app's order. */
export function publicRpcUrls(netId) {
  return Object.values(networkConfig[`netId${netId}`].rpcUrls)
    .map(({ url }) => url)
    .filter((url) => url && !/undefined|null|\/v[23]\/?$/.test(url))
}

async function post(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  })
  if (!response.ok) {
    const err = new Error(`HTTP ${response.status} from ${new URL(url).host}`)
    err.transport = true
    throw err
  }
  return response.json()
}

export function createOverrideRpc() {
  const chains = {} // netId -> { urls, estimateWithOverrides }
  const funded = new Set()
  // keyed by chain too: the same pool address exists on several chains
  const tokenSlots = {} // `${netId}:${token}` -> { balance, allowance } (mapping slots)
  const rootSlots = {} // `${netId}:${instance}` -> { slot } of the oldest root
  const testDeposits = {} // `${netId}:${instance}` -> [{ commitment, leafIndex, blockNumber, timestamp }]

  async function upstream(netId, method, params) {
    const chain = await getChain(netId)
    let lastError
    for (const url of chain.urls) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const json = await post(url, { jsonrpc: '2.0', id: 1, method, params })
          if (json.error) {
            const err = new Error(json.error.message || 'RPC error')
            err.code = json.error.code
            err.data = json.error.data
            throw err
          }
          return json.result
        } catch (err) {
          lastError = err
          if (!err.transport && !/rate|limit|timeout|aborted|fetch failed|ECONNRESET/i.test(err.message)) {
            throw err // the node answered: a revert or an invalid request is the answer
          }
          await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt))
        }
      }
    }
    throw lastError
  }

  /** The first public RPC that honours eth_call state overrides (all simulations need them). */
  async function getChain(netId) {
    if (chains[netId]) {
      return chains[netId]
    }
    const probeCode = '0x600160005260206000f3' // returns uint256(1)
    const target = '0x00000000000000000000000000000000000c0de1'
    const usable = []
    for (const url of publicRpcUrls(netId)) {
      try {
        const json = await post(url, {
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to: target, data: '0x' }, 'latest', { [target]: { code: probeCode } }]
        })
        if (json.result && BigInt(json.result) === 1n) {
          usable.push(url)
        }
      } catch {
        // next
      }
    }
    if (!usable.length) {
      throw new Error(`No public RPC with eth_call state overrides for chain ${netId}`)
    }
    let estimateWithOverrides = false
    try {
      const from = '0x00000000000000000000000000000000000f00d1'
      const json = await post(usable[0], {
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_estimateGas',
        params: [
          { from, to: target, value: '0xde0b6b3a7640000' },
          'latest',
          { [from]: { balance: '0x' + FUNDS.toString(16) } }
        ]
      })
      estimateWithOverrides = Boolean(json.result)
    } catch {
      // eth_call fallback
    }
    chains[netId] = { urls: usable, estimateWithOverrides }
    return chains[netId]
  }

  async function findMappingSlot(netId, token, makeSlot, read) {
    for (let p = 0; p < 60; p++) {
      const marker = 123456789012345678901234567890n + BigInt(p)
      try {
        const result = await upstream(netId, 'eth_call', [
          read,
          'latest',
          { [token]: { stateDiff: { [makeSlot(p)]: hex32(marker) } } }
        ])
        if (BigInt(result) === marker) {
          return p
        }
      } catch {
        // not this one
      }
    }
    return null
  }

  /** Storage slots of balanceOf and allowance in an ERC20, found by probing with overrides. */
  async function getTokenSlots(netId, token) {
    const key = `${netId}:${token.toLowerCase()}`
    if (key in tokenSlots) {
      return tokenSlots[key]
    }
    const owner = '0x00000000000000000000000000000000000a11ce'
    const spender = '0x00000000000000000000000000000000000b0b00'
    const balance = await findMappingSlot(netId, token, (p) => mappingSlot(owner, p), {
      to: token,
      data: SEL.balanceOf + word(owner)
    })
    const allowance = await findMappingSlot(
      netId,
      token,
      (p) => mappingSlot(spender, mappingSlot(owner, p)),
      {
        to: token,
        data: SEL.allowance + word(owner) + word(spender)
      }
    )
    if (balance === null || allowance === null) {
      throw new Error(`Could not find the balance/allowance storage of token ${token}`)
    }
    tokenSlots[key] = { balance, allowance }
    return tokenSlots[key]
  }

  /** The storage slot of the oldest entry of an instance's root history (the one to overwrite). */
  async function getRootSlot(netId, instance) {
    const key = `${netId}:${instance.toLowerCase()}`
    if (rootSlots[key]) {
      return rootSlots[key]
    }
    const read = async (data) => BigInt(await upstream(netId, 'eth_call', [{ to: instance, data }, 'latest']))
    const current = await read(SEL.currentRootIndex)
    const size = await read(SEL.rootHistorySize)
    const value = await read(SEL.roots + word(current))
    const layouts = []
    for (let p = 0; p < 20; p++) {
      layouts.push((i) => hex32(BigInt(p) + i)) // fixed-size array at slot p
      layouts.push((i) => mappingSlot(i, p)) // mapping at slot p
    }
    for (const layout of layouts) {
      const stored = await upstream(netId, 'eth_getStorageAt', [instance, layout(current), 'latest'])
      if (BigInt(stored) === value && value !== 0n) {
        const oldest = (current + 1n) % size
        rootSlots[key] = { slot: layout(oldest) }
        return rootSlots[key]
      }
    }
    throw new Error(`Could not locate the root history of ${instance}`)
  }

  const findTestInstance = (netId, address) =>
    Object.keys(testDeposits).includes(`${netId}:${String(address).toLowerCase()}`)
      ? String(address).toLowerCase()
      : null

  /** Root checked by this call, if it targets an instance with a test deposit. */
  function rootUnderTest(netId, tx) {
    const data = tx.data || tx.input || ''
    const selector = data.slice(0, 10)
    const args = '0x' + data.slice(10)
    if (selector === SEL.isKnownRoot && findTestInstance(netId, tx.to)) {
      return { instance: tx.to.toLowerCase(), root: '0x' + data.slice(10, 74) }
    }
    if (selector === SEL.proxyWithdraw) {
      const decoded = decodeParameters(['address', 'bytes', 'bytes32'], args)
      const instance = findTestInstance(netId, decoded[0])
      return instance ? { instance, root: decoded[2] } : null
    }
    if (selector === SEL.instanceWithdraw && findTestInstance(netId, tx.to)) {
      const decoded = decodeParameters(['bytes', 'bytes32'], args)
      return { instance: tx.to.toLowerCase(), root: decoded[1] }
    }
    return null
  }

  async function stateOverride(netId, tx, extra = {}) {
    const override = {}
    const add = (address, part) => {
      const key = address.toLowerCase()
      override[key] = override[key] || {}
      if (part.balance) override[key].balance = part.balance
      if (part.stateDiff) override[key].stateDiff = { ...override[key].stateDiff, ...part.stateDiff }
    }
    const config = networkConfig[`netId${netId}`]
    const spenders = [
      config['tornado-router.contract.tornadocash.eth'],
      config['tornado-proxy.contract.tornadocash.eth'],
      config['tornado-proxy-light.contract.tornadocash.eth']
    ].filter(Boolean)
    const tokens = Object.values(config.tokens)
      .map(({ tokenAddress }) => tokenAddress)
      .filter(Boolean)
    // token balances matter to deposits (through the proxy) and to the app's token reads
    const target = String(tx.to || '').toLowerCase()
    const touchesTokens = [...spenders, ...tokens].some((a) => a.toLowerCase() === target)
    for (const account of funded) {
      add(account, { balance: '0x' + FUNDS.toString(16) })
      for (const tokenAddress of touchesTokens ? tokens : []) {
        const slots = await getTokenSlots(netId, tokenAddress)
        const stateDiff = { [mappingSlot(account, slots.balance)]: hex32(FUNDS) }
        for (const spender of spenders) {
          stateDiff[mappingSlot(spender, mappingSlot(account, slots.allowance))] = hex32(MAX_UINT)
        }
        add(tokenAddress, { stateDiff })
      }
    }
    const underTest = rootUnderTest(netId, tx)
    if (underTest) {
      const { instance } = underTest
      const { slot } = await getRootSlot(netId, instance)
      add(instance, { stateDiff: { [slot]: underTest.root } })
      // the test deposit's funds, which a mined deposit would have added to the pool
      // (some pools were emptied by withdrawals: 100000 xDAI holds nothing)
      const denomination = BigInt(
        await upstream(netId, 'eth_call', [{ to: instance, data: SEL.denomination }, 'latest'])
      )
      const token = Object.values(config.tokens).find(({ instanceAddress }) =>
        Object.values(instanceAddress).some((a) => a && a.toLowerCase() === instance)
      )?.tokenAddress
      if (token) {
        const slots = await getTokenSlots(netId, token)
        const held = BigInt(
          await upstream(netId, 'eth_call', [{ to: token, data: SEL.balanceOf + word(instance) }, 'latest'])
        )
        add(token, { stateDiff: { [mappingSlot(instance, slots.balance)]: hex32(held + denomination) } })
      } else {
        const held = BigInt(await upstream(netId, 'eth_getBalance', [instance, 'latest']))
        add(instance, { balance: '0x' + (held + denomination).toString(16) })
      }
    }
    for (const [address, part] of Object.entries(extra)) add(address, part)
    return override
  }

  const ESTIMATE_FALLBACK = '0x' + (3000000).toString(16)

  async function handle(netId, { method, params = [] }) {
    switch (method) {
      case 'eth_call': {
        const [tx, block = 'latest', extra] = params
        return upstream(netId, 'eth_call', [tx, block, await stateOverride(netId, tx, extra)])
      }
      case 'eth_estimateGas': {
        const [tx, block = 'latest'] = params
        const override = await stateOverride(netId, tx)
        const { estimateWithOverrides } = await getChain(netId)
        if (estimateWithOverrides) {
          return upstream(netId, 'eth_estimateGas', [tx, block, override])
        }
        // no override support for estimates here: a successful simulation stands in for it
        await upstream(netId, 'eth_call', [{ ...tx, gas: tx.gas || ESTIMATE_FALLBACK }, block, override])
        return ESTIMATE_FALLBACK
      }
      case 'eth_blockNumber': {
        // The app skips its RPC catch-up when The Graph is ahead of the RPC (often a few
        // blocks on Arbitrum): fine for real deposits, which the Graph has, but a test
        // deposit exists only in the RPC's logs. While a chain has one, report a head ahead.
        const head = Number(await upstream(netId, method, params))
        const testing = Object.keys(testDeposits).some((key) => key.startsWith(`${netId}:`))
        return '0x' + (testing ? head + TEST_HEAD_LEAD : head).toString(16)
      }
      case 'eth_getBalance':
        if (funded.has(String(params[0]).toLowerCase())) {
          return '0x' + FUNDS.toString(16)
        }
        return upstream(netId, method, params)
      case 'eth_getLogs': {
        const logs = await upstream(netId, method, params)
        return [...logs, ...(await testLogs(netId, params[0]))]
      }
      default:
        return upstream(netId, method, params)
    }
  }

  async function testLogs(netId, filter = {}) {
    const addresses = [].concat(filter.address || []).map((a) => a.toLowerCase())
    const topic0 = Array.isArray(filter.topics) ? filter.topics[0] : null
    if (topic0 && topic0 !== DEPOSIT_TOPIC && !(Array.isArray(topic0) && topic0.includes(DEPOSIT_TOPIC))) {
      return []
    }
    const toBlock =
      filter.toBlock === undefined || filter.toBlock === 'latest' ? Infinity : Number(filter.toBlock)
    const fromBlock =
      filter.fromBlock === undefined || filter.fromBlock === 'latest' ? 0 : Number(filter.fromBlock)
    const logs = []
    for (const [key, deposits] of Object.entries(testDeposits)) {
      const [chain, instance] = key.split(':')
      if (Number(chain) !== Number(netId) || (addresses.length && !addresses.includes(instance))) continue
      for (const d of deposits) {
        // like a mined event: once a sync has passed its block it is not returned again
        if (d.blockNumber < fromBlock || d.blockNumber > toBlock) continue
        logs.push({
          address: instance,
          topics: [DEPOSIT_TOPIC, d.commitment],
          data: encodeParameters(['uint32', 'uint256'], [d.leafIndex, d.timestamp]),
          blockNumber: '0x' + d.blockNumber.toString(16),
          blockHash: keccak256('0x' + word(d.blockNumber)),
          transactionHash: keccak256(d.commitment),
          transactionIndex: '0x0',
          logIndex: '0x0',
          removed: false
        })
      }
    }
    return logs
  }

  /** JSON-RPC body (single or batch) in, response body out. */
  async function handleBody(netId, body) {
    const one = async (request) => {
      try {
        return { jsonrpc: '2.0', id: request.id, result: await handle(netId, request) }
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id: request.id,
          error: { code: err.code ?? -32000, message: err.message, ...(err.data ? { data: err.data } : {}) }
        }
      }
    }
    return Array.isArray(body) ? Promise.all(body.map(one)) : one(body)
  }

  return {
    handle,
    handleBody,
    upstream,
    getChain,
    getRootSlot,
    getTokenSlots,
    fund: (address) => funded.add(address.toLowerCase()),
    /** Makes a deposit visible to the app as if its transaction had been mined. */
    async addTestDeposit({ netId, instance, commitment }) {
      const key = `${netId}:${instance.toLowerCase()}`
      // after the pool's real deposits and any earlier test deposit
      const leafIndex =
        Number(
          BigInt(
            await upstream(netId, 'eth_call', [
              { to: instance, data: encodeFunctionSignature('nextIndex()') },
              'latest'
            ])
          )
        ) + (testDeposits[key]?.length || 0)
      const blockNumber =
        Number(await upstream(netId, 'eth_blockNumber', [])) +
        TEST_DEPOSIT_BLOCK_LEAD +
        (testDeposits[key]?.length || 0)
      testDeposits[key] = [
        ...(testDeposits[key] || []),
        { commitment, leafIndex, blockNumber, timestamp: Math.floor(Date.now() / 1000) }
      ]
      return { leafIndex, blockNumber }
    },
    /** Forgets the test deposits of one pool (or of all pools), which is then checked for real again. */
    clearTestDeposits: (netId, instance) =>
      Object.keys(testDeposits)
        .filter((key) => !instance || key === `${netId}:${instance.toLowerCase()}`)
        .forEach((key) => delete testDeposits[key])
  }
}
