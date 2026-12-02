<template>
  <div class="nova-form" :data-test="`nova_${type}`">
    <div v-if="type === 'withdraw'" class="field">
      <div class="label">Withdraw to</div>
      <div class="nova-choice">
        <label>
          <input v-model="toEthereum" type="radio" :value="false" :disabled="busy" />
          Gnosis Chain (WETH, right away)
        </label>
        <label>
          <input v-model="toEthereum" type="radio" :value="true" :disabled="busy" />
          Ethereum (ETH, via the bridge)
        </label>
      </div>
    </div>

    <div class="field">
      <div class="label">{{ type === 'withdraw' ? 'Recipient address' : 'Recipient' }}</div>
      <o-input
        v-model="recipient"
        :placeholder="
          type === 'withdraw'
            ? '0x… (a fresh address keeps it private)'
            : 'Nova address, or a registered 0x… address'
        "
        :disabled="busy"
        :data-test="`nova_${type}_recipient`"
      />
    </div>

    <div class="field">
      <div class="label">Amount (ETH)</div>
      <o-input
        v-model="amount"
        inputmode="decimal"
        placeholder="0.1"
        :disabled="busy"
        :data-test="`nova_${type}_amount`"
      />
      <p class="nova-muted">
        Shielded balance: {{ balanceEth }} ETH ·
        <a :data-test="`nova_${type}_max`" @click="setMax">Max</a>
      </p>
    </div>

    <div class="field">
      <div class="label">Send through</div>
      <div class="nova-choice">
        <label>
          <input v-model="method" type="radio" value="relayer" :disabled="busy" />
          A relayer (no gas, nothing links to your wallet)
        </label>
        <label>
          <input v-model="method" type="radio" value="wallet" :disabled="busy" />
          My wallet on Gnosis Chain (needs xDAI)
        </label>
      </div>
      <div v-if="method === 'relayer'" class="nova-relayer">
        <select v-model="relayerUrl" :disabled="busy || !relayers.length" :data-test="`nova_${type}_relayer`">
          <option v-for="r in relayers" :key="r.url" :value="r.url">
            {{ r.ensName }} — {{ r.serviceFee.withdrawal }}% withdrawal fee
          </option>
        </select>
        <span v-if="relayersLoading" class="nova-muted"> Looking for relayers…</span>
        <span v-else-if="!relayers.length" class="help is-danger"
          >No Nova relayer is available right now.</span
        >
      </div>
      <p v-if="method === 'wallet'" class="nova-muted">
        Your wallet address appears on Gnosis Chain as the sender. Use a relayer for privacy.
      </p>
    </div>

    <div v-if="quoteText" class="nova-info" :data-test="`nova_${type}_quote`">{{ quoteText }}</div>
    <div v-if="type === 'withdraw' && toEthereum" class="nova-info">
      Withdrawals to Ethereum cross the Gnosis bridge. Once its validators have signed (usually within minutes
      to an hour), complete the withdrawal under "Withdrawals to Ethereum" below. The bridge fee goes to
      whoever completes it, so you get it back when you do.
    </div>

    <o-button
      variant="primary"
      expanded
      :disabled="!canSubmit"
      :loading="busy"
      :data-test="`nova_${type}_button`"
      @click="submit"
      >{{ type === 'withdraw' ? 'Withdraw' : 'Send privately' }}</o-button
    >
    <p v-if="stepText" class="nova-muted nova-step" :data-test="`nova_${type}_step`">{{ stepText }}</p>
    <p v-if="error" class="help is-danger" :data-test="`nova_${type}_error`">{{ error }}</p>
    <p v-if="done" class="help is-success" :data-test="`nova_${type}_done`">
      {{ done.text }}
      <a :href="explorerTx(done.txHash)" target="_blank" rel="noopener noreferrer">{{
        shortHash(done.txHash)
      }}</a>
    </p>
  </div>
</template>

<script>
import { mapActions, mapState } from 'vuex'
import { fromWei, toWei } from 'web3-utils'

import networkConfig from '@/networkConfig.js'

const STEPS = {
  checks: 'Checking the recipient and fees…',
  proving: 'Generating the zero-knowledge proof…',
  simulate: 'Checking the transaction with the pool…',
  network: 'Switching wallet network…',
  confirm: 'Confirm in your wallet…'
}
const RELAYER_STEPS = {
  QUEUED: 'Relayer: queued…',
  ACCEPTED: 'Relayer: accepted…',
  SENT: 'Relayer: transaction sent…',
  MINED: 'Relayer: mined, waiting for confirmation…',
  CONFIRMED: 'Relayer: confirmed'
}

