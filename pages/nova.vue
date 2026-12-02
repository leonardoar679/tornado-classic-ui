<template>
  <div class="nova">
    <h1 class="title is-size-1 is-size-2-mobile is-spaced">Tornado Cash <span>Nova</span></h1>
    <p class="nova-lead">
      Deposit any amount of ETH, send it privately to other Nova users and withdraw to Ethereum or Gnosis
      Chain. Nova runs on Gnosis Chain; deposits from and withdrawals to Ethereum use the Gnosis bridge.
    </p>

    <div v-if="!ethAccount" class="box nova-unlock" data-test="nova_connect">
      <h2 class="title is-5">Connect a wallet</h2>
      <p>Connect the wallet you use for Nova to open your account.</p>
      <ConnectButton data-test="button_connect" />
    </div>

    <div v-else-if="!isUnlocked" class="box nova-unlock" data-test="nova_unlock">
      <h2 class="title is-5">Open your Nova account</h2>
      <p>
        Your wallet signs a message that derives your Nova key. This is not a transaction and costs nothing.
        Accounts created in the original Nova app open here with the same wallet.
      </p>
      <o-button
        variant="primary"
        :loading="status === 'unlocking'"
        data-test="nova_unlock_button"
        @click="onUnlock"
        >Sign to unlock</o-button
      >
      <p v-if="error" class="help is-danger">{{ error }}</p>
    </div>

    <div v-else class="columns">
      <div class="column is-5">
        <NovaAccount />
      </div>
      <div class="column is-7">
        <div class="box nova-actions">
          <h2 class="title is-5">Deposit</h2>
          <NovaDeposit />
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { mapActions, mapGetters, mapState } from 'vuex'

import NovaAccount from '@/components/nova/NovaAccount.vue'
import NovaDeposit from '@/components/nova/NovaDeposit.vue'
import { ConnectButton } from '@/components/web3Connect/index.js'

export default {
  name: 'NovaPage',
  components: { NovaAccount, NovaDeposit, ConnectButton },
  computed: {
    ...mapState('metamask', ['ethAccount']),
    ...mapState('nova', ['status', 'error', 'owner']),
    ...mapGetters('nova', ['isUnlocked'])
  },
  watch: {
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
