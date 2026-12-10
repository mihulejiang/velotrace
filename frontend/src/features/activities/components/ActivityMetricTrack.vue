<script setup lang="ts">
import { computed, ref } from 'vue'
import type uPlot from 'uplot'

import { useTrackChart } from '@/features/activities/composables/useTrackChart'

/**
 * One metric (speed, heart rate, power, …) plotted against distance. Shares its
 * cursor and selection with the elevation profile and the other metric tracks.
 */
const props = defineProps<{
  label: string
  unit: string
  color: string
  /** Distance column in display units, one entry per track point. */
  distance: number[]
  values: (number | null)[]
  /** Average over the selected range when the metric has a better one than the sample mean. */
  average?: number | null
  /** Decimal places for the tick and summary values. */
  digits: number
  activeIndex: number | null
  selection: readonly [number, number] | null
}>()

const emit = defineEmits<{
  'hover-index': [index: number | null]
  'select-range': [range: [number, number]]
}>()

const el = ref<HTMLElement | null>(null)

const data = computed<uPlot.AlignedData>(() => [props.distance, props.values])
const series = computed<uPlot.Series>(() => ({
  stroke: props.color,
  width: 1.5,
  spanGaps: true,
  fill: `${props.color}22`,
}))

/** Average and maximum over the selected range, or the whole track without one. */
const summary = computed(() => {
  const [from, to] = props.selection ?? [0, props.values.length - 1]
  let sum = 0
  let count = 0
  let max: number | null = null
  for (let i = from; i <= to; i += 1) {
    const v = props.values[i]
    if (v === null || v === undefined) continue
    sum += v
    count += 1
    if (max === null || v > max) max = v
  }
  return count > 0 ? { avg: props.average ?? sum / count, max: max! } : null
})

/** The hovered or marked value, shown in place of the summary while pointing at the track. */
const current = computed(() => {
  const i = props.activeIndex
  const v = i === null ? null : props.values[i]
  return v === null || v === undefined ? null : v
})

useTrackChart({
  el,
  data: () => data.value,
  series: () => series.value,
  showXAxis: false,
  formatY: (v) => v.toFixed(props.digits),
  activeIndex: () => props.activeIndex,
  selection: () => props.selection,
  onHover: (i) => emit('hover-index', i),
  onSelect: (range) => emit('select-range', range),
})
</script>

<template>
  <div class="flex flex-col gap-1">
    <div class="flex items-baseline justify-between gap-2 text-meta">
      <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
        <span class="size-2 rounded-full" :style="{ backgroundColor: color }" aria-hidden="true" />
        {{ label }}
      </span>
      <span class="tabular-nums text-muted-foreground">
        <template v-if="current !== null">
          <span class="font-medium text-foreground">{{ current.toFixed(digits) }}</span> {{ unit }}
        </template>
        <template v-else-if="summary">
          {{ $t('activities.track.avg') }}
          <span class="font-medium text-foreground">{{ summary.avg.toFixed(digits) }}</span>
          · {{ $t('activities.track.max') }}
          <span class="font-medium text-foreground">{{ summary.max.toFixed(digits) }}</span>
          {{ unit }}
        </template>
      </span>
    </div>
    <div ref="el" class="h-24 w-full min-w-0" />
  </div>
</template>
