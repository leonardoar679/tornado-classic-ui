<template>
  <section class="about-intro">
    <h2 class="title is-4">{{ HOME_INTRO.heading }}</h2>
    <p class="about-intro-text">{{ HOME_INTRO.text }}</p>
    <div class="columns">
      <div v-for="feature in HOME_INTRO.features" :key="feature.title" class="column">
        <h3 class="title is-6">{{ feature.title }}</h3>
        <p>{{ feature.text }}</p>
      </div>
    </div>
    <RouterLink to="/about" class="about-intro-link">{{ HOME_INTRO.linkText }} &rarr;</RouterLink>
  </section>
</template>

<script setup>
import { HOME_INTRO } from '@/constants/about.js'
</script>
