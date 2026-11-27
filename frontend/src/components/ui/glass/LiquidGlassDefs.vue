<script setup lang="ts">
import { onMounted } from 'vue'

import { enableLiquidGlass, LIQUID_FILTER_ID, LIQUID_MAP_URI } from './liquidGlass'

onMounted(() => {
  enableLiquidGlass()
})
</script>

<template>
  <!-- The SVG filter `.glass-liquid` elements refract their backdrop through (Chromium only). -->
  <svg
    class="pointer-events-none absolute size-0 overflow-hidden"
    aria-hidden="true"
    focusable="false"
  >
    <filter
      :id="LIQUID_FILTER_ID"
      x="0"
      y="0"
      width="100%"
      height="100%"
      color-interpolation-filters="sRGB"
    >
      <feImage
        :href="LIQUID_MAP_URI"
        x="0"
        y="0"
        width="100%"
        height="100%"
        preserveAspectRatio="none"
        result="map"
      />
      <feDisplacementMap
        in="SourceGraphic"
        in2="map"
        scale="30"
        xChannelSelector="R"
        yChannelSelector="G"
      />
    </filter>
  </svg>
</template>
