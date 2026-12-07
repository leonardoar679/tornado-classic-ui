/**
 * Relayers on every chain, found and health-checked the way the withdraw form does it: the
 * app's registry discovery (staked relayers with an ENS record for the chain), then its
 * status check (reachable, same chain, valid status, reward address, version), with a second,
 * longer try for silent relayers when none answered. A withdrawal through a relayer needs at
 * least one healthy relayer on the chain.
 *
 * Nothing is sent to the relayers but GET /status. LIVE_CHAINS and LIVE_REPORT_DIR as in
 * classic.live.js.
 */
import fs from 'node:fs'

import { afterAll, describe, expect, it, vi } from 'vitest'

import networkConfig from '@/networkConfig.js'
import { actions as relayerActions } from '@/store/relayer.js'
import { createWeb3 } from '@/utils/web3.js'

import { publicRpcUrls } from './overrideRpc.js'

vi.mock('@/services/idb.js', () => import('./stubs/idb.js'))
vi.mock('@/store/snark.js', () => import('./stubs/snark.js'))

const CHAINS = [1, 56, 137, 10, 42161, 100, 43114].filter(
  (id) => !process.env.LIVE_CHAINS || process.env.LIVE_CHAINS.split(',').map(Number).includes(id)
)
const report = []

afterAll(() => {
  if (process.env.LIVE_REPORT_DIR) {
    const lines = report.map(
      (r) =>
        `| ${r.chain} | ${r.registered} | ${r.healthy.length} | ${r.healthy.join(', ')} | ${Object.entries(
          r.reasons
        )
          .map(([k, n]) => `${n}× ${k}`)
          .join('; ')} |`
    )
    fs.writeFileSync(
      `${process.env.LIVE_REPORT_DIR}/relayers.md`,
      [
        '| chain | registered for the chain | healthy | healthy relayers (fee) | why the others are skipped |',
        '|---|---|---|---|---|',
        ...lines
      ].join('\n') + '\n'
    )
  }
})

describe('relayers on every chain (live)', () => {
  for (const netId of CHAINS) {
    const config = networkConfig[`netId${netId}`]
    it.concurrent(`${config.networkName} has healthy relayers`, async () => {
      // the withdraw form's own selection (pickRandomRelayer): discovery, status checks and
      // a second, longer try for silent relayers when none answered
      const self = { app: { i18n: { t: (key) => key } } }
      const firstTry = []
      let healthy = []
      const context = {
        rootState: {},
        rootGetters: {
          'metamask/netId': netId,
          'metamask/networkConfig': config,
          'application/hasEnabledLightProxy': Boolean(config['tornado-proxy-light.contract.tornadocash.eth'])
        },
        getters: { ethProvider: createWeb3(publicRpcUrls(1)[0]) },
        commit: (type, payload) => {
          if (type === 'SAVE_VALIDATED_RELAYERS') healthy = payload
        },
        dispatch: async (type, payload) => {
          if (type === 'observeRelayer') {
            const status = await relayerActions.askRelayerStatus.call(self, context, payload.relayer)
            firstTry.push(status)
            return status
          }
          if (type === 'askRelayerStatus') {
            return relayerActions.askRelayerStatus.call(self, context, payload)
          }
        }
      }
      await relayerActions.pickRandomRelayer.call(self, context)
      const reasons = {}
      for (const s of firstTry.filter((s) => !s.isValid)) reasons[s.error] = (reasons[s.error] || 0) + 1
      const registered = firstTry.length
      report.push({
        chain: config.networkName,
        registered,
        healthy: healthy.map((s) => `${s.name} (${s.tornadoServiceFee}%)`),
        reasons
      })
      expect(healthy.length, `no healthy relayer out of ${registered} registered`).toBeGreaterThan(0)
      for (const status of healthy) {
        expect(Number(status.netId)).toBe(netId)
        // some charge 5% (the auto-pick passes over fees above 0.53%), but a fee is a number
        expect(Number(status.tornadoServiceFee)).toBeGreaterThanOrEqual(0)
      }
    })
  }
})
