<template>
  <div class="nova-claims" data-test="nova_claims">
    <h3 class="title is-6">{{ $t('nova.claims.title') }}</h3>
    <p class="nova-muted">{{ $t('nova.claims.intro') }}</p>

    <ul v-if="claims.length" class="nova-claim-list">
      <li v-for="claim in claims" :key="claim.txHash" :data-test="`nova_claim_${claim.txHash}`">
        <div>
          <strong v-if="claim.amount">{{ eth(claim.amount) }} ETH</strong>
          <span v-if="claim.recipient" class="nova-muted">
            {{ $t('nova.claims.to', { address: short(claim.recipient) }) }}</span
          >
          ·
          <a :href="gnosisTx(claim.txHash)" target="_blank" rel="noopener noreferrer">{{
            short(claim.txHash)
          }}</a>
        </div>
        <div class="nova-claim-status">
          <template v-if="claim.status === 'claimed'">
            {{ $t('nova.claims.completed') }}
            <a
              v-if="claim.claimTxHash"
              :href="ethTx(claim.claimTxHash)"
              target="_blank"
              rel="noopener noreferrer"
              >{{ short(claim.claimTxHash) }}</a
            >
          </template>
          <template v-else-if="claim.status === 'ready'">
            <o-button
              size="small"
              variant="primary"
              :loading="isClaiming(claim.txHash)"
              :disabled="Boolean(action)"
              data-test="nova_claim_button"
              @click="onClaim(claim.txHash)"
              >{{ $t('nova.claims.complete') }}</o-button
            >
          </template>
          <span v-else-if="claim.status === 'signing'">{{ $t('nova.claims.signing') }}</span>
          <span v-else-if="claim.status === 'error'" class="help is-danger">{{ claim.error }}</span>
          <span v-else>{{ $t('nova.claims.checking') }}</span>
        </div>
      </li>
    </ul>
    <p v-else class="nova-muted">{{ $t('nova.claims.none') }}</p>

    <div class="nova-claim-add">
      <o-input
        v-model="newTxHash"
        :placeholder="$t('nova.claims.placeholder')"
        data-test="nova_claim_input"
      />
      <o-button size="small" outlined :loading="adding" data-test="nova_claim_add" @click="onAdd">{{
        $t('nova.claims.add')
      }}</o-button>
      <o-button size="small" outlined @click="refreshClaims">{{ $t('nova.claims.refresh') }}</o-button>
    </div>
    <p v-if="error" class="help is-danger" data-test="nova_claim_error">{{ error }}</p>
  </div>
</template>

<script>
import { mapActions, mapState } from 'vuex'
import { fromWei } from 'web3-utils'

import networkConfig from '@/networkConfig.js'

export default {
  name: 'NovaClaims',
  data() {
    return { newTxHash: '', adding: false, error: '' }
  },
  computed: {
    ...mapState('nova', ['claims', 'action'])
  },
  methods: {
    ...mapActions('nova', ['addClaim', 'refreshClaims', 'claim']),
    eth(wei) {
      return Number(fromWei(String(wei), 'ether')).toLocaleString('en-US', { maximumFractionDigits: 6 })
    },
    short(hash) {
      return `${hash.slice(0, 8)}…${hash.slice(-6)}`
    },
    gnosisTx(hash) {
      return networkConfig.netId100.explorerUrl.tx + hash
    },
    ethTx(hash) {
      return networkConfig.netId1.explorerUrl.tx + hash
    },
    isClaiming(txHash) {
      return this.action?.type === 'claim' && this.action.txHash === txHash
    },
    async onAdd() {
      this.error = ''
      this.adding = true
      try {
        await this.addClaim({ txHash: this.newTxHash.trim() })
        this.newTxHash = ''
      } catch (err) {
        this.error = err?.message || String(err)
      } finally {
        this.adding = false
      }
    },
    async onClaim(txHash) {
      this.error = ''
      try {
        await this.claim(txHash)
      } catch (err) {
        this.error = err?.message || String(err)
      }
    }
  }
}
</script>
