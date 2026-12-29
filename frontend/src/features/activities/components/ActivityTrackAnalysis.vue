<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { ActivityType } from '@/features/activities/types'
import { cadenceUnitLabel, type Units } from '@/features/activities/utils/format'
import type {
  AlignedTrackPoint,
  TrackMetricSummary,
} from '@/features/activities/utils/trackTelemetry'

import ActivityMetricTrack from '@/features/activities/components/ActivityMetricTrack.vue'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { kmToMiles } from '@/utils/units'
import { themeColor } from '@/lib/themeColor'

/**
 * Speed, heart rate, power, cadence and grade stacked against distance, one
 * small chart each, all sharing the elevation profile's cursor and selection.
 */
const props = defineProps<{
  summary: TrackMetricSummary
  telemetry: AlignedTrackPoint[]
  units: Units
  activityType?: ActivityType | null
  activeIndex: number | null
  hasProfile?: boolean
  zoomRange?: readonly [number, number] | null
  selection: readonly [number, number] | null
}>()

const emit = defineEmits<{
  clear: []
  'hover-index': [index: number | null]
  'select-range': [range: [number, number]]
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

const breaks = computed(() => props.telemetry.flatMap((p, i) => (p.breakBefore ? [i] : [])))
const distance = computed(() => {
  const imperial = props.units === 'imperial'
  return props.telemetry.map((p) => (imperial ? kmToMiles(p.distanceM / 1000) : p.distanceM / 1000))
})

interface TrackDef {
  key: string
  label: string
  unit: string
  color: string
  digits: number
  values: (number | null)[]
  /** Average over the selection, computed the way the activity's own average is. */
  average: () => number | null
  maximum: () => number | null
  samplePeak?: () => number | null
}

// Resolve summaries at render time so selecting a range preserves each full series.
const tracks = computed<TrackDef[]>(() => {
  const pts = props.telemetry
  const imperial = props.units === 'imperial'
  const speed = (kmh: number | null) => (kmh === null || !imperial ? kmh : kmToMiles(kmh))
  const defs: TrackDef[] = [
    {
      key: 'speed',
      label: t('activities.streams.speed'),
      unit: unitLabel(imperial ? 'mph' : 'kmh'),
      color: themeColor('--color-info'),
      digits: 1,
      values: pts.map((p) => speed(p.speedKmh)),
      average: () => speed(props.summary.avgSpeedKmh),
      maximum: () => speed(props.summary.maxSpeedKmh),
      samplePeak: () => speed(props.summary.sampledSpeedPeakKmh),
    },
    {
      key: 'hr',
      label: t('activities.streams.heartRate'),
      unit: unitLabel('bpm'),
      color: themeColor('--color-hr'),
      digits: 0,
      values: pts.map((p) => p.hr),
      average: () => props.summary.avgHr,
      maximum: () => props.summary.maxHr,
    },
    {
      key: 'power',
      label: t('activities.streams.power'),
      unit: unitLabel('w'),
      color: themeColor('--color-effort'),
      digits: 0,
      values: pts.map((p) => p.power),
      average: () => props.summary.avgPower,
      maximum: () => props.summary.maxPower,
    },
    {
      key: 'cadence',
      label: t('activities.streams.cadence'),
      unit: unitLabel(cadenceUnitLabel(props.activityType ?? 'ride')),
      color: themeColor('--color-cadence'),
      digits: 0,
      values: pts.map((p) => p.cadence),
      average: () => props.summary.avgCadence,
      maximum: () => props.summary.maxCadence,
    },
  ]
  return defs.filter((d) => d.values.some((v) => v !== null))
})
</script>

<template>
  <div v-if="tracks.length > 0" class="flex flex-col gap-3">
    <ActivityMetricTrack
      v-for="(track, i) in tracks"
      :key="track.key"
      :label="track.label"
      :unit="track.unit"
      :recorded-speed-peak="track.key === 'speed' && summary.recordedSpeedPeak"
      :show-x-axis="!hasProfile && i === 0"
      :distance-unit="unitLabel(units === 'imperial' ? 'mi' : 'km')"
      :zoom-range="zoomRange"
      @clear="emit('clear')"
      :color="track.color"
      :digits="track.digits"
      :distance="distance"
      :breaks="breaks"
      :values="track.values"
      :average="track.average()"
      :maximum="track.maximum()"
      :sample-peak="track.samplePeak?.()"
      :active-index="activeIndex"
      :selection="selection"
      @hover-index="emit('hover-index', $event)"
      @select-range="emit('select-range', $event)"
    />
  </div>
</template>
