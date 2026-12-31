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
  distanceUnit: string
  showXAxis: boolean
  recordedSpeedPeak?: boolean
  samplePeak?: number | null
  zoomRange?: readonly [number, number] | null
  color: string
  /** Distance column in display units, one entry per track point. */
  distance: number[]
  breaks: number[]
  values: (number | null)[]
  /** Average over the selected range when the metric has a better one than the sample mean. */
  average: number | null
  /** Maximum original reading over the same range. */
  maximum: number | null
  /** Decimal places for the tick and summary values. */
  digits: number
  activeIndex: number | null
  selection: readonly [number, number] | null
}>()

const emit = defineEmits<{
  clear: []
  'hover-index': [index: number | null]
  'select-range': [range: [number, number]]
}>()

const el = ref<HTMLElement | null>(null)

const data = computed<uPlot.AlignedData>(() => [props.distance, props.values])
const segmentStarts = computed(() => new Set(props.breaks))
const isolatedPoints = computed(() =>
  props.values.flatMap((v, i, values) =>
    v !== null &&
    (values[i - 1] == null || segmentStarts.value.has(i)) &&
    (values[i + 1] == null || segmentStarts.value.has(i + 1))
      ? [i]
      : [],
  ),
)
const series = computed<uPlot.Series>(() => ({
  stroke: props.color,
  width: 1.5,
  spanGaps: false,
  points: {
    show: true,
    size: 4,
    filter: () => isolatedPoints.value,
  },
  fill: `${props.color}22`,
}))

/** The hovered or marked value stays separate from a selected segment's totals. */
const current = computed(() => {
  const i = props.activeIndex
  const v = i === null ? null : props.values[i]
  return v === null || v === undefined ? null : v
})

useTrackChart({
  el,
  data: () => data.value,
  series: () => series.value,
  breaks: () => props.breaks,
  showXAxis: props.showXAxis,
  label: () => props.label,
  unit: () => props.unit,
  distanceUnit: () => props.distanceUnit,
  zoomRange: () => props.zoomRange ?? null,
  onClear: () => emit('clear'),
  formatY: (v) => v.toFixed(props.digits),
  activeIndex: () => props.activeIndex,
  selection: () => props.selection,
  onHover: (i) => emit('hover-index', i),
  onSelect: (range) => emit('select-range', range),
})
</script>

<template>
  <div class="@container flex flex-col gap-1">
    <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-meta tabular-nums">
      <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
        <span class="size-2 rounded-full" :style="{ backgroundColor: color }" aria-hidden="true" />
        {{ label }}
      </span>
      <span
        v-if="current !== null"
        class="rounded-badge bg-primary/10 px-2 font-medium whitespace-nowrap text-primary"
        :class="!selection && 'ms-auto'"
        >{{ current.toFixed(digits) }} {{ unit }}</span
      >
      <span
        v-if="(current === null || selection) && (average !== null || maximum !== null)"
        class="ms-auto flex flex-wrap items-baseline justify-end gap-x-1 text-muted-foreground"
        :class="selection && '@max-[22rem]:basis-full'"
      >
        <span class="whitespace-nowrap">
          {{ $t('activities.track.avg') }}
          <span class="font-medium text-foreground">{{ average?.toFixed(digits) ?? '—' }}</span>
        </span>
        <span class="whitespace-nowrap">
          · {{ $t(recordedSpeedPeak ? 'activities.track.recordedMax' : 'activities.track.max') }}
          <span class="font-medium text-foreground">{{ maximum?.toFixed(digits) ?? '—' }}</span>
          {{ unit }}
        </span>
      </span>
    </div>
    <p
      v-if="
        recordedSpeedPeak &&
        samplePeak != null &&
        samplePeak.toFixed(digits) !== maximum?.toFixed(digits)
      "
      class="text-end text-hint tabular-nums"
    >
      {{ $t('activities.track.samplePeak', { value: samplePeak.toFixed(digits), unit }) }}
    </p>
    <div ref="el" class="w-full min-w-0" :class="showXAxis ? 'h-30' : 'h-24'" />
  </div>
</template>
