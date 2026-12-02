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

    <div class="field nova-registration" data-test="nova_registration">
      <div class="label">Receive at your wallet address</div>
      <p class="nova-muted">
        <template v-if="registration.status === 'linked'">
          Linked: others can send privately to {{ shortOwner }}.
        </template>
        <template v-else-if="registration.status === 'none'">
          Not linked. Linking lets others send to {{ shortOwner }} instead of the long Nova address, and
          publicly ties that address to this Nova account (an Ethereum transaction, ~30k gas).
        </template>
        <template v-else-if="registration.status === 'other'">
          {{ shortOwner }} is linked to a different Nova account; transfers to it go there. Share the Nova
          address above instead.
        </template>
        <template v-else-if="registration.status === 'checking'">Checking registrations…</template>
        <template v-else-if="registration.status === 'error'">{{ registration.error }}</template>
        <template v-else>Others can send to {{ shortOwner }} if it is linked to this account.</template>
      </p>
      <o-button
        v-if="['unknown', 'error'].includes(registration.status)"
        size="small"
        outlined
        data-test="nova_registration_check"
        @click="checkRegistration"
        >Check</o-button
      >
      <o-button
        v-if="registration.status === 'none'"
        size="small"
        outlined
        :loading="action?.type === 'register'"
        :disabled="Boolean(action)"
        data-test="nova_registration_link"
        @click="onRegister"
        >Link address</o-button
      >
      <p v-if="registerError" class="help is-danger">{{ registerError }}</p>
    </div>

    <div v-if="notes.length" class="field nova-notes" data-test="nova_notes">
      <div class="label">Your notes</div>
      <ul>
        <li v-for="note in shownNotes" :key="note.index" :class="{ 'is-spent': note.spent }">
          <span>{{ eth(note.amount) }} ETH</span>
          <span class="nova-muted">{{ note.spent ? 'spent' : 'unspent' }}</span>
          <a
            v-if="note.transactionHash"
            :href="gnosisTx(note.transactionHash)"
            target="_blank"
            rel="noopener noreferrer"
            class="nova-muted"
            >#{{ note.index }}</a
          >
          <span v-else class="nova-muted">#{{ note.index }}</span>
        </li>
      </ul>
      <a v-if="notes.length > 8" class="nova-muted" @click="showAllNotes = !showAllNotes">
        {{ showAllNotes ? 'Show fewer' : `Show all ${notes.length}` }}
      </a>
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

import networkConfig from '@/networkConfig.js'

const STAGES = {
  commitments: 'Reading pool notes',
  nullifiers: 'Reading spent notes',
  tree: 'Verifying the Merkle tree',
  notes: 'Finding your notes'
}

export default {
  name: 'NovaAccount',
  data() {
    return { copied: false, showAllNotes: false, registerError: '' }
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
      'progress',
      'notes',
      'registration',
      'action'
    ]),
    ...mapGetters('nova', ['isBusy']),
    shortOwner() {
      return this.owner ? `${this.owner.slice(0, 6)}…${this.owner.slice(-4)}` : 'your address'
    },
    shownNotes() {
      return this.showAllNotes ? this.notes : this.notes.slice(0, 8)
    },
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
    ...mapActions('nova', ['refresh', 'lock', 'checkRegistration', 'register']),
    async onRegister() {
      this.registerError = ''
      try {
        await this.register()
      } catch (err) {
        this.registerError = err?.message || String(err)
      }
    },
    eth(wei) {
      return Number(fromWei(String(wei), 'ether')).toLocaleString('en-US', { maximumFractionDigits: 6 })
    },
    gnosisTx(hash) {
      return networkConfig.netId100.explorerUrl.tx + hash
    },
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
