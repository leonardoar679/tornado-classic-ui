<template>
  <NuxtLoadingIndicator color="#94febf" :height="5" />
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>

<script setup>
import { useSeoHead } from '@/composables/seoHead.js'

const route = useRoute()
useSeoHead(() => route.path)
</script>
