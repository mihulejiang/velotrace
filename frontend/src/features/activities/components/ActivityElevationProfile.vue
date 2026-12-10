<script setup lang="ts">
import { computed, ref } from 'vue'
import type uPlot from 'uplot'

import type { Units } from '@/features/activities/utils/format'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { useTrackChart } from '@/features/activities/composables/useTrackChart'
import { gradeStops } from '@/features/activities/utils/trackSegment'
import { themeColor } from '@/lib/themeColor'

/**
 * Elevation profile along the track, filled with the same grade colours as the
 * map. Hovering reports the track index under the pointer; dragging selects a
 * stretch of the route.
 */
const props = defineProps<{
  telemetry: AlignedTrackPoint[]
  units: Units
  activeIndex: number | null
  selection: readonly [number, number] | null
}>()

const emit = defineEmits<{
  'hover-index': [index: number | null]
  'select-range': [range: [number, number]]
}>()

const el = ref<HTMLElement | null>(null)

const M_PER_MI = 1609.34
const FT_PER_M = 3.28084

const data = computed<uPlot.AlignedData>(() => {
  const toDist = props.units === 'imperial' ? M_PER_MI : 1000
  const toEle = props.units === 'imperial' ? FT_PER_M : 1
  return [
    props.telemetry.map((p) => p.distanceM / toDist),
    props.telemetry.map((p) => (p.elevationM === null ? null : p.elevationM * toEle)),
  ]
})

const breaks = computed(() => props.telemetry.flatMap((p, i) => (p.breakBefore ? [i] : [])))
const stops = computed(() => gradeStops(props.telemetry))

const series = computed<uPlot.Series>(() => ({
  stroke: themeColor('--color-goal'),
  width: 1.5,
  spanGaps: true,
  fill: (u) => {
    if (stops.value.length === 0) return `${themeColor('--color-goal')}40`
    const { left, width } = u.bbox
    const gradient = u.ctx.createLinearGradient(left, 0, left + width, 0)
    for (const stop of stops.value) {
      gradient.addColorStop(stop.from, `${stop.color}b3`)
      gradient.addColorStop(stop.to, `${stop.color}b3`)
    }
    return gradient
  },
}))

useTrackChart({
  el,
  data: () => data.value,
  series: () => series.value,
  breaks: () => breaks.value,
  showXAxis: true,
  formatY: (v) => `${Math.round(v)}`,
  activeIndex: () => props.activeIndex,
  selection: () => props.selection,
  onHover: (i) => emit('hover-index', i),
  onSelect: (range) => emit('select-range', range),
})
</script>

<template>
  <div ref="el" class="size-full min-h-0" />
</template>
