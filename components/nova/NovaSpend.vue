<template>
  <div class="nova-form" :data-test="`nova_${type}`">
    <div v-if="type === 'withdraw'" class="field">
      <div class="label">{{ $t('nova.spend.withdrawTo') }}</div>
      <div class="nova-choice">
        <label>
          <input v-model="toEthereum" type="radio" :value="false" :disabled="busy" />
          {{ $t('nova.spend.toGnosis') }}
        </label>
        <label>
          <input v-model="toEthereum" type="radio" :value="true" :disabled="busy" />
          {{ $t('nova.spend.toEthereum') }}
        </label>
      </div>
    </div>

    <div class="field">
      <div class="label">
        {{ $t(type === 'withdraw' ? 'nova.spend.recipientAddress' : 'nova.spend.recipient') }}
      </div>
      <o-input
        v-model="recipient"
        :placeholder="
          $t(type === 'withdraw' ? 'nova.spend.placeholderWithdraw' : 'nova.spend.placeholderTransfer')
        "
        :disabled="busy"
        :data-test="`nova_${type}_recipient`"
      />
    </div>

    <div class="field">
      <div class="label">{{ $t('nova.spend.amount') }}</div>
      <o-input
        v-model="amount"
        inputmode="decimal"
        placeholder="0.1"
        :disabled="busy"
        :data-test="`nova_${type}_amount`"
      />
      <p class="nova-muted">
        {{ $t('nova.spend.balance', { amount: balanceEth }) }} ·
        <a :data-test="`nova_${type}_max`" @click="setMax">{{ $t('nova.spend.max') }}</a>
      </p>
    </div>

    <div class="field">
      <div class="label">{{ $t('nova.spend.sendThrough') }}</div>
      <div class="nova-choice">
        <label>
          <input v-model="method" type="radio" value="relayer" :disabled="busy" />
          {{ $t('nova.spend.viaRelayer') }}
        </label>
        <label>
          <input v-model="method" type="radio" value="wallet" :disabled="busy" />
          {{ $t('nova.spend.viaWallet') }}
        </label>
      </div>
      <div v-if="method === 'relayer'" class="nova-relayer">
        <select v-model="relayerUrl" :disabled="busy || !relayers.length" :data-test="`nova_${type}_relayer`">
          <option v-for="r in relayers" :key="r.url" :value="r.url">
            {{ $t('nova.spend.relayerOption', { name: r.ensName, fee: r.serviceFee.withdrawal }) }}
          </option>
        </select>
        <span v-if="relayersLoading" class="nova-muted"> {{ $t('nova.spend.relayersLoading') }}</span>
        <span v-else-if="!relayers.length" class="help is-danger">{{ $t('nova.spend.noRelayer') }}</span>
      </div>
      <p v-if="method === 'wallet'" class="nova-muted">{{ $t('nova.spend.walletNote') }}</p>
    </div>

    <div v-if="quoteText" class="nova-info" :data-test="`nova_${type}_quote`">{{ quoteText }}</div>
    <div v-if="type === 'withdraw' && toEthereum" class="nova-info">{{ $t('nova.spend.l1Info') }}</div>

    <o-button
      variant="primary"
      expanded
      :disabled="!canSubmit"
      :loading="busy"
      :data-test="`nova_${type}_button`"
      @click="submit"
      >{{ $t(type === 'withdraw' ? 'nova.spend.withdrawButton' : 'nova.spend.transferButton') }}</o-button
    >
    <p v-if="stepText" class="nova-muted nova-step" :data-test="`nova_${type}_step`">{{ stepText }}</p>
    <p v-if="error" class="help is-danger" :data-test="`nova_${type}_error`">{{ error }}</p>
    <p v-if="done" class="help is-success" :data-test="`nova_${type}_done`">
      {{ $t(done.text) }}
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
  checks: 'nova.spend.stepChecks',
  proving: 'nova.spend.stepProving',
  simulate: 'nova.spend.stepSimulate',
  network: 'nova.spend.stepNetwork',
  confirm: 'nova.spend.stepConfirm'
}
const RELAYER_STEPS = {
  QUEUED: 'nova.spend.relayerQueued',
  ACCEPTED: 'nova.spend.relayerAccepted',
  SENT: 'nova.spend.relayerSent',
  MINED: 'nova.spend.relayerMined',
  CONFIRMED: 'nova.spend.relayerConfirmed'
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
      const key =
        this.action.step === 'relayer'
          ? RELAYER_STEPS[this.action.detail] || 'nova.spend.relayerWorking'
          : STEPS[this.action.step]
      return key ? this.$t(key) : ''
    },
    quoteText() {
      if (this.quoteError) {
        return this.quoteError
      }
      if (!this.quote || !this.amountWei) {
        return ''
      }
      const { fee, l1Fee } = this.quote
      const parts = [this.$t('nova.spend.quoteRelayerFee', { amount: eth(fee) })]
      if (this.type === 'withdraw' && this.toEthereum) {
        parts.push(this.$t('nova.spend.quoteBridgeFee', { amount: eth(l1Fee) }))
      }
      const receives = this.type === 'withdraw' && this.toEthereum ? this.amountWei - l1Fee : this.amountWei
      parts.push(
        this.$t('nova.spend.quoteReceives', {
          amount: eth(receives > 0n ? receives : 0n),
          symbol: this.type === 'withdraw' && !this.toEthereum ? 'WETH' : 'ETH'
        })
      )
      parts.push(this.$t('nova.spend.quoteTotal', { amount: eth(this.amountWei + fee) }))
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
          this.error = this.$t('nova.spend.nothingAfterFees')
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
          // a translation key, so the message follows a language switch
          text:
            this.type === 'transfer'
              ? 'nova.spend.doneTransfer'
              : this.toEthereum
                ? 'nova.spend.doneWithdrawEthereum'
                : 'nova.spend.doneWithdrawGnosis'
        }
        this.amount = ''
      } catch (err) {
        this.error = err?.message || `Failed: ${String(err)}`
      }
    }
  }
}
</script>
