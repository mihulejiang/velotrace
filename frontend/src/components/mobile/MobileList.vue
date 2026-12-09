<script setup lang="ts">
import { kList } from 'konsta/vue'

/** Phone grouped list: Konsta's iOS list on the app's card surface, rounded like the app's cards. */
</script>

<template>
  <kList
    strong
    :colors="{ strongBgIos: 'bg-card' }"
    class="!my-0 overflow-hidden rounded-card border border-border"
  >
    <slot />
  </kList>
</template>
