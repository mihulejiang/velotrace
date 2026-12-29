<script setup lang="ts">
import { computed, ref } from 'vue'
import type uPlot from 'uplot'

import { metersToFeet, type Units } from '@/features/activities/utils/format'
import { kmToMiles } from '@/utils/units'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import i18n from '@/i18n'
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
  zoomRange?: readonly [number, number] | null
  selection: readonly [number, number] | null
}>()

const emit = defineEmits<{
  clear: []
  'hover-index': [index: number | null]
  'select-range': [range: [number, number]]
}>()

const el = ref<HTMLElement | null>(null)

const data = computed<uPlot.AlignedData>(() => {
  const imperial = props.units === 'imperial'
  return [
    props.telemetry.map((p) => (imperial ? kmToMiles(p.distanceM / 1000) : p.distanceM / 1000)),
    props.telemetry.map((p) =>
      p.elevationM === null || !imperial ? p.elevationM : metersToFeet(p.elevationM),
    ),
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
  // Grade stops are fractions of the whole ride, including while zoomed.
  const x0 = props.zoomRange ? u.valToPos(0, 'x', true) : left
  const x1 = props.zoomRange ? u.valToPos(data.value[0].at(-1)!, 'x', true) : left + width
  const gradient = u.ctx.createLinearGradient(x0, 0, x1, 0)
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
  label: () => i18n.global.t('activities.track.profile'),
  unit: () => i18n.global.t(props.units === 'imperial' ? 'units.ft' : 'units.m'),
  distanceUnit: () => i18n.global.t(props.units === 'imperial' ? 'units.mi' : 'units.km'),
  zoomRange: () => props.zoomRange ?? null,
  onClear: () => emit('clear'),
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
