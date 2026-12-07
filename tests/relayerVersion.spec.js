// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { isSupportedRelayerVersion } from '@/utils/index.js'

describe('relayer software versions the withdraw form accepts', () => {
  it('accepts later minor releases (relayers on BSC and Polygon run 5.2.x)', () => {
    expect(isSupportedRelayerVersion('5.2.2', { lightProxy: true })).toBe(true)
    expect(isSupportedRelayerVersion('5.2.1', { lightProxy: true })).toBe(true)
    expect(isSupportedRelayerVersion('5.1.0', { lightProxy: true })).toBe(true)
    expect(isSupportedRelayerVersion('4.1.6', { lightProxy: false })).toBe(true)
  })

  it('keeps the minimum patch of the first release line', () => {
    expect(isSupportedRelayerVersion('5.0.4', { lightProxy: true })).toBe(true)
    expect(isSupportedRelayerVersion('5.0.3', { lightProxy: true })).toBe(false)
    expect(isSupportedRelayerVersion('4.0.4', { lightProxy: false })).toBe(true)
    expect(isSupportedRelayerVersion('4.0.1', { lightProxy: false })).toBe(false)
    expect(isSupportedRelayerVersion('5.0.0', { lightProxy: true })).toBe(true)
  })

  it('requires the release line of the chain (4 with the router, 5 with the light proxy)', () => {
    expect(isSupportedRelayerVersion('5.2.2', { lightProxy: false })).toBe(false)
    expect(isSupportedRelayerVersion('4.1.6', { lightProxy: true })).toBe(false)
  })

  it('takes prereleases of the first line from beta 11', () => {
    expect(isSupportedRelayerVersion('5.0.0-beta.11', { lightProxy: true })).toBe(true)
    expect(isSupportedRelayerVersion('5.0.0-beta.10', { lightProxy: true })).toBe(false)
  })

  it('rejects versions it cannot read', () => {
    expect(isSupportedRelayerVersion(undefined, { lightProxy: true })).toBe(false)
    expect(isSupportedRelayerVersion('latest', { lightProxy: true })).toBe(false)
  })
})