const eth = (wei) =>
  Number(fromWei(wei.toString(), 'ether')).toLocaleString('en-US', { maximumFractionDigits: 8 })

export default {
  name: 'NovaSpend',
  props: {
    type: { type: String, required: true, validator: (v) => ['transfer', 'withdraw'].includes(v) }
  },
  data() {
    return {
      recipient: '',
      amount: '',
      toEthereum: false,
      method: 'relayer',
      relayerUrl: '',
      quote: null,
      quoteError: '',
      error: '',
      done: null
    }
  },
  computed: {
    ...mapState('nova', ['action', 'status', 'balance', 'relayers', 'relayersLoading']),
    busy() {
      return this.action?.type === this.type
    },
    balanceEth() {
      return eth(this.balance)
    },
    amountWei() {
      const value = String(this.amount).trim()
      if (!/^\d*\.?\d+$/.test(value)) {
        return 0n
      }
      try {
        return BigInt(toWei(value, 'ether'))
      } catch {
        return 0n
      }
    },
    canSubmit() {
      return (
        this.amountWei > 0n &&
        this.recipient.trim() &&
        !this.busy &&
        this.status === 'ready' &&
        (this.method === 'wallet' || this.relayers.length > 0)
      )
    },
    stepText() {
      if (!this.busy) {
        return ''
      }
      return this.action.step === 'relayer'
        ? RELAYER_STEPS[this.action.detail] || 'Relayer…'
        : STEPS[this.action.step]
    },
    quoteText() {
      if (this.quoteError) {
        return this.quoteError
      }
      if (!this.quote || !this.amountWei) {
        return ''
      }
      const { fee, l1Fee } = this.quote
      const parts = [`Relayer fee: ${eth(fee)} ETH`]
      if (this.type === 'withdraw' && this.toEthereum) {
        parts.push(`bridge fee: ${eth(l1Fee)} ETH`)
      }
      const receives = this.type === 'withdraw' && this.toEthereum ? this.amountWei - l1Fee : this.amountWei
      parts.push(
        `recipient gets ${eth(receives > 0n ? receives : 0n)} ${this.type === 'withdraw' && !this.toEthereum ? 'WETH' : 'ETH'}`
      )
      parts.push(`total from your balance: ${eth(this.amountWei + fee)} ETH`)
      return parts.join(' · ')
    }
  },
  watch: {
    relayers: {
      immediate: true,
      handler(list) {
        if (list.length && !list.some((r) => r.url === this.relayerUrl)) {
          this.relayerUrl = list[0].url
        }
      }
    },
    amountWei: 'refreshQuote',
    method: 'refreshQuote',
    relayerUrl: 'refreshQuote',
    toEthereum: 'refreshQuote'
  },
  methods: {
    ...mapActions('nova', ['spend', 'maxAmount']),
    async setMax() {
      this.error = ''
      try {
        const max = await this.maxAmount({
          type: this.type,
          method: this.method,
          relayerUrl: this.relayerUrl
        })
        this.amount = max > 0n ? fromWei(max.toString(), 'ether') : ''
        if (max === 0n) {
          this.error = 'Nothing to send after fees'
        }
      } catch (err) {
        this.error = err?.message || String(err)
      }
    },
    shortHash(hash) {
      return `${hash.slice(0, 10)}…${hash.slice(-6)}`
    },
    explorerTx(hash) {
      return networkConfig.netId100.explorerUrl.tx + hash
    },
    async refreshQuote() {
      this.quoteError = ''
      if (!this.amountWei) {
        this.quote = null
        return
      }
      const requested = this.amountWei
      try {
        const quote = await this.$store.dispatch('nova/quote', {
          type: this.type,
          amount: requested,
          toEthereum: this.toEthereum,
          method: this.method,
          relayerUrl: this.relayerUrl
        })
        if (requested === this.amountWei) {
          this.quote = quote
        }
      } catch (err) {
        this.quote = null
        this.quoteError = err.message
      }
    },
    async submit() {
      this.error = ''
      this.done = null
      try {
        const { txHash } = await this.spend({
          type: this.type,
          amount: this.amountWei,
          recipient: this.recipient,
          toEthereum: this.toEthereum,
          method: this.method,
          relayerUrl: this.relayerUrl
        })
        this.done = {
          txHash,
          text:
            this.type === 'transfer'
              ? 'Sent. The recipient sees it after their next sync.'
              : this.toEthereum
                ? 'Withdrawal sent to the bridge. Complete it below once the validators have signed.'
                : 'Withdrawn.'
        }
        this.amount = ''
      } catch (err) {
        this.error = err?.message || `Failed: ${String(err)}`
      }
    }
  }
}
</script>
