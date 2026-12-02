<template>
  <div class="nova-form" data-test="nova_deposit">
    <div class="field">
      <div class="label">Deposit from</div>
      <div class="nova-choice">
        <label>
          <input v-model="source" type="radio" value="ethereum" :disabled="busy" />
          ETH on Ethereum
        </label>
        <label>
          <input v-model="source" type="radio" value="gnosis" :disabled="busy" />
          WETH on Gnosis Chain
        </label>
      </div>
    </div>

    <div class="field">
      <div class="label">Amount (ETH)</div>
      <o-input
        v-model="amount"
        type="text"
        inputmode="decimal"
        placeholder="0.1"
        :disabled="busy"
        data-test="nova_deposit_amount"
      />
      <p class="nova-muted">Up to 10 ETH per deposit (pool limit).</p>
    </div>

    <label v-if="source === 'ethereum'" class="nova-check">
      <input v-model="register" type="checkbox" :disabled="busy" />
      Also register this wallet address with my Nova address, so others can send to it. This publicly links
      the two.
    </label>

    <div class="nova-info">
      <template v-if="source === 'ethereum'">
        Your ETH crosses the Gnosis bridge to the pool, usually within 10–30 minutes; your balance updates
        when it arrives. The proof is checked by the pool before anything is sent. If the bridged transaction
        still failed on arrival, the pool would send the funds to the Tornado multisig rather than back to
        you.
      </template>
      <template v-else>
        Needs WETH and some xDAI for gas on Gnosis Chain, and a wallet RPC for Gnosis that does not block
        Tornado Nova. Your balance updates right after the transaction.
      </template>
    </div>

    <o-button
      variant="primary"
      expanded
      :disabled="!canSubmit"
      :loading="busy"
      data-test="nova_deposit_button"
      @click="submit"
      >Deposit</o-button
    >
    <p v-if="stepText" class="nova-muted nova-step" data-test="nova_deposit_step">{{ stepText }}</p>
    <p v-if="error" class="help is-danger" data-test="nova_deposit_error">{{ error }}</p>
    <p v-if="pendingDeposit" class="help is-info" data-test="nova_deposit_pending">
      Bridging {{ pendingEth }} ETH (tx {{ shortHash(pendingDeposit.txHash) }}). Checking every minute; your
      balance updates when it arrives on Gnosis Chain.
    </p>
  </div>
</template>

<script>
import { mapActions, mapState } from 'vuex'
import { fromWei, toWei } from 'web3-utils'

const STEPS = {
  network: 'Switching wallet network…',
  checks: 'Checking limits and balances…',
  approve: 'Approve WETH in your wallet…',
  proving: 'Generating the zero-knowledge proof and checking it with the pool…',
  confirm: 'Confirm the deposit in your wallet…'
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
      return this.busy ? STEPS[this.action.step] : ''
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
