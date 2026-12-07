/**
 * Relayers on every chain, found and health-checked the way the withdraw form does it: the
 * app's registry discovery (staked relayers with an ENS record for the chain), then its
 * status check (reachable, same chain, valid status, reward address, version). A withdrawal
 * through a relayer needs at least one healthy relayer on the chain.
 *
 * Nothing is sent to the relayers but GET /status. LIVE_CHAINS and LIVE_REPORT_DIR as in
 * classic.live.js.
 */
import fs from 'node:fs'

import { afterAll, describe, expect, it, vi } from 'vitest'

import networkConfig from '@/networkConfig.js'
import { relayerRegisterService } from '@/services/index.js'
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

// one discovery of the registered relayers (mainnet registry) shared by every chain
let registry
const getRegistry = () => (registry ||= relayerRegisterService(createWeb3(publicRpcUrls(1)[0])))

describe('relayers on every chain (live)', () => {
  for (const netId of CHAINS) {
    const config = networkConfig[`netId${netId}`]
    it.concurrent(`${config.networkName} has healthy relayers`, async () => {
      const registered = await getRegistry().getRelayers(config.ensSubdomainKey)
      const context = {
        rootState: {},
        dispatch: async () => {},
        rootGetters: {
          'metamask/netId': netId,
          'application/hasEnabledLightProxy': Boolean(config['tornado-proxy-light.contract.tornadocash.eth'])
        }
      }
      const self = { app: { i18n: { t: (key) => key } } }
      const statuses = await Promise.all(
        registered.map((relayer) => relayerActions.askRelayerStatus.call(self, context, relayer))
      )
      const healthy = statuses.filter((s) => s.isValid)
      const reasons = {}
      for (const s of statuses.filter((s) => !s.isValid)) reasons[s.error] = (reasons[s.error] || 0) + 1
      report.push({
        chain: config.networkName,
        registered: registered.length,
        healthy: healthy.map((s) => `${s.name} (${s.tornadoServiceFee}%)`),
        reasons
      })
      expect(healthy.length, `no healthy relayer out of ${registered.length} registered`).toBeGreaterThan(0)
      for (const status of healthy) {
        expect(Number(status.netId)).toBe(netId)
        // some charge 5% (the auto-pick passes over fees above 0.53%), but a fee is a number
        expect(Number(status.tornadoServiceFee)).toBeGreaterThanOrEqual(0)
      }
    })
  }
})
