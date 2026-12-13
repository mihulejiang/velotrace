<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type { Schemas } from '@/types'
import type { SummaryBreakdownRow, SummaryTotals, SummaryViewType } from '@/features/summary/types'
import type { UnitKey } from '@/i18n'

import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { bucketRange, monthStart, shiftMonths, shiftWeeks } from '@/features/summary/utils/period'
import {
  averageSpeedKmh,
  elapsedDays as daysThrough,
  relativeChange,
} from '@/features/summary/utils/dashboard'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  totals: SummaryTotals
  /** The previous period's totals, for the change badges (none for lifetime). */
  previous: SummaryTotals | null
  loadingComparison?: boolean
  viewType: SummaryViewType
  units: Units
  /** The period's rides, for the fastest one. */
  activities: ActivityRecord[]
  /** Days the period has run, or `null` (lifetime). */
  elapsedDays: number | null
  periodStart?: string | null
  firstDayOfWeek?: Schemas['WeekDay']
  rows?: SummaryBreakdownRow[]
  previousRows?: SummaryBreakdownRow[]
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

const imperial = computed(() => props.units === 'imperial')
const distUnit = computed<UnitKey>(() => (imperial.value ? 'mi' : 'km'))
const speedUnit = computed<UnitKey>(() => (imperial.value ? 'mph' : 'kmh'))
const elevUnit = computed<UnitKey>(() => (imperial.value ? 'ft' : 'm'))

const toDist = (m: number) => (imperial.value ? kmToMiles(m / 1000) : m / 1000)
const toSpeed = (kmh: number) => (imperial.value ? kmToMiles(kmh) : kmh)
const toElev = (m: number) => (imperial.value ? m * 3.28084 : m)

// Sample both periods in elapsed calendar days. The monthly API only includes
// ridden weeks, and the first and last weeks can be shorter than seven days.
function cumulative(rows: SummaryBreakdownRow[], start: string, days: number) {
  const points = [
    {
      day: 0,
      totalDistance: 0,
      totalDuration: 0,
      totalElevationGain: 0,
      totalCalories: 0,
      activityCount: 0,
    },
  ]
  for (const row of rows) {
    const range = bucketRange(props.viewType, start, row.bucket, props.firstDayOfWeek ?? 'monday')
    const before = daysThrough(start, range.startDate, range.startDate)! - 1
    if (before >= days) break
    const last = points[points.length - 1]!
    if (before > last.day) points.push({ ...last, day: before })
    points.push({
      day: Math.min(days, daysThrough(start, range.endDate, range.endDate)!),
      totalDistance: last.totalDistance + row.totalDistance,
      totalDuration: last.totalDuration + row.totalDuration,
      totalElevationGain: last.totalElevationGain + row.totalElevationGain,
      totalCalories: last.totalCalories + row.totalCalories,
      activityCount: last.activityCount + row.activityCount,
    })
  }
  const last = points[points.length - 1]!
  if (last.day < days) points.push({ ...last, day: days })
  return points
}

const series = computed(() => {
  const { periodStart: start, viewType, rows, previousRows, elapsedDays: days } = props
  if (
    !start ||
    !days ||
    viewType === 'lifetime' ||
    !rows?.length ||
    !previousRows?.length ||
    !props.previous?.activityCount ||
    !props.totals.activityCount
  )
    return null
  const prior =
    viewType === 'week'
      ? shiftWeeks(start, -1)
      : monthStart(shiftMonths(start.slice(0, 7), viewType === 'year' ? -12 : -1))
  const previousDays = daysThrough(prior, start, start)! - 1
  return {
    current: cumulative(rows, start, days),
    previous: cumulative(previousRows, prior, previousDays),
    days: Math.max(previousDays, days),
  }
})

type Metric = (x: SummaryTotals) => number | null
function trend(pick: Metric) {
  const data = series.value
  if (!data) return null
  const samples = (rows: typeof data.current) =>
    rows.flatMap((row) => {
      const value = pick(row)
      return value === null ? [] : [{ day: row.day, value }]
    })
  const current = samples(data.current)
  const previous = samples(data.previous)
  if (current.length < 2 || previous.length < 2) return null
  const peak = Math.max(...current.concat(previous).map((point) => point.value))
  if (!peak) return null
  const line = (points: typeof current) =>
    points.map(({ day, value }) => day + ',' + (19 - (value / peak) * 18)).join(' ')
  return { current: line(current), previous: line(previous), days: data.days }
}

interface Tile {
  key: string
  value: number | null
  digits: number
  unit: UnitKey | null
  /** Context line under the figure, or `null`. */
  note: string | null
  change: number | null
  trend: ReturnType<typeof trend>
}

