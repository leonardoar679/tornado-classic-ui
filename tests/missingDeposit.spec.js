// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'

import messages from '@/langs/index.js'
import application from '@/store/application.js'

const { checkRoot, incompleteDepositsMessage, missingDepositMessage } = application.actions

const i18n = createI18n({ legacy: false, locale: 'en', messages })
const self = { app: { i18n: { t: (key, values) => i18n.global.t(key, values) } } }
const note = { currency: 'eth', amount: '0.1', netId: 1 }

/** A store whose sync returns `loaded` deposits and whose contract counts `total`. */
function context({ loaded, total, syncFails = false }) {
  const ctx = {
    dispatch: async (type, payload) => {
      if (type === 'updateEvents') {
        return syncFails
          ? null
          : { events: Array.from({ length: loaded }, (_, leafIndex) => ({ leafIndex })) }
      }
      if (type === 'getLastDepositIndex') {
        return { nextDepositIndex: total == null ? null : String(total) }
      }
      if (type === 'incompleteDepositsMessage') {
        return incompleteDepositsMessage.call(self, ctx, payload)
      }
    }
  }
  return ctx
}

describe('a deposit that was not found', () => {
  it('says the deposits did not all load when the sync came up short (indexer down or behind)', async () => {
    const message = await missingDepositMessage.call(self, context({ loaded: 78000, total: 78483 }), note)
    expect(message).toMatch(/^Only 78000 of this pool's 78483 deposits could be loaded/)
    expect(message).toMatch(/doesn't mean the note is invalid/)
  })

  it('counts a failed sync as nothing loaded', async () => {
    const message = await missingDepositMessage.call(self, context({ syncFails: true, total: 950 }), note)
    expect(message).toMatch(/^Only 0 of this pool's 950 deposits/)
  })

  it('says the note has no deposit only when every deposit loaded', async () => {
    expect(await missingDepositMessage.call(self, context({ loaded: 950, total: 950 }), note)).toBe(
      messages.en.thereIsNoRelatedDeposit
    )
  })

  it('falls back to "no related deposit" when the contract count is unavailable', async () => {
    expect(await missingDepositMessage.call(self, context({ loaded: 10, total: null }), note)).toBe(
      messages.en.thereIsNoRelatedDeposit
    )
  })
})

describe('a root the contract does not know', () => {
  const instance = (known) => ({
    instanceContract: () => ({ methods: { isKnownRoot: () => ({ call: async () => known }) } })
  })

  it('is explained as an incomplete deposit list when deposits are missing', async () => {
    const ctx = { ...context({ total: 3216 }), getters: instance(false) }
    const error = await checkRoot
      .call(self, ctx, { root: '0x01', parsedNote: note, loaded: 3000 })
      .catch((e) => e)
    expect(error.message).toMatch(/^Only 3000 of this pool's 3216 deposits/)
    expect(error.expected).toBe(true)
  })

  it('stays "Invalid Root" when every deposit loaded', async () => {
    const ctx = { ...context({ total: 3216 }), getters: instance(false) }
    const error = await checkRoot
      .call(self, ctx, { root: '0x01', parsedNote: note, loaded: 3216 })
      .catch((e) => e)
    expect(error.message).toBe(messages.en.invalidRoot)
  })

  it('passes a known root', async () => {
    const ctx = { ...context({ total: 3216 }), getters: instance(true) }
    await expect(
      checkRoot.call(self, ctx, { root: '0x01', parsedNote: note, loaded: 3216 })
    ).resolves.toBeUndefined()
  })
})

describe('the message in every language', () => {
  it.each(Object.keys(messages))('%s fills in both numbers', (locale) => {
    const t = createI18n({ legacy: false, locale, messages }).global.t
    const text = t('depositsNotFullyLoaded', { loaded: 12345, total: 67890 })
    expect(text).toContain('12345')
    expect(text).toContain('67890')
    expect(text).not.toMatch(/[{}]/)
  })
})
