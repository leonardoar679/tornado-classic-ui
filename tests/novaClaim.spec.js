// @vitest-environment node
/**
 * Completing Nova withdrawals to Ethereum, checked against a real one: the Nov 13 2026
 * withdrawal (Gnosis tx 0x538a...) that its recipient completed on Ethereum (0xc9d7...).
 * The claim transaction rebuilt here must equal that real one byte for byte.
 */
import { describe, expect, it } from 'vitest'

import { createWeb3 } from '@/utils/web3.js'
import {
  buildClaimTransaction,
  FOREIGN_AMB,
  getClaimStatus,
  getWithdrawalMessage,
  packSignatures
} from '@/services/nova/claim.js'

const WITHDRAWAL_TX = '0x538adadb3580aec952b1a6010c34d9c7bf59aa1bf6c8de1e145ab91d1a0925b9'
const CLAIM_TX = '0xc9d7d06a6735c24db49f2e2fd70dab13f0ff21f8248df2fdc271943fc2a01c44'
const ETH_RPC = 'https://eth.drpc.org'

describe('Nova withdrawal claims (live, read-only)', () => {
  it('rebuilds the real claim transaction exactly', async () => {
    const message = await getWithdrawalMessage(WITHDRAWAL_TX)
    expect(message.messageId).toMatch(/^0x[0-9a-f]{64}$/)
    // 0.08089... ETH withdrawn minus the 0.0085 ETH bridge fee, to the address that claimed it
    expect(BigInt(message.amount)).toBe(80892394706976783n - 8500000000000000n)
    expect(message.recipient).toBe('0xA01721d6C0b651f8C748D42EceD9a403404Ba068')

    const tx = await buildClaimTransaction(message)
    const eth = createWeb3(ETH_RPC)
    const real = await eth.eth.getTransaction(CLAIM_TX)

    expect(tx.to).toBe(FOREIGN_AMB)
    expect(real.to.toLowerCase()).toBe(FOREIGN_AMB.toLowerCase())
    expect(tx.data.toLowerCase()).toBe(real.input.toLowerCase())

    expect(await getClaimStatus(message, eth)).toBe('claimed')
  }, 120000)

  it('rejects hashes that are not Nova withdrawals to Ethereum', async () => {
    await expect(getWithdrawalMessage('0x1234')).rejects.toThrow(/transaction hash/)
    // the claim transaction itself is an Ethereum tx, unknown on Gnosis
    await expect(getWithdrawalMessage(CLAIM_TX)).rejects.toThrow(/not on Gnosis/)
  }, 60000)

  it('packs signatures as count | v | r | s', () => {
    const sig = (n) => '0x' + n.repeat(64) + n.repeat(64) + (n === 'a' ? '1b' : '1c')
    const packed = packSignatures([sig('a'), sig('b')])
    expect(packed).toBe('0x02' + '1b1c' + 'a'.repeat(64) + 'b'.repeat(64) + 'a'.repeat(64) + 'b'.repeat(64))
  })
})
