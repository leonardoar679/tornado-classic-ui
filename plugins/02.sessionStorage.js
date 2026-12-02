import { soliditySha3 } from 'web3-utils'

let isSessionStorageEnabled = null

try {
  window.sessionStorage.setItem('test', 'test')
  window.sessionStorage.removeItem('test')
  isSessionStorageEnabled = true
} catch (e) {
  isSessionStorageEnabled = false
}

const setItem = (key, value) => {
  if (isSessionStorageEnabled) {
    window.sessionStorage.setItem(
      soliditySha3(key),
      JSON.stringify({
        data: value,
        timeStamp: Date.now()
      })
    )
  }
}

const getItem = (key) => {
  if (isSessionStorageEnabled) {
    const value = window.sessionStorage.getItem(soliditySha3(key))

    try {
      return JSON.parse(String(value))
    } catch (err) {
      return value
    }
  }
  return undefined
}

const removeItem = (key) => {
  if (isSessionStorageEnabled) {
    return window.sessionStorage.removeItem(soliditySha3(key))
  }
}

// Removes only the entries this helper created (keys are soliditySha3 hashes): the layout
// clears it on every load when there is no note account, which must not wipe other
// features' session data (e.g. the Nova account key).
const OWN_KEY = /^0x[0-9a-f]{64}$/

const clear = () => {
  if (isSessionStorageEnabled) {
    Object.keys(window.sessionStorage)
      .filter((key) => OWN_KEY.test(key))
      .forEach((key) => window.sessionStorage.removeItem(key))
  }
}

const subscribe = (key, originalListener) => {
  const listener = (event) => {
    if (event.storageArea === window.sessionStorage && event.key === key) {
      originalListener(event.newValue, event.oldValue)
    }
  }
  window.addEventListener('storage', listener, false)
  return listener
}

const unsubscribe = (listener) => {
  window.removeEventListener('storage', listener, false)
}

export default defineNuxtPlugin((nuxtApp) => {
  const sessionStorage = {
    setItem,
    getItem,
    removeItem,
    clear,
    subscribe,
    unsubscribe
  }

  nuxtApp.provide('sessionStorage', sessionStorage)
})
