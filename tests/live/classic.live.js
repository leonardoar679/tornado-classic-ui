/**
 * Every Tornado Cash Classic pool on every chain the app supports, through the app's own code.
 *
 * For each pool (chain × currency × amount):
 *  1. sync: the app's event sync (bundled cache, The Graph, RPC) and tree building give a
 *     root the contract knows (checked for real, without any override);
 *  2. deposit: the app's prepareDeposit + sendDeposit build the transaction it would hand to
 *     the wallet, and the chain accepts it (eth_call from a funded test account);
 *  3. withdraw from the wallet: with that deposit visible (see overrideRpc.js), the app's
 *     prepareWithdraw (event lookup, spent check, tree, SNARK proof) and withdraw build the
 *     transaction, and the contract accepts it, proof verified by its real verifier;
 *  4. withdraw through a relayer: the proof with a relayer fee (and a refund for tokens) is
 *     accepted in the transaction the relayer would send.
 * Once per chain, the contract must also reject the same withdrawal without the deposit's
 * root and with a tampered recipient, so the acceptance above means something.
 *
 * Nothing is broadcast. LIVE_CHAINS=1,56 limits the chains; LIVE_REPORT_DIR=dir writes
 * classic.md there. Chains run one after another (LIVE_PARALLEL=1 runs them together, which
 * public RPCs and The Graph's shared key may rate-limit).
 */
import fs from 'node:fs'
import http from 'node:http'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { decodeFunctionCall, encodeFunctionCall } from 'web3-eth-abi'
import { toWei } from 'web3-utils'

import networkConfig from '@/networkConfig.js'
import TornadoProxyABI from '@/abis/TornadoProxy.abi.json'
import { mimc, pedersen } from '@/services/index.js'
import { randomBN, toFixedHex } from '@/utils/index.js'

import { createAppHarness } from './appHarness.js'
import { createOverrideRpc } from './overrideRpc.js'

// the browser-only parts (IndexedDB, file downloads): see stubs/
vi.mock('@/services/idb.js', () => import('./stubs/idb.js'))
vi.mock('@/store/snark.js', () => import('./stubs/snark.js'))

const CHAINS = [1, 56, 137, 10, 42161, 100, 43114].filter(
  (id) => !process.env.LIVE_CHAINS || process.env.LIVE_CHAINS.split(',').map(Number).includes(id)
)
// token prices in ETH (wei per whole token), as the price oracle would give them
const PRICES = {
  dai: '300000000000000',
  cdai: '7000000000000',
  usdc: '300000000000000',
  usdt: '300000000000000',
  wbtc: '30000000000000000000'
}

const randomAddress = () => toFixedHex(randomBN(20), 20)
const ACCOUNT = randomAddress()
const RECIPIENT = randomAddress()
const RELAYER = randomAddress()
const RELAYER_SENDER = randomAddress()

const rpc = createOverrideRpc()
let server
let baseUrl
const report = []

beforeAll(async () => {
  for (let i = 0; i < 100 && (!pedersen.pedersenHash || !mimc.hash); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  rpc.fund(ACCOUNT)
  rpc.fund(RELAYER_SENDER)
  server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const netId = Number(req.url.split('/')[1])
    const response = await rpc.handleBody(netId, JSON.parse(body))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(response))
  })
  // longer than any client keep-alive, so a reused connection is never closed under it
  server.keepAliveTimeout = 120000
  server.headersTimeout = 125000
  server.requestTimeout = 0
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

afterAll(() => {
  server?.close()
  if (process.env.LIVE_REPORT_DIR) {
    const head =
      '| chain | pool | deposits synced | real root | deposit | withdraw (wallet) | withdraw (relayer) |'
    const lines = report.map(
      (r) =>
        `| ${r.chain} | ${r.pool} | ${r.leaves ?? ''}${r.nextIndex != null ? ` / ${r.nextIndex}` : ''} | ${r.root || ''} | ${r.deposit || ''} | ${r.wallet || ''} | ${r.relayer || ''} |${r.error ? ` ${r.error}` : ''}${r.retried ? ` passed on retry (first: ${r.retried})` : ''}`
    )
    fs.writeFileSync(
      `${process.env.LIVE_REPORT_DIR}/classic.md`,
      [head, '|---|---|---|---|---|---|---|', ...lines].join('\n') + '\n'
    )
  }
})

const proxyAbi = TornadoProxyABI.find((f) => f.name === 'withdraw')
const depositAbi = TornadoProxyABI.find((f) => f.name === 'deposit')

async function simulate(netId, from, tx) {
  return rpc.handle(netId, {
    method: 'eth_call',
    params: [{ from, to: tx.to, data: tx.data, value: tx.value }, 'latest']
  })
}

