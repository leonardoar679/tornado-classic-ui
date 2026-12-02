<template>
  <div class="nova-form" data-test="nova_deposit">
    <div class="field">
      <div class="label">{{ $t('nova.deposit.from') }}</div>
      <div class="nova-choice">
        <label>
          <input v-model="source" type="radio" value="ethereum" :disabled="busy" />
          {{ $t('nova.deposit.fromEthereum') }}
        </label>
        <label>
          <input v-model="source" type="radio" value="gnosis" :disabled="busy" />
          {{ $t('nova.deposit.fromGnosis') }}
        </label>
      </div>
    </div>

    <div class="field">
      <div class="label">{{ $t('nova.deposit.amount') }}</div>
      <o-input
        v-model="amount"
        type="text"
        inputmode="decimal"
        placeholder="0.1"
        :disabled="busy"
        data-test="nova_deposit_amount"
      />
      <p class="nova-muted">{{ $t('nova.deposit.limit') }}</p>
    </div>

    <label v-if="source === 'ethereum'" class="nova-check">
      <input v-model="register" type="checkbox" :disabled="busy" />
      {{ $t('nova.deposit.register') }}
    </label>

    <div class="nova-info">
      {{ $t(source === 'ethereum' ? 'nova.deposit.infoEthereum' : 'nova.deposit.infoGnosis') }}
    </div>

    <o-button
      variant="primary"
      expanded
      :disabled="!canSubmit"
      :loading="busy"
      data-test="nova_deposit_button"
      @click="submit"
      >{{ $t('nova.deposit.button') }}</o-button
    >
    <p v-if="stepText" class="nova-muted nova-step" data-test="nova_deposit_step">{{ stepText }}</p>
    <p v-if="error" class="help is-danger" data-test="nova_deposit_error">{{ error }}</p>
    <p v-if="pendingDeposit" class="help is-info" data-test="nova_deposit_pending">
      {{ $t('nova.deposit.pending', { amount: pendingEth, tx: shortHash(pendingDeposit.txHash) }) }}
    </p>
  </div>
</template>

<script>
import { mapActions, mapState } from 'vuex'
import { fromWei, toWei } from 'web3-utils'

const STEPS = {
  network: 'nova.deposit.stepNetwork',
  checks: 'nova.deposit.stepChecks',
  approve: 'nova.deposit.stepApprove',
  proving: 'nova.deposit.stepProving',
  confirm: 'nova.deposit.stepConfirm'
}

export default {
  name: 'NovaDeposit',
  data() {
    return { source: 'ethereum', amount: '', register: false, error: '' }
  },
  computed: {
    ...mapState('nova', ['action', 'pendingDeposit', 'status']),
    busy() {
      return this.action?.type === 'deposit'
    },
    amountWei() {
      try {
        const value = String(this.amount).trim()
        if (!/^\d*\.?\d+$/.test(value)) {
          return 0n
        }
        return BigInt(toWei(value, 'ether'))
      } catch {
        return 0n
      }
    },
    canSubmit() {
      return this.amountWei > 0n && !this.busy && this.status === 'ready'
    },
    stepText() {
      return this.busy && STEPS[this.action.step] ? this.$t(STEPS[this.action.step]) : ''
    },
    pendingEth() {
      return this.pendingDeposit ? fromWei(this.pendingDeposit.amount, 'ether') : ''
    }
  },
  methods: {
    ...mapActions('nova', ['deposit']),
    shortHash(hash) {
      return `${hash.slice(0, 10)}…${hash.slice(-6)}`
    },
    async submit() {
      this.error = ''
      try {
        await this.deposit({ amount: this.amountWei, source: this.source, register: this.register })
        this.amount = ''
      } catch (err) {
        this.error = err?.message || `Deposit failed: ${String(err)}`
      }
    }
  }
}
</script>
