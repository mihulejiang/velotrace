<script setup lang="ts">
import { computed, ref } from 'vue'
import type uPlot from 'uplot'

import type { Units } from '@/features/activities/utils/format'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { useTrackChart } from '@/features/activities/composables/useTrackChart'
import { gradeStops } from '@/features/activities/utils/trackSegment'
import { elevationRamp } from '@/utils/rideRibbon/heatColor'
import { themeColor } from '@/lib/themeColor'

/**
 * The overview matches the elevation ribbon. Analysis uses the map's grade colours.
 */
const props = defineProps<{
  byGrade: boolean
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

const extent = computed(() => {
  let low = Infinity,
    high = -Infinity
  for (const value of data.value[1]!) {
    if (value == null) continue
    low = Math.min(low, value)
    high = Math.max(high, value)
  }
  return { low, high }
})

function altitudeGradient(u: uPlot, fill: boolean) {
  const { low, high } = extent.value
  if (!(high > low)) return elevationRamp[0]! + (fill ? '44' : '')
  const gradient = u.ctx.createLinearGradient(
    0,
    u.valToPos(low, 'y', true),
    0,
    u.valToPos(high, 'y', true),
  )
  elevationRamp.forEach((color, i) => {
    const t = i / (elevationRamp.length - 1)
    const opacity = Math.round(48 + 105 * t)
    gradient.addColorStop(t, color + (fill ? opacity.toString(16) : ''))
  })
  return gradient
}

function gradeGradient(u: uPlot) {
  if (stops.value.length === 0) return altitudeGradient(u, true)
  const { left, width } = u.bbox
  const gradient = u.ctx.createLinearGradient(left, 0, left + width, 0)
  for (const stop of stops.value) {
    // Blend either side of a grade change without moving the measured samples.
    const fade = Math.min((stop.to - stop.from) * 0.45, 0.012)
    gradient.addColorStop(stop.from + fade, `${stop.color}b3`)
    gradient.addColorStop(stop.to - fade, `${stop.color}b3`)
  }
  return gradient
}

const series = computed<uPlot.Series>(() => ({
  stroke: props.byGrade ? themeColor('--color-goal') : (u) => altitudeGradient(u, false),
  width: 1.5,
  spanGaps: true,
  fill: props.byGrade ? gradeGradient : (u) => altitudeGradient(u, true),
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
