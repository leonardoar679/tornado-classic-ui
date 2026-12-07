// @vitest-environment node
import { describe, expect, it } from 'vitest'

import application from '@/store/application.js'
import networkConfig from '@/networkConfig.js'

const { loadAllNotesData, updateLastIndex } = application.actions

const poolsOf = (netId) =>
  Object.entries(networkConfig[`netId${netId}`].tokens).flatMap(([currency, { instanceAddress }]) =>
    Object.keys(instanceAddress)
      .filter((amount) => instanceAddress[amount])
      .map((amount) => `${netId}:${currency}:${amount}`)
  )

/** loadAllNotesData with a store where the wallet moves to `to` after `after` lookups. */
async function run({ from, to, after }) {
  const rootState = { metamask: { netId: from } }
  const looked = []
  const context = {
    rootState,
    dispatch: async (type, payload) => {
      if (type === 'loadAllNotesData') {
        return loadAllNotesData(context)
      }
      if (type === 'updateLastIndex') {
        looked.push(`${payload.netId}:${payload.currency}:${payload.amount}`)
        if (looked.length === after) {
          rootState.metamask.netId = to
        }
      }
    }
  }
  await loadAllNotesData(context)
  return looked
}

describe('pool counts at startup follow the chain on screen', () => {
  it('looks up every pool of the chain', async () => {
    expect(await run({ from: 1, to: 1, after: Infinity })).toEqual(poolsOf(1))
  }, 30000)

  it('switches to the new chain when the wallet moves mid-way, never mixing the two', async () => {
    const looked = await run({ from: 1, to: 56, after: 3 })
    expect(looked).toEqual([...poolsOf(1).slice(0, 3), ...poolsOf(56)])
  }, 30000)

  it('keeps no count that arrives after the chain changed', async () => {
    const rootState = { metamask: { netId: 1 } }
    const commits = []
    const context = {
      rootState,
      commit: (type, payload) => commits.push([type, payload]),
      dispatch: async () => {
        rootState.metamask.netId = 42161 // switched while this lookup ran
        return { nextDepositIndex: '78000', anonymitySet: '78000' }
      }
    }
    await updateLastIndex(context, { currency: 'eth', amount: '0.1', netId: 1 })
    expect(commits).toEqual([])

    rootState.metamask.netId = 1
    context.dispatch = async () => ({ nextDepositIndex: '78000', anonymitySet: '78000' })
    await updateLastIndex(context, { currency: 'eth', amount: '0.1', netId: 1 })
    expect(commits).toHaveLength(1)
  })
})
