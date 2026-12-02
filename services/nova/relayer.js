/**
 * Tornado Nova relayers (tornadocash/tornado-pool-relayer): registered in the Tornado relayer
 * registry with a `gnosis-nova` ENS text record. A relayer submits transact() on Gnosis and is
 * paid `fee` from the pool, so the user needs no xDAI and links no address.
 *
 * API: GET /status -> { health, version, chainId, serviceFee: { transfer (wei), withdrawal (%) },
 * rewardAddress }; POST /transaction with body { body: JSON.stringify({ args, extData }) } ->
 * job id; GET /job/:id -> { status, txHash, failedReason, ... }.
 * The relayer refuses a fee below gasPrice(Gnosis) x 2,000,000 converted to ETH plus its
 * service fee (transfer: flat; withdrawal: % of the amount).
 */
import { relayerRegisterService } from '@/services/registry/index.js'

import { NOVA_CHAIN_ID } from './constants.js'

export const RELAYER_GAS_LIMIT = 2000000n
// xDAI is priced in ETH with a deliberately high rate (1 ETH = 500 xDAI): the Gnosis gas part
// of the fee is tiny (~0.004 xDAI), so overpaying it costs nothing and avoids refusals
const ETH_PER_XDAI_WEI = 10n ** 18n / 500n
const FEE_MARGIN_PERCENT = 150n
const STATUS_TIMEOUT_MS = 10000

const relayerUrl = (hostname) =>
  (hostname.startsWith('http') ? hostname : `https://${hostname}`).replace(/\/+$/, '')

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(options.timeout || STATUS_TIMEOUT_MS)
  })
  const text = await response.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  if (!response.ok) {
    throw new Error(data?.error || `Relayer answered HTTP ${response.status}`)
  }
  return data
}

/** Healthy Nova relayers on Gnosis Chain, cheapest withdrawal fee first. */
export async function getNovaRelayers(ethWeb3) {
  const registered = await relayerRegisterService(ethWeb3).getRelayers('gnosis-nova')
  const checked = await Promise.all(
    registered.map(async (relayer) => {
      const url = relayerUrl(relayer.hostname)
      try {
        const status = await fetchJson(`${url}/status`)
        const ok =
          status?.health?.status === true &&
          Number(status.chainId) === NOVA_CHAIN_ID &&
          /^0x[0-9a-fA-F]{40}$/.test(status.rewardAddress || '') &&
          status.serviceFee &&
          Number.isFinite(Number(status.serviceFee.withdrawal))
        if (!ok) {
          return null
        }
        return {
          ensName: relayer.ensName,
          url,
          version: status.version,
          rewardAddress: status.rewardAddress,
          serviceFee: {
            transfer: BigInt(status.serviceFee.transfer || 0),
            withdrawal: Number(status.serviceFee.withdrawal)
          }
        }
      } catch {
        return null
      }
    })
  )
  return checked.filter(Boolean).sort((a, b) => a.serviceFee.withdrawal - b.serviceFee.withdrawal)
}

/**
 * Fee to offer `relayer` for a transfer or a withdrawal of `amount` wei.
 * @param {bigint} gasPrice current Gnosis gas price (wei of xDAI)
 */
export function getRelayerFee({ relayer, type, amount, gasPrice }) {
  const gasCost = (BigInt(gasPrice) * RELAYER_GAS_LIMIT * ETH_PER_XDAI_WEI) / 10n ** 18n
  // the service fee is the relayer's own published number: pay it exactly (rounded up);
  // only the gas part, which moves with Gnosis gas prices, gets a margin
  const service =
    type === 'withdraw'
      ? (BigInt(amount) * BigInt(Math.round(Number(relayer.serviceFee.withdrawal) * 1e6)) + 99999999n) /
        100000000n
      : BigInt(relayer.serviceFee.transfer)
  return (gasCost * FEE_MARGIN_PERCENT) / 100n + service
}

const toHex32 = (value) => '0x' + BigInt(value).toString(16).padStart(64, '0')

/** The relayer's validator format: extAmount as 0x + 64 hex, or -0x + 63 hex when negative. */
export function serializeTransaction({ args, extData }) {
  const extAmount = BigInt(extData.extAmount)
  return {
    args,
    extData: {
      recipient: extData.recipient,
      extAmount: extAmount < 0n ? '-0x' + (-extAmount).toString(16).padStart(63, '0') : toHex32(extAmount),
      relayer: extData.relayer,
      fee: toHex32(extData.fee),
      encryptedOutput1: extData.encryptedOutput1,
      encryptedOutput2: extData.encryptedOutput2,
      isL1Withdrawal: extData.isL1Withdrawal,
      l1Fee: toHex32(extData.l1Fee)
    }
  }
}

/**
 * Submits to the relayer and waits for the transaction.
 * @param {(status: string) => void} [onStatus]
 * @returns {Promise<string>} transaction hash on Gnosis Chain
 */
export async function relayTransaction({ relayer, args, extData, onStatus, timeoutMs = 10 * 60000 }) {
  const jobId = await fetchJson(`${relayer.url}/transaction`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: JSON.stringify(serializeTransaction({ args, extData })) }),
    timeout: 30000
  })
  if (typeof jobId !== 'string' || !jobId) {
    throw new Error('The relayer did not accept the transaction')
  }

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    let job
    try {
      job = await fetchJson(`${relayer.url}/job/${jobId}`)
    } catch {
      continue
    }
    onStatus?.(job.status)
    if (job.status === 'CONFIRMED' && job.txHash) {
      return job.txHash
    }
    if (job.status === 'FAILED') {
      throw new Error(job.failedReason || 'The relayer could not send the transaction')
    }
  }
  throw new Error(
    `No confirmation from the relayer in time (job ${jobId}); check your balance before retrying`
  )
}
