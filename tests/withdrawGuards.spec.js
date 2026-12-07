// @vitest-environment node
import { describe, expect, it } from 'vitest'

import application from '@/store/application.js'
import { actions as relayerActions } from '@/store/relayer.js'

const self = { app: { i18n: { t: (key) => key } } }

describe('withdrawing a note without a proof', () => {
  // a stale second confirmation carried an empty note: parseNote('') threw
  // "Cannot read properties of undefined (reading 'slice')"
  it('through a relayer: a clear error, nothing sent', async () => {
    const context = {
      state: {},
      commit: () => {},
      dispatch: async () => {},
      rootState: { application: { notes: {} } }
    }
    await expect(relayerActions.relayTornadoWithdraw.call(self, context, { note: '' })).rejects.toThrow(
      'internalError'
    )
    await expect(
      relayerActions.relayTornadoWithdraw.call(self, context, {
        note: 'tornado-eth-0.1-1-0x' + '1'.repeat(124)
      })
    ).rejects.toThrow('internalError')
  })

  it('from the wallet: a clear error, nothing sent', async () => {
    const sent = []
    const context = {
      state: { notes: {} },
      rootState: { metamask: {} },
      getters: {},
      dispatch: async (type) => sent.push(type)
    }
    await expect(application.actions.withdraw.call(self, context, { note: '' })).rejects.toThrow(
      'internalError'
    )
    expect(sent).toEqual([])
  })
})
