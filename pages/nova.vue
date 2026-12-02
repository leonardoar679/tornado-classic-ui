<template>
  <div class="nova">
    <h1 class="title is-size-1 is-size-2-mobile is-spaced">Tornado Cash <span>Nova</span></h1>
    <p class="nova-lead">{{ $t('nova.page.lead') }}</p>

    <div v-if="!ethAccount" class="box nova-unlock" data-test="nova_connect">
      <h2 class="title is-5">{{ $t('nova.page.connectTitle') }}</h2>
      <p>{{ $t('nova.page.connectText') }}</p>
      <ConnectButton data-test="button_connect" />
    </div>

    <div v-else-if="!isUnlocked" class="box nova-unlock" data-test="nova_unlock">
      <h2 class="title is-5">{{ $t('nova.page.unlockTitle') }}</h2>
      <p>{{ $t('nova.page.unlockText') }}</p>
      <o-button
        variant="primary"
        :loading="status === 'unlocking'"
        data-test="nova_unlock_button"
        @click="onUnlock"
        >{{ $t('nova.page.unlockButton') }}</o-button
      >
      <p v-if="error" class="help is-danger">{{ error }}</p>
    </div>

    <div v-else class="columns">
      <div class="column is-5">
        <NovaAccount />
      </div>
      <div class="column is-7">
        <div class="box nova-actions">
          <div class="tabs nova-tabs">
            <ul>
              <li v-for="tab in tabs" :key="tab.id" :class="{ 'is-active': activeTab === tab.id }">
                <a :data-test="`nova_tab_${tab.id}`" @click="activeTab = tab.id">{{ $t(tab.label) }}</a>
              </li>
            </ul>
          </div>
          <NovaDeposit v-show="activeTab === 'deposit'" />
          <NovaSpend v-show="activeTab === 'transfer'" type="transfer" />
          <div v-show="activeTab === 'withdraw'">
            <NovaSpend type="withdraw" />
            <NovaClaims />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { mapActions, mapGetters, mapState } from 'vuex'

import NovaAccount from '@/components/nova/NovaAccount.vue'
import NovaClaims from '@/components/nova/NovaClaims.vue'
import NovaDeposit from '@/components/nova/NovaDeposit.vue'
import NovaSpend from '@/components/nova/NovaSpend.vue'
import { ConnectButton } from '@/components/web3Connect/index.js'

export default {
  name: 'NovaPage',
  components: { NovaAccount, NovaClaims, NovaDeposit, NovaSpend, ConnectButton },
  data() {
    return {
      activeTab: 'deposit',
      tabs: [
        { id: 'deposit', label: 'nova.page.tabDeposit' },
        { id: 'transfer', label: 'nova.page.tabTransfer' },
        { id: 'withdraw', label: 'nova.page.tabWithdraw' }
      ]
    }
  },
  computed: {
    ...mapState('metamask', ['ethAccount']),
    ...mapState('nova', ['status', 'error', 'owner']),
    ...mapGetters('nova', ['isUnlocked'])
  },
  watch: {
    isUnlocked: {
      immediate: true,
      handler(unlocked) {
        if (unlocked && !this.$store.state.nova.relayers.length) {
          this.$store.dispatch('nova/loadRelayers')
        }
        if (unlocked) {
          this.$store.dispatch('nova/loadClaims')
        }
      }
    },
    ethAccount(account) {
      // a Nova key belongs to the wallet that signed it: switching to another account locks
      // it. A transient null (the wallet reconnecting) does not.
      if (this.isUnlocked && account && account.toLowerCase() !== this.owner.toLowerCase()) {
        this.lock()
      }
      if (account && !this.isUnlocked) {
        this.restoreSession()
      }
    }
  },
  mounted() {
    if (this.ethAccount && !this.isUnlocked) {
      this.restoreSession()
    }
  },
  methods: {
    ...mapActions('nova', ['unlock', 'lock', 'restoreSession']),
    async onUnlock() {
      try {
        await this.unlock()
      } catch {
        // shown from state.error
      }
    }
  }
}
</script>
