<template>
  <o-tab-item :label="$t('withdraw')" tab-class="button_tab_withdraw">
    <div class="field">
      <div class="label-with-buttons">
        <div class="label">
          {{ $t('note') }}
          <o-tooltip
            :label="$t('noteTooltip')"
            class="is-small"
            position="right"
            multiline
            data-test="enter_note_info"
          >
            <button class="button is-primary has-icon">
              <span class="icon icon-info"></span>
            </button>
          </o-tooltip>
        </div>
        <a
          v-show="!hasErrorNote && depositTxHash"
          :href="txExplorerUrl(depositTxHash)"
          target="_blank"
          rel="noopener noreferrer"
          class="button is-icon"
        >
          <o-tooltip :label="$t('depositTransactionOnEtherscan')" class="is-small" position="left" multiline>
            <LinkIcon />
          </o-tooltip>
        </a>
        <button
          v-show="shouldSettingsShow"
          class="button is-icon"
          data-test="withdrawal_settings_button"
          @click="onSettings"
        >
          <o-tooltip :label="$t('withdrawalSettings')" class="is-small" position="right" multiline>
            <SettingsIcon />
          </o-tooltip>
        </button>
      </div>

      <o-input
        v-model="withdrawNote"
        :placeholder="$t('pleaseEnterYourNote')"
        :input-class="hasErrorNote ? hasErrorNote.type : 'is-primary'"
        data-test="enter_note_field"
      ></o-input>
      <div v-if="hasErrorNote" class="help" :class="hasErrorNote.type">
        <!-- static i18n text only (line breaks via newline + pre-line); no HTML sink -->
        <p style="white-space: pre-line">{{ hasErrorNote.msg }}</p>
      </div>
    </div>
    <div v-if="!hasErrorNote && depositTxHash" class="field field-withdraw">
      <div class="withdraw-data">
        <div class="withdraw-data-item">
          {{ $t('amount') }}
          <span data-test="note_tokens_amount">{{ selectedAmount }} {{ selectedStatisticCurrency }}</span>
        </div>
        <div class="withdraw-data-item">
          {{ $t('timePassed') }}
          <o-tooltip
            :disabled="!notEnoughPassedTime"
            :label="$t('timePassedTooltip')"
            position="left"
            multiline
            class="is-large"
            :class="{ 'has-low-anonymity': notEnoughPassedTime }"
          >
            <span>{{ timePassed }}</span>
          </o-tooltip>
        </div>
        <div class="withdraw-data-item">
          {{ $t('subsequentDeposits') }}
          <o-tooltip
            :disabled="!notEnoughDeposits"
            :label="$t('subsequentDepositsTooltip')"
            position="left"
            multiline
            class="is-large"
            :class="{ 'has-low-anonymity': notEnoughDeposits }"
          >
            <span>{{ $t('userDeposit', depositsPast) }}</span>
          </o-tooltip>
        </div>
      </div>
    </div>
    <fieldset>
      <div class="field withdraw-address">
        <div class="label-with-buttons">
          <div class="label">
            <span class="name">
              {{ $t('recipientAddress') }}
            </span>
          </div>
          <button class="button is-primary-text" @click="insertDonate">
            {{ $t('donate') }}
          </button>
        </div>
        <o-input
          v-model="withdrawAddress"
          :placeholder="$t('pleasePasteAddressHere')"
          :input-class="!withdrawAddress ? '' : isValidAddress ? 'is-primary' : 'is-warning'"
          data-test="recipient_address_field"
        ></o-input>
        <p class="help">
          <span class="has-text-warning">{{ error.type }}</span> {{ error.message }}
        </p>
      </div>
      <RelayerTotal v-show="shouldShowRelayerTotal" />
      <WithdrawTotal
        v-show="shouldShowTotal"
        :currency="selectedStatisticCurrency"
        :withdraw-type="withdrawType"
        :eth-to-receive="ethToReceive"
      />
      <o-tooltip
        class="is-block"
        :label="`${$t(tooltipText)}`"
        position="top"
        :disabled="!shouldTooltipShow"
        multiline
      >
        <o-button
          variant="primary"
          class="slide-animation"
          :outlined="isLoading"
          expanded
          :class="{ 'slide-animation-active': isLoading }"
          :disabled="isWithdrawalButtonDisable"
          :loading="isLoadingRelayers || isLoading"
          data-test="button_start_withdraw"
          @click="onWithdraw"
        >
          {{ $t('withdrawButton') }}
        </o-button>
      </o-tooltip>
    </fieldset>
  </o-tab-item>