async function checkPool({ netId, currency, amount, instance, negatives }) {
  const config = networkConfig[`netId${netId}`]
  const isNative = currency === config.nativeCurrency
  const row = { chain: config.networkName, pool: `${amount} ${config.tokens[currency].symbol}` }
  report.push(row)
  const app = createAppHarness({ netId, rpcUrl: `${baseUrl}/${netId}`, account: ACCOUNT })
  app.rootState.price.prices = PRICES
  app.commit('SET_SELECTED_STATISTIC', { currency, amount })
  app.commit('SET_SELECTED_INSTANCE', { currency, amount })

  // 1. the app's sync + tree give a root the contract knows (no override for this pool yet)
  const { tree } = await app.dispatch('buildTree', {
    currency,
    amount,
    netId,
    commitmentHex: toFixedHex(randomBN(31))
  })
  row.leaves = tree.elements.length
  row.nextIndex = Number(
    (await app.dispatch('getLastDepositIndex', { currency, amount, netId })).nextDepositIndex
  )
  row.root = 'known'

  // 2. deposit: the transaction the app hands to the wallet, accepted by the chain
  const prefix = `tornado-${currency}-${amount}-${netId}`
  expect(await app.dispatch('prepareDeposit', { prefix })).toBe(true)
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  await app.dispatch('sendDeposit', { isEncrypted: false })
  const depositError = errors.mock.calls.find(([label]) => label === 'sendDeposit')
  errors.mockRestore()
  expect(depositError?.[1]?.message, 'sendDeposit failed').toBeUndefined()
  const depositTx = app.sent.at(-1).params
  const call = decodeFunctionCall(depositAbi, depositTx.data)
  expect(call._tornado.toLowerCase()).toBe(instance.toLowerCase())
  expect(call._commitment).toBe(app.state.commitment)
  expect(BigInt(depositTx.value)).toBe(isNative ? BigInt(toWei(amount, 'ether')) : 0n)
  await simulate(netId, ACCOUNT, depositTx)
  row.deposit = 'ok'

  // 3. withdraw from the wallet, as if the deposit had been mined
  await rpc.addTestDeposit({ netId, instance, commitment: app.state.commitment })
  const note = `${prefix}-${app.state.note}`
  app.commit('SET_WITHDRAW_TYPE', { withdrawType: 'wallet' })
  await app.dispatch('prepareWithdraw', { note, recipient: RECIPIENT })
  await app.dispatch('withdraw', { note })
  const walletTx = app.sent.at(-1).params
  const walletCall = decodeFunctionCall(proxyAbi, walletTx.data)
  expect(walletCall._tornado.toLowerCase()).toBe(instance.toLowerCase())
  expect(walletCall._recipient.toLowerCase()).toBe(RECIPIENT)
  await simulate(netId, ACCOUNT, walletTx)
  row.wallet = 'ok'

  if (negatives) {
    // the same transaction without the deposit's root in the contract's history
    await expect(
      rpc.upstream(netId, 'eth_call', [
        { from: ACCOUNT, to: walletTx.to, data: walletTx.data },
        'latest',
        {
          [ACCOUNT]: { balance: '0x56BC75E2D63100000' }
        }
      ])
    ).rejects.toThrow(/merkle root/i)
    // and with a recipient the proof was not made for
    const other = randomAddress().slice(2)
    const tampered = walletTx.data.replace(RECIPIENT.slice(2), other)
    expect(tampered).not.toBe(walletTx.data)
    await expect(simulate(netId, ACCOUNT, { ...walletTx, data: tampered })).rejects.toThrow(
      /invalid withdraw proof/i
    )
    row.wallet += ' (rejects unknown root and tampered proof)'
  }

  // 4. through a relayer: fee for the relayer, refund (gas money) for token pools
  app.commit('SET_WITHDRAW_TYPE', { withdrawType: 'relayer' })
  app.rootState.relayer.selectedRelayer = { address: RELAYER, tornadoServiceFee: 0.3 }
  await app.dispatch('prepareWithdraw', { note, recipient: RECIPIENT })
  const { proof, args } = app.state.notes[note]
  const fee = BigInt(args[4])
  const refund = BigInt(args[5])
  expect(fee > 0n).toBe(true)
  expect(refund > 0n).toBe(!isNative)
  const data = encodeFunctionCall(proxyAbi, [instance, proof, ...args])
  await simulate(netId, RELAYER_SENDER, { to: walletTx.to, data, value: '0x' + refund.toString(16) })
  row.relayer = `ok (fee ${fee}${refund ? `, refund ${refund}` : ''})`
}

describe('Tornado Cash Classic on every chain (live, nothing is sent)', () => {
  for (const netId of CHAINS) {
    const config = networkConfig[`netId${netId}`]
    const run = process.env.LIVE_PARALLEL ? it.concurrent : it
    run(`${config.networkName}: every pool syncs, deposits and withdraws`, async () => {
      const failures = []
      let negatives = true
      for (const [currency, { instanceAddress }] of Object.entries(config.tokens)) {
        for (const [amount, instance] of Object.entries(instanceAddress)) {
          if (!instance) continue
          // public RPCs and The Graph's shared key fail now and then; a pool gets a second
          // run, and the report says so (a real problem fails twice)
          let firstError = null
          for (let attempt = 1; attempt <= 2; attempt++) {
            // a retry starts clean: the sync and root check are real again
            rpc.clearTestDeposits(netId, instance)
            try {
              await checkPool({ netId, currency, amount, instance, negatives })
              negatives = false
              if (attempt > 1) {
                const row = report.findLast((r) => r.chain === config.networkName)
                row.retried = firstError
              }
              break
            } catch (err) {
              // web3 wraps reverts ("Error happened while trying to execute a function"): keep the reason
              const message = [err.message, err.cause?.message, err.innerError?.message]
                .filter(Boolean)
                .join(': ')
                .slice(0, 300)
              const row = report.findLast((r) => r.chain === config.networkName)
              if (attempt === 1) {
                firstError = message
                report.splice(report.indexOf(row), 1)
              } else {
                row.error = message
                failures.push(`${amount} ${currency}: ${message}`)
              }
            }
          }
        }
      }
      expect(failures).toEqual([])
    })
  }
})
