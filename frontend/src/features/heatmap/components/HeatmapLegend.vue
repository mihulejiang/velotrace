<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { heatGradient } from '../utils/heatRibbon'

defineProps<{ maximum: number; count?: number }>()
const { t } = useI18n()
</script>

<template>
  <span class="relative flex w-24 shrink-0 flex-col gap-1.5 lg:w-28 xl:w-32" role="status">
    <slot />
    <span
      class="flex items-center justify-between gap-1 text-micro whitespace-nowrap text-muted-foreground tabular-nums lg:text-hint"
    >
      <span :class="count != null && 'text-foreground'">{{
        count == null
          ? t('activities.heatmap.lines3d.legendTitle')
          : t('activities.heatmap.lines3d.hovered', { count })
      }}</span>
      <span>{{ maximum === 1 ? 1 : '1 – ' + maximum }}</span>
    </span>
    <span class="h-1 rounded-full" :style="{ background: heatGradient(maximum) }" />
  </span>
</template>
