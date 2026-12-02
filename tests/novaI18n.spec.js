// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'

import messages from '@/langs/index.js'

const ROOT = resolve(__dirname, '..')
const SOURCES = [
  'pages/nova.vue',
  ...readdirSync(resolve(ROOT, 'components/nova')).map((f) => `components/nova/${f}`)
]
const NOTICES = [
  'novaTransferring',
  'novaTransferred',
  'novaClaiming',
  'novaClaimed',
  'novaRegistering',
  'novaRegistered'
]

function flatten(obj, prefix = '') {
  return Object.entries(obj).flatMap(([k, v]) =>
    typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]]
  )
}
const placeholders = (msg) => [...msg.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

const english = Object.fromEntries(flatten({ nova: messages.en.nova }))

describe('Nova translations', () => {
  it('has every key the Nova page uses', () => {
    const used = new Set()
    for (const file of SOURCES) {
      for (const [key] of readFileSync(resolve(ROOT, file), 'utf8').matchAll(
        /nova\.(page|account|deposit|spend|claims)\.\w+/g
      )) {
        used.add(key)
      }
    }
    expect(used.size).toBeGreaterThan(80)
    expect([...used].filter((key) => !(key in english))).toEqual([])
  })

  it.each(Object.keys(messages))(
    '%s has the same keys and placeholders as English, and renders them',
    (locale) => {
      const own = Object.fromEntries(flatten({ nova: messages[locale].nova || {} }))
      expect(Object.keys(own).sort()).toEqual(Object.keys(english).sort())
      for (const key of NOTICES) {
        expect(typeof messages[locale][key], key).toBe('string')
        own[key] = messages[locale][key]
      }

      const i18n = createI18n({ legacy: false, locale, messages: { [locale]: messages[locale] } })
      const params = {
        count: 3,
        block: 123,
        address: '0xab…cd',
        amount: '1.5',
        tx: '0x12…34',
        name: 'r.eth',
        fee: '0.5',
        symbol: 'ETH',
        value: '1 ETH'
      }
      for (const [key, msg] of Object.entries(own)) {
        const reference = english[key] ?? messages.en[key]
        expect(placeholders(msg), `${locale} ${key}`).toEqual(placeholders(reference))
        // vue-i18n syntax characters would garble the text (linked messages, plurals)
        expect(msg, `${locale} ${key}`).not.toMatch(/[@|$]/)
        expect(i18n.global.t(key, params), `${locale} ${key}`).toBe(
          msg.replace(/\{(\w+)\}/g, (_, p) => String(params[p]))
        )
      }
    }
  )
})
