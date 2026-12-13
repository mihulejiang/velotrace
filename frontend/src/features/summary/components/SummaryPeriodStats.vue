<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { HeartPulse, Mountain, RotateCw, Zap } from '@lucide/vue'

import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import type { ActivitySummary } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import { formatSummaryDistance } from '../utils/summaryFormat'
import { toLocalDateString } from '@/local/compute/metrics'
import type { PeriodRange } from '../utils/period'
import { formatDateSpan, parseIsoDate, toIsoDate } from '@/utils/datetime'
import { formatFixed, formatNumber } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  activities: ActivitySummary[]
  start: string
  end: string
  units: Units
  selection?: PeriodRange | null
}>()
const emit = defineEmits<{ pick: [date: string] }>()

const { t, locale } = useI18n()
const { unitLabel, formatMetric, withUnit } = useUnitFormat()

// Month summaries only contain weekly buckets. Use each ride's local date in both views.
const days = computed(() => {
  const distances = new Map<string, number>()
  for (const ride of props.activities) {
    if (!ride.startTime) return []
    // Match SQLite's FIT offsets and the server's UTC fallback for rides without a timezone.
    const iso = toLocalDateString(ride.startTime, ride.timezone ?? 'UTC')
    if (iso < props.start || iso > props.end) return []
    distances.set(iso, (distances.get(iso) ?? 0) + ride.distance)
  }
  const end = parseIsoDate(props.end)
  const result = []
  for (
    const date = parseIsoDate(props.start);
    date <= end;
    date.setUTCDate(date.getUTCDate() + 1)
  ) {
    const iso = toIsoDate(date)
    result.push({ iso, distance: distances.get(iso) ?? null })
  }
  return result
})
const ridden = computed(() => days.value.filter((day) => day.distance !== null))
const maxDistance = computed(() => Math.max(1, ...days.value.map((day) => day.distance ?? 0)))
const selected = ref<number | null>(null)
watch([days, () => props.selection], () => {
  selected.value = null
})
const index = computed(() => {
  if (selected.value !== null) return selected.value
  const pinned = props.selection
    ? days.value.findIndex((day) => day.iso === props.selection?.startDate)
    : -1
  return pinned >= 0
    ? pinned
    : days.value.reduce((latest, day, i) => (day.distance !== null ? i : latest), 0)
})
function pickDay() {
  const day = days.value[index.value]
  if (day) emit('pick', day.iso)
}
const readout = computed(() => {
  const day = days.value[index.value]
  if (!day) return ''
  const date = new Intl.DateTimeFormat(locale.value, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(parseIsoDate(day.iso))
  const distance =
    day.distance === null
      ? t('summary.calendar.noActivity')
      : formatMetric(formatSummaryDistance(day.distance, props.units))
  return `${date} · ${distance}`
})
// Keep a selected week's span visible until the rider inspects another day.
const span = computed(() => {
  const range = props.selection
  if (!range || selected.value !== null || range.startDate === range.endDate) return null
  const included = days.value.filter(({ iso }) => range.startDate <= iso && iso <= range.endDate)
  const total = included.reduce((sum, day) => sum + (day.distance ?? 0), 0)
  const label = formatDateSpan(range.startDate, range.endDate, locale.value, 'numeric')
  const distance = formatMetric(formatSummaryDistance(total, props.units))
  return { label: label + ' · ' + distance, ...range }
})
function highlighted(iso: string, i: number) {
  return span.value ? iso >= span.value.startDate && iso <= span.value.endDate : i === index.value
}
const ticks = computed(() => {
  const weekly = days.value.length === 7
  const label = new Intl.DateTimeFormat(locale.value, {
    timeZone: 'UTC',
    ...(weekly ? { weekday: 'short' } : { day: 'numeric' }),
  })
  return days.value.map(({ iso }, i) =>
    weekly || (i % 7 === 0 && i < days.value.length - 3) || i === days.value.length - 1
      ? label.format(parseIsoDate(iso))
      : '',
  )
})

function inspectDay(event: PointerEvent): void {
  if (event.pointerType !== 'mouse' || event.buttons) return
  const { left, width } = (event.currentTarget as HTMLInputElement).getBoundingClientRect()
  const day = Math.floor(((event.clientX - left) / width) * days.value.length)
  selected.value = Math.min(days.value.length - 1, Math.max(0, day))
}

const sensors = [
  {
    average: 'averageHr',
    peak: 'maxHr',
    label: 'activities.metrics.avgHr',
    unit: 'bpm',
    icon: HeartPulse,
    color: 'text-hr',
  },
  {
    average: 'averagePower',
    peak: 'maxPower',
    label: 'activities.metrics.avgPower',
    unit: 'w',
    icon: Zap,
    color: 'text-effort',
  },
  {
    average: 'averageCadence',
    peak: 'maxCadence',
    label: 'activities.metrics.avgCadence',
    unit: 'rpm',
    icon: RotateCw,
    color: 'text-cadence',
  },
] as const

const metrics = computed(() => {
  const values = []
  for (const sensor of sensors) {
    let seconds = 0
    let weighted = 0
    let count = 0
    let peak = 0
    for (const ride of props.activities) {
      const value = ride[sensor.average]
      const time = ride.totalTimerTime
      if (
        value === null ||
        value < 0 ||
        (sensor.average === 'averageHr' && value === 0) ||
        time === null ||
        time <= 0
      ) {
        continue
      }
      seconds += time
      weighted += value * time
      count++
      peak = Math.max(peak, ride[sensor.peak] ?? 0)
    }
    if (seconds === 0) continue
    values.push({
      label: sensor.label,
      icon: sensor.icon,
      color: sensor.color,
      title: t('summary.dash.periodStats.weighted'),
      value: formatNumber(weighted / seconds),
      suffix: unitLabel(sensor.unit),
      count,
      peak: peak > 0 ? withUnit(formatNumber(peak), sensor.unit) : null,
    })
  }
  const climbs = props.activities.filter((ride) => ride.distance > 0 && ride.elevationGain !== null)
  if (climbs.length > 0) {
    const km = climbs.reduce((sum, ride) => sum + ride.distance, 0) / 1000
    const elevation = climbs.reduce((sum, ride) => sum + ride.elevationGain!, 0)
    const imperial = props.units === 'imperial'
    values.push({
      label: 'summary.dash.periodStats.climb',
      icon: Mountain,
      color: 'text-goal',
      title: undefined,
      value: formatFixed(imperial ? (elevation * 3.28084) / kmToMiles(km) : elevation / km, 1),
      suffix: `${unitLabel(imperial ? 'ft' : 'm')}/${unitLabel(imperial ? 'mi' : 'km')}`,
      count: climbs.length,
      peak: null,
    })
  }
  return values
})
</script>

<template>
  <Card
    v-if="ridden.length || metrics.length"
    class="flex min-w-0 flex-col gap-3 sm:p-4 lg:flex-row lg:items-center lg:gap-6"
  >
    <div v-if="ridden.length" class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 max-[360px]:gap-x-1">
        <h2 class="text-item-title max-[360px]:text-meta">
          {{ t('summary.dash.periodStats.rideDays', ridden.length) }}
        </h2>
        <span class="text-meta tabular-nums">{{ span?.label ?? readout }}</span>
      </div>
      <div
        class="relative mt-1 flex flex-col gap-1 rounded-input pt-1 focus-within:ring-2 focus-within:ring-ring"
      >
        <div class="flex h-8 items-end justify-between gap-0.5" aria-hidden="true">
          <span
            v-for="(day, i) in days"
            :key="day.iso"
            class="flex h-full min-w-0 flex-1 items-end justify-center rounded-sm"
            :class="highlighted(day.iso, i) && 'bg-primary/10'"
          >
            <span
              class="block min-h-1 w-full max-w-8 rounded-sm transition-colors"
              :class="
                highlighted(day.iso, i)
                  ? 'bg-primary'
                  : day.distance !== null
                    ? 'bg-primary/55'
                    : 'bg-muted-foreground/20'
              "
              :style="{ height: `${((day.distance ?? 0) / maxDistance) * 100}%` }"
            />
          </span>
        </div>
        <div class="flex gap-0.5 text-micro tabular-nums text-muted-foreground" aria-hidden="true">
          <span
            v-for="(tick, i) in ticks"
            :key="i"
            class="flex min-w-0 flex-1 justify-center whitespace-nowrap"
            :class="days.length !== 7 && 'first:justify-start last:justify-end'"
            >{{ tick }}</span
          >
        </div>
        <input
          type="range"
          class="absolute inset-0 size-full cursor-crosshair appearance-none opacity-0"
          :style="{ '--day-width': `${100 / days.length}%` }"
          min="0"
          :max="days.length - 1"
          :value="index"
          :aria-label="t('summary.dash.periodStats.daily')"
          :aria-valuetext="readout"
          @pointermove="inspectDay"
          @pointerleave="$event.pointerType === 'mouse' && (selected = null)"
          @pointerup="$event.button === 0 && pickDay()"
          @click="$event.detail === 0 && pickDay()"
          @keydown.enter.prevent="pickDay"
          @keydown.space.prevent="pickDay"
          @input="selected = ($event.target as HTMLInputElement).valueAsNumber"
        />
      </div>
    </div>
    <dl
      v-if="metrics.length"
      class="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-flow-col sm:grid-cols-none sm:auto-cols-fr"
      :class="
        ridden.length > 0 && 'border-t pt-3 lg:w-3/5 lg:border-s lg:border-t-0 lg:ps-6 lg:pt-0'
      "
    >
      <div v-for="metric in metrics" :key="metric.label" class="flex flex-col gap-1">
        <dt class="flex items-center gap-1.5 text-meta text-muted-foreground" :title="metric.title">
          <component
            :is="metric.icon"
            class="size-4 shrink-0"
            :class="metric.color"
            aria-hidden="true"
          />
          {{ t(metric.label) }}
        </dt>
        <dd class="flex flex-wrap items-baseline gap-x-1">
          <span class="text-metric font-medium">{{ metric.value }}</span>
          <span class="text-unit">{{ metric.suffix }}</span>
        </dd>
        <dd v-if="metric.count < activities.length" class="text-hint">
          {{
            t('summary.dash.periodStats.coverage', {
              count: metric.count,
              total: activities.length,
            })
          }}
        </dd>
        <dd v-else-if="metric.peak" class="text-hint">
          {{ t('summary.dash.periodStats.peak', { metric: metric.peak }) }}
        </dd>
      </div>
    </dl>
  </Card>
</template>

<style scoped>
/* One thumb spans one day so the native range and the visible columns share hit areas. */
input::-webkit-slider-thumb {
  appearance: none;
  width: var(--day-width);
  height: 100%;
}
input::-moz-range-thumb {
  width: var(--day-width);
  height: 100%;
}
</style>
