<template>
  <div class="compliance">
    <h1 class="title is-size-1 is-size-2-mobile is-spaced">
      Tornado.cash <span class="not-print">{{ $t('complianceTool') }}</span>
      <span class="print">{{ $t('complianceReport') }}</span>
    </h1>
    <p class="p is-size-6">
      <i18n-t keypath="complianceSubtitle">
        <template #newline><br /></template>
      </i18n-t>
    </p>
    <div class="field">
      <div class="label">{{ $t('note') }}</div>
      <o-input
        v-model="withdrawNote"
        data-test="input_enter_note_for_compliance"
        :placeholder="$t('pleaseEnterYourNote')"
        :input-class="error ? error.type : 'is-primary'"
      ></o-input>
      <div class="print-help">{{ withdrawNote }}</div>
      <p v-show="error.msg !== ''" class="help" :class="error.type">{{ error.msg }}</p>
    </div>

    <div v-show="withdrawNote && error.msg === ''">
      <o-notification
        :active="!txDepositInfo.isSpent && loaded"
        class="main-notification"
        variant="warning"
        type="warning"
        icon-pack="icon"
      >
        <strong>{{ $t('warning') }}</strong> {{ $t('doNotShareYouNote') }}
      </o-notification>
      <div class="columns columns-blocks is-desktop is-gapless">
        <div class="column is-5-desktop">
          <div class="block">
            <h3 class="block-item block-item--title">
              {{ $t('deposit') }}
              <span>{{
                txDepositInfo.amount
                  ? `${$n(Number(txDepositInfo.amount))} ${getSymbol(txDepositInfo.currency)}`
                  : '-'
              }}</span>
            </h3>
            <div
              class="block-item block-item--status"
              data-test="note_status_info"
              :class="{
                'is-success': txDepositInfo.txHash
              }"
            >
              {{ txDepositInfo.txHash ? $t('verified') : $t('status') }}
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('date') }}</div>
              <div class="value">
                {{
                  txDepositInfo.timestamp
                    ? `${$moment.unix(txDepositInfo.timestamp).utc().format('lll')} +UTC`
                    : '-'
                }}
              </div>
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('transaction') }}</div>
              <a
                v-if="txDepositInfo.txHash"
                :href="txExplorerUrl(txDepositInfo.txHash)"
                target="_blank"
                rel="noopener noreferrer"
                class="value"
                :data-value="txDepositInfo.txHash"
              >
                {{ hashRender(txDepositInfo.txHash) }}
              </a>
              <div v-else class="value">-</div>
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('from') }}</div>
              <a
                v-if="txDepositInfo.txHash"
                :href="addressExplorerUrl(txDepositInfo.from)"
                target="_blank"
                rel="noopener noreferrer"
                class="value"
              >
                {{ txDepositInfo.from }}
              </a>
              <div v-else class="value">-</div>
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('commitment') }}</div>
              <div
                v-if="txDepositInfo.commitment"
                v-clipboard:copy="txDepositInfo.commitment"
                v-clipboard:success="onCopy"
                class="value copy"
                :data-value="txDepositInfo.commitment"
              >
                {{ hashRender(txDepositInfo.commitment) }}
              </div>
              <div v-else class="value">-</div>
            </div>
          </div>
        </div>
        <div class="column is-2-desktop">
          <div class="arrow"></div>
        </div>
        <div class="column is-5-desktop">
          <div class="block block-withdrawal">
            <h3 class="block-item block-item--title">
              {{ $t('withdrawal') }}
              <span>{{
                txWithdrawalInfo.amount
                  ? `${$n(Number(txWithdrawalInfo.amount))} ${getSymbol(txDepositInfo.currency)}`
                  : '-'
              }}</span>
            </h3>
            <div
              class="block-item block-item--status"
              data-test="info_withdrawal_status"
              :class="{
                'is-warning': !txDepositInfo.isSpent,
                'is-success': txWithdrawalInfo.txHash
              }"
            >
              {{
                txDepositInfo.isSpent
                  ? txWithdrawalInfo.txHash
                    ? $t('verified')
                    : $t('status')
                  : $t('noteHasNotBeenSpent')
              }}
              <span class="fee">{{
                txWithdrawalInfo.fee
                  ? `${$t('relayerFee')} ${$n(Number(txWithdrawalInfo.fee))} ${getSymbol(txDepositInfo.currency)}`
                  : $t('relayerFee')
              }}</span>
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('date') }}</div>
              <div class="value">
                {{
                  txWithdrawalInfo.timestamp
                    ? `${$moment.unix(txWithdrawalInfo.timestamp).utc().format('lll')} +UTC`
                    : '-'
                }}
              </div>
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('transaction') }}</div>
              <a
                v-if="txWithdrawalInfo.txHash"
                :href="txExplorerUrl(txWithdrawalInfo.txHash)"
                target="_blank"
                rel="noopener noreferrer"
                class="value"
                :data-value="txWithdrawalInfo.txHash"
              >
                {{ hashRender(txWithdrawalInfo.txHash) }}
              </a>
              <div v-else class="value">-</div>
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('to') }}</div>
              <a
                v-if="txWithdrawalInfo.to"
                :href="addressExplorerUrl(txWithdrawalInfo.to)"
                target="_blank"
                rel="noopener noreferrer"
                class="value"
              >
                {{ txWithdrawalInfo.to }}
              </a>
              <div v-else class="value">-</div>
            </div>
            <div class="block-item block-item--data">
              <div class="label">{{ $t('nullifierHash') }}</div>
              <div
                v-if="txWithdrawalInfo.nullifier"
                v-clipboard:copy="txWithdrawalInfo.nullifier"
                v-clipboard:success="onCopy"
                class="value copy"
                :data-value="txWithdrawalInfo.nullifier"
              >
                {{ hashRender(txWithdrawalInfo.nullifier) }}
              </div>
              <div v-else class="value">-</div>
            </div>
          </div>
        </div>
      </div>
      <div class="columns is-desktop is-vcentered is-gapless has-verified">
        <div class="column is-5-desktop"></div>
        <div class="column is-2-desktop generate-container">
          <o-button
            v-show="txDepositInfo.txHash && txWithdrawalInfo.txHash"
            variant="primary"
            class="generate"
            outlined
            @click="print"
            >{{ $t('generatePdfReport') }}</o-button
          >
        </div>
        <div class="column is-5-desktop">
          <Verified v-show="txDepositInfo.txHash" />
        </div>
      </div>
    </div>
    <div class="print print-title">{{ $t('warning') }}</div>
    <div class="print print-p">
      <i18n-t keypath="compliancePrintWarning">
        <template #newline><br /></template>
      </i18n-t>
    </div>
  </div>
