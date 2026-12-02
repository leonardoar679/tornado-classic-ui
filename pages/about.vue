<template>
  <article class="about">
    <header class="about-header">
      <h1 class="title is-size-1 is-size-2-mobile is-spaced">What is <span>Tornado Cash</span>?</h1>
      <p class="about-lead">{{ ABOUT_INTRO }}</p>
    </header>

    <section v-for="section in ABOUT_SECTIONS" :id="section.id" :key="section.id" class="about-section">
      <h2 class="title is-4">{{ section.title }}</h2>

      <p v-for="(paragraph, i) in section.paragraphs || []" :key="i">{{ paragraph }}</p>

      <ol v-if="section.steps" class="about-steps">
        <li v-for="step in section.steps" :key="step.title">
          <strong>{{ step.title }}.</strong> {{ step.text }}
        </li>
      </ol>

      <ul v-if="section.list" class="about-list">
        <li v-for="item in section.list" :key="item">{{ item }}</li>
      </ul>

      <p v-if="section.link">
        <RouterLink :to="section.link.to">{{ section.link.text }} &rarr;</RouterLink>
      </p>
    </section>

    <section id="faq" class="about-section">
      <h2 class="title is-4">Frequently asked questions</h2>
      <div v-for="item in ABOUT_FAQ" :key="item.question" class="about-faq">
        <h3 class="title is-6">{{ item.question }}</h3>
        <p>{{ item.answer }}</p>
      </div>
    </section>

    <p class="about-disclaimer">{{ ABOUT_DISCLAIMER }}</p>
  </article>
</template>

<script setup>
import { ABOUT_DISCLAIMER, ABOUT_FAQ, ABOUT_INTRO, ABOUT_SECTIONS } from '@/constants/about.js'
</script>
