<template>
  <div class="box nova-account" data-test="nova_account">
    <div class="nova-balance">
      <div class="label">{{ $t('nova.account.balance') }}</div>
      <div class="nova-balance-value" data-test="nova_balance">
        <template v-if="status === 'ready'">{{ balanceEth }} ETH</template>
        <template v-else-if="status === 'error'">—</template>
        <template v-else>{{ $t('nova.account.syncing') }}</template>
      </div>
      <div class="nova-muted">
        <template v-if="status === 'ready'">
          {{ $t('nova.account.synced', { count: noteCount, block: lastBlock }) }}
        </template>
        <template v-else-if="progressText">{{ progressText }}</template>
      </div>
      <p v-if="status === 'error'" class="help is-danger" data-test="nova_error">{{ error }}</p>
    </div>

    <div class="field">
      <div class="label">{{ $t('nova.account.address') }}</div>
      <p class="nova-muted">{{ $t('nova.account.addressHint') }}</p>
      <div class="nova-address" data-test="nova_address">{{ address }}</div>
      <o-button size="small" outlined @click="copyAddress">{{
        $t(copied ? 'nova.account.copied' : 'nova.account.copy')
      }}</o-button>
    </div>

    <div class="field nova-registration" data-test="nova_registration">
      <div class="label">{{ $t('nova.account.receiveTitle') }}</div>
      <p class="nova-muted">{{ registrationText }}</p>
      <o-button
        v-if="['unknown', 'error'].includes(registration.status)"
        size="small"
        outlined
        data-test="nova_registration_check"
        @click="checkRegistration"
        >{{ $t('nova.account.check') }}</o-button
      >
      <o-button
        v-if="registration.status === 'none'"
        size="small"
        outlined
        :loading="action?.type === 'register'"
        :disabled="Boolean(action)"
        data-test="nova_registration_link"
        @click="onRegister"
        >{{ $t('nova.account.link') }}</o-button
      >
      <p v-if="registerError" class="help is-danger">{{ registerError }}</p>
    </div>

    <div v-if="notes.length" class="field nova-notes" data-test="nova_notes">
      <div class="label">{{ $t('nova.account.notes') }}</div>
      <ul>
        <li v-for="note in shownNotes" :key="note.index" :class="{ 'is-spent': note.spent }">
          <span>{{ eth(note.amount) }} ETH</span>
          <span class="nova-muted">{{ $t(note.spent ? 'nova.account.spent' : 'nova.account.unspent') }}</span>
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
        {{
          showAllNotes ? $t('nova.account.showFewer') : $t('nova.account.showAll', { count: notes.length })
        }}
      </a>
    </div>

    <div class="buttons">
      <o-button size="small" outlined :disabled="isBusy" data-test="nova_refresh" @click="refresh">{{
        $t('nova.account.refresh')
      }}</o-button>
      <o-button size="small" outlined data-test="nova_lock" @click="lock">{{
        $t('nova.account.lock')
      }}</o-button>
    </div>
    <p class="nova-muted">{{ $t('nova.account.openedWith', { address: owner }) }}</p>
  </div>
</template>

<script>
import { mapActions, mapGetters, mapState } from 'vuex'
import { fromWei } from 'web3-utils'

import networkConfig from '@/networkConfig.js'

const STAGES = {
  commitments: 'nova.account.stageCommitments',
  nullifiers: 'nova.account.stageNullifiers',
  tree: 'nova.account.stageTree',
  notes: 'nova.account.stageNotes'
}
const REGISTRATION_TEXTS = {
  linked: 'nova.account.regLinked',
  none: 'nova.account.regNone',
  other: 'nova.account.regOther',
  checking: 'nova.account.regChecking'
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
      return this.owner
        ? `${this.owner.slice(0, 6)}…${this.owner.slice(-4)}`
        : this.$t('nova.account.yourAddress')
    },
    registrationText() {
      const { status, error } = this.registration
      if (status === 'error') {
        return error
      }
      return this.$t(REGISTRATION_TEXTS[status] || 'nova.account.regUnknown', { address: this.shortOwner })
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
      return `${this.$t(STAGES[stage] || 'nova.account.stageDefault')}… ${count}`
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