</template>

<script>
import { mapGetters } from 'vuex'

import networkConfig from '@/networkConfig.js'
import { parseNote, hashRender } from '@/utils/index.js'
import Verified from '@/components/icons/Verified.vue'
import { isHexStrict } from 'web3-utils'
import { jsPDF as JsPdf } from 'jspdf'
import logo from '@/assets/img/tornado_black.png'
import mark from '@/assets/img/tornado_mark.png'
import { createWeb3 } from '@/utils/web3.js'

export default {
  components: {
    Verified
  },
  data() {
    return {
      withdrawNote: '',
      error: { type: '', msg: '' },
      txDepositInfo: {
        amount: null,
        currency: '',
        isSpent: false,
        timestamp: null,
        txHash: '',
        from: ''
      },
      loaded: false,
      txWithdrawalInfo: {
        amount: null,
        txHash: '',
        timestamp: null,
        to: '',
        nullifier: '',
        fee: null
      }
    }
  },
  computed: {
    ...mapGetters('settings', ['currentRpc']),
    ...mapGetters('metamask', ['netId']),
    ...mapGetters('token', ['getSymbol']),
    config() {
      return networkConfig[`netId${this.netId}`]
    },
    getEthInstance() {
      const web3 = createWeb3(this.currentRpc.url)
      return web3.eth
    }
  },
  watch: {
    netId(netId, oldNetId) {
      if (netId !== oldNetId) {
        const [, , , noteNetId] = this.withdrawNote.split('-')

        if (Number(noteNetId) !== netId && noteNetId) {
          this.error = {
            type: 'is-warning',
            msg: this.$t('changeNetworkNote')
          }
        } else {
          this.resetState()
        }
      }
    },
    withdrawNote: {
      async handler(withdrawNote) {
        try {
          this.resetState()
          this.$store.dispatch('loading/enable', { message: this.$t('gettingTheNoteData') })
          if (!withdrawNote) {
            throw new Error('enterYourDepositsNote')
          }

          const [, currency, amount, noteNetId, note] = withdrawNote.split('-')
          if (!note || note.length < 126 || !isHexStrict(note)) {
            throw new Error('noteIsInvalid')
          }

          if (Number(this.netId) !== Number(noteNetId)) {
            throw new Error('changeNetworkNote')
          }

          const event = await this.$store.dispatch('application/loadDepositEvent', { withdrawNote })

          if (!event) {
            // "not found" or "the pool's deposits did not all load": only one means a bad note
            const error = new Error('thereIsNoRelatedDeposit')
            error.text = await this.$store.dispatch('application/missingDepositMessage', {
              currency,
              amount,
              netId: Number(noteNetId)
            })
            throw error
          }

          const { timestamp, txHash, isSpent } = event

          const receipt = await this.getTransactionReceipt(txHash)
          if (!receipt?.from) {
            throw new Error('thereIsNoRelatedDeposit')
          }

          const { nullifierHex, commitmentHex } = parseNote(withdrawNote)

          this.txDepositInfo = {
            currency,
            amount,
            isSpent,
            txHash,
            timestamp,
            from: receipt.from,
            commitment: commitmentHex
          }

          if (isSpent) {
            const withdrawal = await this.$store.dispatch('application/loadWithdrawalData', {
              withdrawNote
            })
            if (!withdrawal) {
              throw new Error('thereIsNoRelatedDeposit')
            }

            const { withdrawalBlock, txHash: withdrawTxHash, to, fee, amount: withdrawAmount } = withdrawal
            const { timestamp: withdrawTimestamp } = await this.getBlock(withdrawalBlock)

            this.txWithdrawalInfo = {
              amount: withdrawAmount,
              txHash: withdrawTxHash,
              timestamp: withdrawTimestamp,
              to,
              nullifier: nullifierHex,
              fee
            }
          }
          this.loaded = true
        } catch (e) {
          const expected = [
            'enterYourDepositsNote',
            'noteIsInvalid',
            'changeNetworkNote',
            'thereIsNoRelatedDeposit'
          ]
          if (!expected.includes(e.message)) {
            console.error(e)
          }
          this.error = { type: 'is-warning', msg: e.text || this.$t(e.message) }
        } finally {
          this.$store.dispatch('loading/disable')
        }
      }
    }
  },
  methods: {
    getTransactionReceipt(txHash) {
      return this.getEthInstance.getTransactionReceipt(txHash)
    },
    getBlock(blockHash) {
      return this.getEthInstance.getBlock(blockHash)
    },
    txExplorerUrl(txHash) {
      const { explorerUrl } = this.config
      return explorerUrl.tx + txHash
    },
    addressExplorerUrl(address) {
      const { explorerUrl } = this.config
      return explorerUrl.address + address
    },
    print() {
      // window.print()

      if (import.meta.server) {
        return
      }

      const doc = new JsPdf()
      const tEn = (key, values) => this.$t(key, values, { locale: 'en' })

      doc.setFontSize(9).setLineHeightFactor(1.5).setFont('courier', 'normal')

      const width = doc.internal.pageSize.getWidth()
      const padding = 10
      const endX = width - padding
      const splitLineSize = width - padding * 2
      const splitColumnSize = (width - padding * 3) / 2
      const endFirstColumnX = splitColumnSize + padding
      const startSecondColumnX = splitColumnSize + padding * 2

      const depositAmount = `${this.$n(Number(this.txDepositInfo.amount))} ${this.getSymbol(
        this.txDepositInfo.currency
      )}`
      const withdrawalAmount = `${this.$n(Number(this.txWithdrawalInfo.amount))} ${this.getSymbol(
        this.txDepositInfo.currency
      )}`
      const fee = `${tEn('relayerFee')} ${this.$n(Number(this.txWithdrawalInfo.fee))} ${this.getSymbol(
        this.txDepositInfo.currency
      )}`

      // save current moment locale
      const locale = this.$moment.locale()
      this.$moment.locale('en')
      const depositDate = `${this.$moment.unix(this.txDepositInfo.timestamp).utc().format('lll')} +UTC`
      const withdrawDate = `${this.$moment.unix(this.txWithdrawalInfo.timestamp).utc().format('lll')} +UTC`

      // return the previous moment locale
      this.$moment.locale(locale)

      const depositTx = doc.splitTextToSize(this.txDepositInfo.txHash, splitColumnSize)
      const withdrawTx = doc.splitTextToSize(this.txWithdrawalInfo.txHash, splitColumnSize)
      const commitment = doc.splitTextToSize(this.txDepositInfo.commitment, splitColumnSize)
      const nullifier = doc.splitTextToSize(this.txWithdrawalInfo.nullifier, splitColumnSize)
      const note = doc.splitTextToSize(this.withdrawNote, splitLineSize)
      const complianceWarning = doc.splitTextToSize(
        tEn('compliancePrintWarning', { newline: '\n' }),
        splitLineSize
      )

      doc.text(tEn('note'), padding, 50)
      doc.text(tEn('date'), padding, 91)
      doc.text(tEn('date'), startSecondColumnX, 91)
      doc.text(tEn('transaction'), padding, 106)
      doc.text(tEn('transaction'), startSecondColumnX, 106)
      doc.text(tEn('from'), padding, 126)
      doc.text(tEn('to'), startSecondColumnX, 126)
      doc.text(tEn('commitment'), padding, 141)
      doc.text(tEn('nullifierHash'), startSecondColumnX, 141)
      doc.text(complianceWarning, padding, 209)

      doc.setFont('courier', 'bold').text(note, padding, 56)
      doc.text(depositDate, padding, 97)
      doc.text(withdrawDate, startSecondColumnX, 97)

      const links = [
        { text: depositTx, x: padding, y: 112, url: this.txExplorerUrl(this.txDepositInfo.txHash) },
        {
          text: withdrawTx,
          x: startSecondColumnX,
          y: 112,
          url: this.txExplorerUrl(this.txWithdrawalInfo.txHash)
        },
        {
          text: this.txDepositInfo.from,
          x: padding,
          y: 132,
          url: this.addressExplorerUrl(this.txDepositInfo.from)
        },
        {
          text: this.txWithdrawalInfo.to,
          x: startSecondColumnX,
          y: 132,
          url: this.addressExplorerUrl(this.txWithdrawalInfo.to)
        }
      ]

      for (const { text, x, y, url } of links) {
        if (Array.isArray(text)) {
          for (let i = 0; i < text.length; i++) {
            doc.textWithLink(text[i], x, y + i * 4.8, {
              url
            })
          }
        } else {
          doc.textWithLink(text, x, y, {
            url
          })
        }
      }

      doc.text(commitment, padding, 147)
      doc.text(nullifier, startSecondColumnX, 147)

      doc.setFontSize(20).text('Tornado.cash', padding, 40)
      doc.setFont('courier', 'normal').text(tEn('complianceReport'), 65, 40)

      doc.setFontSize(8).text(tEn('verified'), padding, 81)
      doc.text(tEn('verified'), startSecondColumnX, 81)
      doc.text(fee, endX, 81, { align: 'right' })

      doc.setFontSize(14).text(tEn('deposit'), padding, 75)
      doc.text(tEn('withdrawal'), startSecondColumnX, 75)
      doc.text(tEn('warning'), padding, 200)
      doc.setFont('courier', 'bold').text(depositAmount, endFirstColumnX, 75, { align: 'right' })
      doc.text(withdrawalAmount, endX, 75, { align: 'right' })

      const imgLogo = new Image()
      imgLogo.src = logo
      doc.addImage(imgLogo, 'PNG', padding, padding, 42.8625, 11.1125)

      const markSize = 23.8125
      const imgMark = new Image()
      imgMark.src = mark
      doc.addImage(imgMark, 'PNG', endX - markSize, 160, markSize, markSize)

      doc.save(`tornadocash-compliance-${this.txDepositInfo.currency}-${this.txDepositInfo.amount}.pdf`)
    },
    resetState() {
      this.loaded = false
      this.error = { type: '', msg: '' }
      this.txDepositInfo = {
        amount: null,
        currency: '',
        isSpent: false,
        timestamp: null,
        txHash: '',
        from: ''
      }
      this.txWithdrawalInfo = {
        amount: null,
        txHash: '',
        timestamp: null,
        to: '',
        nullifier: '',
        fee: null
      }
    },
    onCopy() {
      this.$store.dispatch('notice/addNoticeWithInterval', {
        notice: {
          title: 'copied',
          type: 'info'
        },
        interval: 3000
      })
    },
    hashRender: (hash) => hashRender(hash, 20, '..')
  }
}
</script>
