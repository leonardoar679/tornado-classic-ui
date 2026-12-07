/**
 * Missing leaves in a pool's deposit events, as the block ranges to read them from.
 *
 * Deposits are numbered without gaps, so a missing leaf index means a missing event, and it
 * was mined between the blocks of its neighbours. The Graph can miss events (its BSC
 * subgraph lacks deposits from blocks ~53.09M-53.16M), and one missing leaf makes every
 * proof from that pool impossible, so callers re-read these ranges from an RPC.
 *
 * No imports: also used by scripts/updateEventsFromGraph.js outside the app.
 * @param {{ leafIndex: number|string, blockNumber: number|string }[]} events sorted by leafIndex
 * @returns {{ fromIndex: number, toIndex: number, fromBlock: number, toBlock: number }[]}
 */
export function findDepositGaps(events, { deployedBlock = 0 } = {}) {
  const gaps = []
  let previous = null
  for (const event of events) {
    const index = Number(event.leafIndex)
    const expected = previous ? Number(previous.leafIndex) + 1 : 0
    if (index > expected) {
      gaps.push({
        fromIndex: expected,
        toIndex: index - 1,
        fromBlock: previous ? Number(previous.blockNumber) : Number(deployedBlock),
        toBlock: Number(event.blockNumber)
      })
    }
    if (!previous || index > Number(previous.leafIndex)) {
      previous = event
    }
  }
  return gaps
}
