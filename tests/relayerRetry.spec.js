// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const registered = vi.hoisted(() => ({ list: [] }))
vi.mock('@/services/index.js', async (importOriginal) => ({
  ...(await importOriginal()),
  relayerRegisterService: () => ({ getRelayers: async () => registered.list })
}))

const { actions } = await import('@/store/relayer.js')

const relayer = (name) => ({
  hostname: `${name}.example`,
  ensName: `${name}.eth`,
  relayerAddress: '0x01',
  stakeBalance: '1'
})
const healthy = (name) => ({
  isValid: true,
  name: `${name}.eth`,
  realUrl: `https://${name}.example/`,
  address: '0x01',
  stakeBalance: '1000000000000000000000',
  tornadoServiceFee: 0.4,
  ethPrices: {}
})

/** pickRandomRelayer with first answers `first` and, for second tries, `second`. */
async function pick({ relayers, first, second = {} }) {
  registered.list = relayers
  const commits = []
  const asked = []
  await actions.pickRandomRelayer.call(
    { app: { i18n: { t: (key) => key } } },
    {
      rootGetters: { 'metamask/netId': 100, 'metamask/networkConfig': { ensSubdomainKey: 'gnosis-tornado' } },
      getters: { ethProvider: {} },
      commit: (type, payload) => commits.push([type, payload]),
      dispatch: async (type, payload) => {
        if (type === 'observeRelayer') return first[payload.relayer.ensName]
        if (type === 'askRelayerStatus') {
          asked.push([payload.ensName, payload.timeout])
          return second[payload.ensName]
        }
      }
    }
  )
  const validated = commits.find(([type]) => type === 'SAVE_VALIDATED_RELAYERS')[1]
  return { validated, asked }
}

describe('relayer health check', () => {
  it('gives relayers that did not answer a longer second try when none answered', async () => {
    const { validated, asked } = await pick({
      relayers: [relayer('slow'), relayer('broken')],
      first: {
        'slow.eth': { isValid: false, unreachable: true },
        'broken.eth': { isValid: false, unreachable: false, error: 'schema' }
      },
      second: { 'slow.eth': healthy('slow') }
    })
    expect(asked).toEqual([['slow.eth', 15000]])
    expect(validated.map((s) => s.name)).toEqual(['slow.eth'])
  })

  it('does not wait longer when a relayer already answered', async () => {
    const { validated, asked } = await pick({
      relayers: [relayer('fast'), relayer('slow')],
      first: { 'fast.eth': healthy('fast'), 'slow.eth': { isValid: false, unreachable: true } }
    })
    expect(asked).toEqual([])
    expect(validated.map((s) => s.name)).toEqual(['fast.eth'])
  })
})
