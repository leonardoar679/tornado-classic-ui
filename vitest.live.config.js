/**
 * Live checks against the real chains (tests/live): slow, network-bound, and nothing is ever
 * broadcast. Run with `npm run test:live` (one file: `npm run test:live -- classic`); they are
 * not part of `npm test`.
 */
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Node resolves host names on its small libuv pool (4 threads): a few dead relayer domains
// whose lookups hang would starve the healthy ones (browsers resolve differently). The test
// workers are forked processes, so they start with the bigger pool.
process.env.UV_THREADPOOL_SIZE ||= '64'
// BNB pools build 100k-leaf trees from ~30 MB caches, several times per pool
process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, '--max-old-space-size=8192'].filter(Boolean).join(' ')

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/live/**/*.live.js'],
    setupFiles: ['tests/setup/globals.js'],
    testTimeout: 3600000,
    hookTimeout: 600000
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('.', import.meta.url)),
      '~': fileURLToPath(new URL('.', import.meta.url))
    }
  }
})
