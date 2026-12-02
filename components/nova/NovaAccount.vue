<template>
  <div class="box nova-account" data-test="nova_account">
    <div class="nova-balance">
      <div class="label">Shielded balance</div>
      <div class="nova-balance-value" data-test="nova_balance">
        <template v-if="status === 'ready'">{{ balanceEth }} ETH</template>
        <template v-else-if="status === 'error'">—</template>
        <template v-else>Syncing…</template>
      </div>
      <div class="nova-muted">
        <template v-if="status === 'ready'">
          {{ noteCount }} unspent {{ noteCount === 1 ? 'note' : 'notes' }} · synced to Gnosis block
          {{ lastBlock }}
        </template>
        <template v-else-if="progressText">{{ progressText }}</template>
      </div>
      <p v-if="status === 'error'" class="help is-danger" data-test="nova_error">{{ error }}</p>
    </div>

    <div class="field">
      <div class="label">Your Nova address</div>
      <p class="nova-muted">Share it to receive private transfers. It reveals nothing about your balance.</p>
      <div class="nova-address" data-test="nova_address">{{ address }}</div>
      <o-button size="small" outlined @click="copyAddress">{{ copied ? 'Copied' : 'Copy address' }}</o-button>
    </div>

    <div class="buttons">
      <o-button size="small" outlined :disabled="isBusy" data-test="nova_refresh" @click="refresh"
        >Refresh</o-button
      >
      <o-button size="small" outlined data-test="nova_lock" @click="lock">Lock account</o-button>
    </div>
    <p class="nova-muted">Opened with {{ owner }}</p>
  </div>
</template>

<script>
import { mapActions, mapGetters, mapState } from 'vuex'
import { fromWei } from 'web3-utils'

const STAGES = {
  commitments: 'Reading pool notes',
  nullifiers: 'Reading spent notes',
  tree: 'Verifying the Merkle tree',
  notes: 'Finding your notes'
}

export default {
  name: 'NovaAccount',
  data() {
    return { copied: false }
  },
  computed: {
    ...mapState('nova', [
      'address',
      'owner',
      'status',
      'error',
      'balance',
      'noteCount',
      'lastBlock',
      'progress'
    ]),
    ...mapGetters('nova', ['isBusy']),
    balanceEth() {
      const value = Number(fromWei(this.balance, 'ether'))
      return value.toLocaleString('en-US', { maximumFractionDigits: 6 })
    },
    progressText() {
      if (!this.progress) {
        return ''
      }
      const { stage, done, total } = this.progress
      const count = total ? `${Math.round((done / total) * 100)}%` : done ? done.toLocaleString('en-US') : ''
      return `${STAGES[stage] || 'Syncing'}… ${count}`
    }
  },
  methods: {
    ...mapActions('nova', ['refresh', 'lock']),
    async copyAddress() {
      try {
        await navigator.clipboard.writeText(this.address)
        this.copied = true
        setTimeout(() => (this.copied = false), 2000)
      } catch {
        this.copied = false
      }
    }
  }
}
</script>