</template>
<script>
import { mapState, mapGetters } from 'vuex'
import { getTornadoKeys } from '@/store/snark.js'

import { parseNote } from '@/utils/index.js'
import { DONATIONS_ADDRESS } from '@/constants/index.js'

import { LinkIcon, SettingsIcon } from '@/components/icons/index.js'
import RelayerTotal from '@/components/withdraw/RelayerTotal.vue'
import WithdrawTotal from '@/components/withdraw/WithdrawTotal.vue'
import WithdrawModalBox from '@/components/withdraw/WithdrawModalBox.vue'
import SettingsModalBox from '@/components/settings/SettingsModalBox.vue'
import { toChecksumAddress, isHexStrict, isAddress } from 'web3-utils'
import { eventBus } from '@/services/eventBus.js'

export default {
  components: {
    LinkIcon,
    RelayerTotal,
    SettingsIcon,
    WithdrawTotal
  },
  props: {
    activeTab: {
      required: true,
      type: Number
    }
  },
  data() {
    return {
      withdrawAddress: '',
      withdrawNote: '',
      depositsPast: null,
      depositTxHash: null,
      depositTimestamp: null,
      isSpent: false,
      isLoading: false,
      isWithdrawing: false,
      isFileError: false,
      error: {
        type: null,
        message: ''
      },
      timePassed: ''
    }
  },
  computed: {
    ...mapState('application', ['note', 'withdrawType', 'ethToReceive']),
    ...mapState('relayer', ['isLoadingRelayers']),
    ...mapGetters('txHashKeeper', ['txExplorerUrl']),
    ...mapGetters('application', ['isNotEnoughTokens', 'selectedStatisticCurrency']),
    ...mapGetters('metamask', ['networkConfig', 'netId', 'isLoggedIn', 'nativeCurrency']),
    notEnoughDeposits() {
      if (this.depositsPast < 5) {
        return true
      }
      return false
    },
    shouldSettingsShow() {
      // hasErrorNote is `{ type, msg }` or false; empty note uses `{ type: '', msg: '' }`
      // and must still allow opening withdrawal/relayer settings.
      const noteError = this.hasErrorNote
      return !(noteError && noteError.msg) && !this.error.message
    },
    hasErrorNote() {
      const note = this.withdrawNote.split('-')[4]
      if (typeof WebAssembly === 'undefined') {
        return {
          type: 'is-warning',
          msg: this.$t('turnOnWasm')
        }
      }
      if (!this.withdrawNote) {
        return { type: '', msg: '' }
      }
      if (!note || note.length < 126 || !isHexStrict(note)) {
        return { type: 'is-warning', msg: this.$t('noteIsInvalid') }
      }
      if (this.isSpent) {
        return { type: 'is-warning', msg: this.$t('noteHasBeenSpent') }
      }
      return false
    },
    withDisconnectedWallet() {
      return this.withdrawType === 'wallet' && !this.isLoggedIn
    },
    shouldTooltipShow() {
      return (!this.isWithdrawDisabled && this.isNotEnoughTokens) || this.withDisconnectedWallet
    },
    tooltipText() {
      if (this.withDisconnectedWallet) {
        return 'withDisconnectedWallet'
      }
      return 'notEnoughTokens'
    },
    isValidAddress() {
      return isAddress(this.withdrawAddress)
    },
    notEnoughPassedTime() {
      return this.$moment().unix() - Number(this.depositTimestamp) < 86400 // less than 24 hours
    },
    hasWarning() {
      return this.depositsPast < 5 || this.notEnoughPassedTime
    },
    isWithdrawDisabled() {
      // hasErrorNote is an object (or false); coerce so Oruga :disabled gets a boolean
      return Boolean(
        this.isLoading ||
        this.isWithdrawing ||
        this.error.type ||
        this.hasErrorNote ||
        (this.withdrawType === 'relayer' && !this.selectedRelayer) ||
        !this.isValidAddress
      )
    },
    isWithdrawalButtonDisable() {
      return Boolean(
        this.isWithdrawDisabled || this.isNotEnoughTokens || this.isFileError || this.withDisconnectedWallet
      )
    },
    selectedRelayer() {
      return this.$store.state.relayer.selectedRelayer.name
    },
    selectedAmount() {
      return this.$store.state.application.selectedStatistic.amount
    },
    tokens() {
      return this.networkConfig.tokens
    },
    shouldShowTotal() {
      return this.isValidAddress && !this.isWithdrawDisabled
    },
    shouldShowRelayerTotal() {
      return this.withdrawType === 'relayer' && this.shouldShowTotal
    }
  },
  watch: {
    netId(netId, oldNetId) {
      if (netId !== oldNetId) {
        const [, , , noteNetId] = this.withdrawNote.split('-')

        if (Number(noteNetId) !== netId && noteNetId) {
          this.error = {
            type: this.$t('error'),
            message: this.$t('changeNetworkNote')
          }
        } else {
          this.error = {
            type: '',
            message: ''
          }
        }
      }
    },
    withdrawNote: {
      async handler(withdrawNote) {
        this.error = {
          type: '',
          message: ''
        }

        try {
          this.$store.dispatch('loading/enable', { message: this.$t('gettingTheNoteData') })
          this.isSpent = false
          this.depositsPast = null
          this.depositTxHash = null
          this.depositTimestamp = null

          if (!this.hasErrorNote) {
            const [tornadoPrefix, currency, amount, noteNetId, note] = this.withdrawNote.split('-')
            if (tornadoPrefix !== 'tornado') {
              this.$store.dispatch('loading/disable')
              this.withdrawNote = `tornado-${currency}-${amount}-${noteNetId}-${note}`
              return
            }
            this.getLogs(withdrawNote)
            this.$store.commit('application/SET_WITHDRAW_NOTE', withdrawNote)
            const netIdMissmatch = Number(noteNetId) !== Number(this.netId)

            if (netIdMissmatch) {
              throw new Error(this.$t('changeNetworkNote'))
            }

            const event = await this.$store.dispatch('application/loadDepositEvent', { withdrawNote })

            if (!event) {
              // "not found" or "the pool's deposits did not all load": only one means a bad note
              throw new Error(
                await this.$store.dispatch('application/missingDepositMessage', {
                  currency,
                  amount,
                  netId: Number(noteNetId)
                })
              )
            }

            const { timestamp, txHash, isSpent, depositsPast = 0 } = event

            if (isSpent) {
              this.$store.dispatch('notice/addNoticeWithInterval', {
                notice: {
                  title: 'noteWasAlreadySpent',
                  type: 'warning'
                },
                interval: 5000
              })
            }
            this.$store.dispatch('application/setAndUpdateStatistic', { currency, amount: Number(amount) })
            if (currency !== this.nativeCurrency) {
              this.$store.dispatch('application/setDefaultEthToReceive', { currency })
            }
            this.depositsPast = Number(depositsPast) <= 0 ? 0 : depositsPast
            this.depositTxHash = txHash
            this.depositTimestamp = timestamp
            this.isSpent = isSpent
          }
        } catch (err) {
          this.error = {
            type: this.$t('error'),
            message: err.message
          }
        } finally {
          this.$store.dispatch('loading/disable')
        }
      }
    },
    '$i18n.locale'() {
      this.timePastToRender()
    },
    depositTimestamp() {
      this.timePastToRender()
    },
    activeTab(newTab, oldTab) {
      if (newTab !== oldTab && newTab === 1) {
        this.withdrawAddress = ''
        this.withdrawNote = ''
        this.error = {
          type: '',
          message: ''
        }
      }
    }
  },
  created() {
    this.$emit('get-key', this.getKeys)
  },
  mounted() {
    eventBus.on('resetWithdraw', this.onReset)
  },
  beforeUnmount() {
    eventBus.off('resetWithdraw', this.onReset)
  },
  methods: {
    onReset() {
      this.withdrawAddress = ''
      this.withdrawNote = ''
    },
    async getKeys() {
      try {
        this.isFileError = false
        this.isLoading = true
        this.getProgress(0)
        await getTornadoKeys(this.getProgress)
        return true
      } catch (err) {
        console.error('getKeys has error:', err.message)

        this.$store.dispatch(
          'notice/addNoticeWithInterval',
          {
            notice: {
              title: 'fetchFile',
              type: 'warning'
            }
          },
          { root: true }
        )
        this.error = {
          type: this.$t('downloadError'),
          message: this.$t('fetchFile')
        }
        this.isFileError = true
      } finally {
        this.isLoading = false
      }
    },
    getProgress(value) {
      document.documentElement.style.setProperty('--width-animation', `${value}%`)
    },
    getLogs(note) {
      try {
        if (!note) {
          return
        }

        const { commitmentHex, nullifierHex } = parseNote(note)

        console.log('\n\nYOUR NOTE DATA:')
        console.log('note:', note)

        console.log('commitment:', commitmentHex)
        console.log('nullifierHash:', nullifierHex)
      } catch (err) {
        console.log(`Get logs: ${err.message}`)
      }
    },
    async onWithdraw() {
      // One proof at a time, for the note and settings it started with. A second click used to
      // start a second proof; its confirmation opened after the first withdrawal had cleared
      // the form, so it carried an empty note ("reading 'slice'" on Confirm).
      if (this.isWithdrawing) {
        return
      }
      const withdrawNote = this.withdrawNote
      const withdrawType = this.withdrawType
      const note = withdrawNote.split('-')[4]
      if (!note || note.length !== 126) {
        this.error = {
          type: this.$t('validationError'),
          message: this.$t('noteIsInvalid')
        }
        return
      }

      try {
        this.withdrawAddress = toChecksumAddress(this.withdrawAddress)
      } catch {
        this.error = {
          type: this.$t('validationError'),
          message: this.$t('recipientAddressIsInvalid')
        }
        return
      }

      this.isWithdrawing = true
      try {
        this.$store.dispatch('loading/enable', { message: this.$t('generatingProof') })

        await this.$store.dispatch('application/prepareWithdraw', {
          note: withdrawNote,
          recipient: this.withdrawAddress
        })

        this.$buefy.modal.open({
          parent: this,
          component: WithdrawModalBox,
          hasModalCard: true,
          width: 440,
          props: {
            note: withdrawNote,
            withdrawType
          }
        })
      } catch (err) {
        this.error = {
          type: this.$t('error'),
          message: err.message
        }

        this.$store.dispatch('notice/addNoticeWithInterval', {
          notice: {
            untranslatedTitle: err.message,
            type: 'warning'
          }
        })
      } finally {
        this.$store.dispatch('loading/disable')
        this.isWithdrawing = false
      }
    },
    onSettings() {
      this.$buefy.modal.open({
        parent: this,
        component: SettingsModalBox,
        hasModalCard: true,
        width: 440,
        props: {
          currency: this.selectedStatisticCurrency
        },
        customClass: 'is-pinned'
      })
    },
    timePastToRender() {
      this.timePassed = this.$moment.unix(this.depositTimestamp).fromNow(true)
    },
    insertDonate() {
      this.withdrawAddress = DONATIONS_ADDRESS
    }
  }
}
</script>
<style lang="scss" scoped>
:root {
  --width-animation: 0;
}

.slide-animation {
  position: relative;

  &:before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    bottom: 0;
    width: var(--width-animation);
    height: 100%;
    background-color: #94febf;
    animation-fill-mode: backwards;
  }

  :deep(span) {
    position: relative;
    z-index: 2;
  }

  &-active {
    :deep(span),
    &:after {
      filter: invert(0.5);
    }
  }
}
</style>
