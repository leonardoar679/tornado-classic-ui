<template>
  <Teleport to="body">
    <div class="modal is-active modal-host" :class="[customClass, { 'is-shown': isShown }]">
      <div class="modal-background" @click="tryCancel('outside')" />
      <div class="animation-content" :style="contentStyle">
        <component :is="component" v-bind="componentProps" v-on="allListeners" />
      </div>
    </div>
  </Teleport>
</template>

<script>
/**
 * Host for programmatically opened modals (replacement for Buefy's ModalProgrammatic).
 * The wrapped component can close itself by emitting `close` or calling
 * `this.$parent.close()` — both conventions this codebase uses.
 *
 * Do not wrap the content in <Transition>: in Vue 3 it is backed by the stateful
 * BaseTransition component, which would become the child's `$parent` and break
 * `this.$parent.close()`. The fade is done with the `is-shown` class instead;
 * mountHost() unmounts the host 200ms after `close`, after the fade-out.
 */
export default {
  name: 'ModalHost',
  props: {
    component: { type: [Object, Function], required: true },
    componentProps: { type: Object, default: () => ({}) },
    componentListeners: { type: Object, default: () => ({}) },
    width: { type: Number, default: null },
    customClass: { type: String, default: '' },
    canCancel: { type: Boolean, default: true },
    onCancel: { type: Function, default: null }
  },
  emits: ['close'],
  data() {
    return { isShown: false, isClosing: false }
  },
  computed: {
    contentStyle() {
      return this.width ? { maxWidth: `${this.width}px` } : undefined
    },
    allListeners() {
      return { close: this.close, ...this.componentListeners }
    }
  },
  mounted() {
    document.documentElement.classList.add('is-clipped')
    document.addEventListener('keydown', this.onKeydown)
    // Wait a frame so the initial transparent state is painted, then fade in.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!this.isClosing) {
          this.isShown = true
        }
      })
    })
  },
  beforeUnmount() {
    document.documentElement.classList.remove('is-clipped')
    document.removeEventListener('keydown', this.onKeydown)
  },
  methods: {
    close() {
      if (this.isClosing) {
        return
      }
      this.isClosing = true
      this.isShown = false
      this.$emit('close')
    },
    // Buefy ModalProgrammatic used `$parent.cancel('escape')` on child close buttons.
    cancel(source) {
      this.tryCancel(source || 'escape')
    },
    tryCancel(source) {
      if (!this.canCancel || this.isClosing) {
        return
      }
      this.isClosing = true
      this.isShown = false
      if (typeof this.onCancel === 'function') {
        this.onCancel(source)
      }
      this.$emit('close')
    },
    onKeydown(event) {
      if (event.key === 'Escape') {
        this.tryCancel('escape')
      }
    }
  }
}
</script>
