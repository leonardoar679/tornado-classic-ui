import { afterEach, describe, expect, it, vi } from 'vitest'

import { getApiKey } from '@/services/graph.js'

afterEach(() => {
  vi.unstubAllEnvs()
  window.localStorage.removeItem('graphApiKey')
})

describe('The Graph API key', () => {
  it('uses the shared upstream keys when nothing is configured', () => {
    vi.stubEnv('GRAPH_API_KEY', '')
    expect(getApiKey(1)).toBe('8b164501e1862078eff5fb9dda136c6c')
    expect(getApiKey(56)).toBe('30503850823438e04497429381e416f7')
  })

  it("uses the deployment's GRAPH_API_KEY for every chain", () => {
    vi.stubEnv('GRAPH_API_KEY', 'deployment-key')
    for (const chainId of [1, 10, 56, 100, 137, 42161, 43114, 88888888]) {
      expect(getApiKey(chainId)).toBe('deployment-key')
    }
  })

  it('prefers a key saved in the browser', () => {
    vi.stubEnv('GRAPH_API_KEY', 'deployment-key')
    window.localStorage.setItem('graphApiKey', 'browser-key')
    expect(getApiKey(137)).toBe('browser-key')
  })
})