const tiles = computed<Tile[]>(() => {
  const tot = props.totals
  const prev = props.previous
  const count = tot.activityCount
  const speed = averageSpeedKmh(tot)
  const fastest = props.activities.reduce((top, a) => Math.max(top, (a.averageSpeed ?? 0) * 3.6), 0)
  const compare = (pick: Metric) => {
    if (!prev) return { change: null, trend: null }
    const now = pick(tot)
    const before = pick(prev)
    return {
      change: now === null || before === null ? null : relativeChange(now, before),
      trend: trend(pick),
    }
  }
  return [
    {
      key: 'distance',
      value: toDist(tot.totalDistance),
      digits: 2,
      unit: distUnit.value,
      note:
        count > 1
          ? t('summary.dash.note.distance', {
              avg: formatFixed(toDist(tot.totalDistance / count), 1),
              unit: unitLabel(distUnit.value),
            })
          : null,
      ...compare((x) => x.totalDistance),
    },
    {
      key: 'rides',
      value: count,
      digits: 0,
      unit: null,
      note:
        props.elapsedDays && count > 1
          ? t('summary.dash.note.rides', { days: formatFixed(props.elapsedDays / count, 1) })
          : null,
      ...compare((x) => x.activityCount),
    },
    {
      key: 'duration',
      value: tot.totalDuration / 3600,
      digits: 1,
      unit: 'h',
      note:
        count > 1
          ? t('summary.dash.note.duration', {
              minutes: Math.round(tot.totalDuration / count / 60),
            })
          : null,
      ...compare((x) => x.totalDuration),
    },
    {
      key: 'elevation',
      value: toElev(tot.totalElevationGain),
      digits: 0,
      unit: elevUnit.value,
      note:
        count > 1
          ? t('summary.dash.note.elevation', {
              avg: formatFixed(toElev(tot.totalElevationGain / count), 0),
              unit: unitLabel(elevUnit.value),
            })
          : null,
      ...compare((x) => x.totalElevationGain),
    },
    {
      key: 'speed',
      value: speed === null ? null : toSpeed(speed),
      digits: 1,
      unit: speed === null ? null : speedUnit.value,
      note:
        count > 1 && fastest > 0
          ? t('summary.dash.note.speed', {
              speed: formatFixed(toSpeed(fastest), 1),
              unit: unitLabel(speedUnit.value),
            })
          : null,
      ...compare(averageSpeedKmh),
    },
  ]
})

const comparison = computed(() => t(`summary.kpi.vs.${props.viewType}`))

function formatChange(value: number): string {
  return `${value >= 0 ? '+' : '−'}${Math.round(Math.abs(value) * 100)}%`
}
</script>

<template>
  <Card padding="none" class="overflow-hidden">
    <dl class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-[1.5fr_repeat(4,minmax(0,1fr))]">
      <div
        v-for="(tile, index) in tiles"
        :key="tile.key"
        class="flex min-w-0 flex-col gap-1.5 border-border p-3 max-[360px]:px-2 sm:p-4"
        :class="[
          index === 0 ? 'col-span-full lg:col-span-1' : 'border-t lg:border-t-0 lg:border-s',
          index > 0 && index % 2 === 0 && 'border-s',
          index === 3 && 'sm:border-s',
        ]"
      >
        <dt
          class="flex flex-wrap items-baseline justify-between gap-x-1 text-meta font-medium text-muted-foreground"
        >
          {{ t(`summary.dash.tile.${tile.key}`) }}
          <span
            v-if="tile.change !== null"
            class="inline-flex items-center gap-1 text-micro tabular-nums"
            :class="tile.change >= 0 && 'text-primary'"
            :title="comparison"
          >
            <span :class="index === 0 ? 'text-muted-foreground' : 'sr-only'">{{ comparison }}</span>
            {{ formatChange(tile.change) }}
          </span>
        </dt>
        <dd class="flex flex-wrap items-baseline gap-x-1.5 gap-y-1">
          <span
            :class="
              index === 0
                ? 'text-kpi text-primary sm:text-display sm:font-semibold'
                : 'text-metric font-semibold'
            "
          >
            {{ tile.value === null ? '—' : formatFixed(tile.value, tile.digits) }}
          </span>
          <span v-if="tile.unit" class="text-unit">{{ unitLabel(tile.unit) }}</span>
        </dd>
        <dd v-if="tile.note" class="text-hint text-balance break-keep">{{ tile.note }}</dd>
        <dd v-if="tile.trend" class="mt-auto">
          <svg
            class="h-5 w-full overflow-visible"
            :viewBox="`0 0 ${tile.trend.days} 20`"
            preserveAspectRatio="none"
            fill="none"
            stroke-linecap="round"
            stroke-linejoin="round"
            role="img"
            :aria-label="t('summary.kpi.trend', { metric: t(`summary.dash.tile.${tile.key}`) })"
          >
            <title>
              {{ t('summary.kpi.trend', { metric: t(`summary.dash.tile.${tile.key}`) }) }}
            </title>
            <polyline
              :points="tile.trend.previous"
              class="stroke-muted-foreground/65"
              stroke-dasharray="3 4"
              vector-effect="non-scaling-stroke"
            />
            <polyline
              :points="tile.trend.current"
              class="stroke-primary"
              stroke-width="1.75"
              vector-effect="non-scaling-stroke"
            />
          </svg>
        </dd>
        <dd v-else-if="loadingComparison && totals.activityCount > 0" class="mt-auto">
          <Skeleton class="h-5 w-full" />
        </dd>
      </div>
    </dl>
  </Card>
</template>
