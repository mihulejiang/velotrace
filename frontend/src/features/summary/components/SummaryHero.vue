<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type { SummaryBreakdownRow, SummaryTotals, SummaryViewType } from '@/features/summary/types'
import type { UnitKey } from '@/i18n'

import { Card } from '@/components/ui/card'
import CountUp from '@/features/summary/components/CountUp.vue'
import { useUnitFormat } from '@/composables/useUnitFormat'
import {
  averageSpeedKmh,
  EVEREST_M,
  MARATHON_M,
  relativeChange,
} from '@/features/summary/utils/dashboard'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  totals: SummaryTotals
  /** The previous period's totals, for the change badges (none for lifetime). */
  previous: SummaryTotals | null
  /** Sub-period rows, drawn under the distance figure. */
  rows: SummaryBreakdownRow[]
  viewType: SummaryViewType
  units: Units
  /** The period's rides, for the fastest one. */
  activities: ActivityRecord[]
  /** Days the period has run, or `null` (lifetime). */
  elapsedDays: number | null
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

interface Tile {
  key: string
  value: number
  digits: number
  unit: UnitKey | null
  /** Context line under the figure, or `null`. */
  note: string | null
  change: number | null
}

const tiles = computed<Tile[]>(() => {
  const tot = props.totals
  const prev = props.previous
  const count = tot.activityCount
  const speed = averageSpeedKmh(tot)
  const fastest = props.activities.reduce((top, a) => Math.max(top, (a.averageSpeed ?? 0) * 3.6), 0)
  const everests = tot.totalElevationGain / EVEREST_M
  const change = (pick: (x: SummaryTotals) => number | null) => {
    if (!prev) return null
    const now = pick(tot)
    const before = pick(prev)
    return now === null || before === null ? null : relativeChange(now, before)
  }
  return [
    {
      key: 'distance',
      value: toDist(tot.totalDistance),
      digits: 2,
      unit: distUnit.value,
      note:
        count > 0
          ? t('summary.dash.note.distance', {
              marathons: formatFixed(tot.totalDistance / MARATHON_M, 1),
              avg: formatFixed(toDist(tot.totalDistance / count), 1),
              unit: unitLabel(distUnit.value),
            })
          : null,
      change: change((x) => x.totalDistance),
    },
    {
      key: 'rides',
      value: count,
      digits: 0,
      unit: null,
      note:
        props.elapsedDays && count > 0
          ? t('summary.dash.note.rides', { days: formatFixed(props.elapsedDays / count, 1) })
          : null,
      change: change((x) => x.activityCount),
    },
    {
      key: 'duration',
      value: tot.totalDuration / 3600,
      digits: 1,
      unit: 'h',
      note:
        count > 0
          ? t('summary.dash.note.duration', {
              minutes: Math.round(tot.totalDuration / count / 60),
            })
          : null,
      change: change((x) => x.totalDuration),
    },
    {
      key: 'elevation',
      value: toElev(tot.totalElevationGain),
      digits: 0,
      unit: elevUnit.value,
      note:
        everests >= 0.05
          ? t('summary.dash.note.everest', { n: formatFixed(everests, 1) })
          : count > 0
            ? t('summary.dash.note.elevation', {
                avg: formatFixed(toElev(tot.totalElevationGain / count), 0),
                unit: unitLabel(elevUnit.value),
              })
            : null,
      change: change((x) => x.totalElevationGain),
    },
    {
      key: 'speed',
      value: speed === null ? 0 : toSpeed(speed),
      digits: 1,
      unit: speedUnit.value,
      note:
        fastest > 0
          ? t('summary.dash.note.speed', {
              speed: formatFixed(toSpeed(fastest), 1),
              unit: unitLabel(speedUnit.value),
            })
          : null,
      change: change(averageSpeedKmh),
    },
  ]
})

const comparison = computed(() => t(`summary.kpi.vs.${props.viewType}`))

const SPARK_W = 300
const SPARK_H = 44

/** Smooth area under the distance per bucket, for the distance card's foot. */
const spark = computed(() => {
  const values = props.rows.map((r) => r.totalDistance)
  const max = Math.max(0, ...values)
  if (values.length < 2 || max <= 0) return null
  const step = SPARK_W / (values.length - 1)
  const pts = values.map((v, i) => [i * step, SPARK_H - 3 - (v / max) * (SPARK_H - 10)] as const)
  // Catmull-Rom through the points, as cubic Béziers.
  let line = `M${pts[0]![0]},${pts[0]![1]}`
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)]!
    const p1 = pts[i]!
    const p2 = pts[i + 1]!
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    line += `C${c1[0]!.toFixed(1)},${c1[1]!.toFixed(1)} ${c2[0]!.toFixed(1)},${c2[1]!.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`
  }
  return { line, area: `${line}L${SPARK_W},${SPARK_H}L0,${SPARK_H}Z` }
})

function formatChange(value: number): string {
  return `${value >= 0 ? '+' : '−'}${Math.round(Math.abs(value) * 100)}%`
}
</script>

<template>
  <div class="grid grid-cols-2 gap-3 lg:grid-cols-[1.55fr_repeat(4,minmax(0,1fr))]">
    <Card
      v-for="(tile, index) in tiles"
      :key="tile.key"
      padding="none"
      class="dash-rise relative flex min-w-0 sm:min-h-[150px] flex-col overflow-hidden p-4 transition-[translate,border-color] duration-300 hover:-translate-y-0.5 hover:border-(--surface-border-hover)"
      :class="index === 0 && 'col-span-2 min-h-[150px] pb-11 lg:col-span-1'"
      :style="{ animationDelay: `${index * 50}ms` }"
    >
      <div class="flex items-start justify-between gap-2">
        <p class="truncate text-eyebrow">
          {{ t(`summary.dash.tile.${tile.key}`) }}
          <span class="opacity-60 max-sm:hidden"> · {{ t(`summary.dash.code.${tile.key}`) }}</span>
        </p>
        <span
          v-if="tile.change !== null"
          class="shrink-0 rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums"
          :class="
            tile.change >= 0 ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
          "
          :title="comparison"
        >
          {{ formatChange(tile.change) }}
        </span>
      </div>
      <p class="mt-auto flex items-baseline gap-1.5 pt-3 sm:pt-4">
        <CountUp
          :value="tile.value"
          :digits="tile.digits"
          :class="index === 0 ? 'text-hero' : 'text-kpi'"
        />
        <span v-if="tile.unit" class="text-unit">{{ unitLabel(tile.unit) }}</span>
      </p>
      <p class="mt-2 min-h-4 text-hint max-sm:line-clamp-2 sm:truncate">{{ tile.note }}</p>
      <svg
        v-if="index === 0 && spark"
        :viewBox="`0 0 ${SPARK_W} ${SPARK_H}`"
        preserveAspectRatio="none"
        class="pointer-events-none absolute inset-x-0 bottom-0 h-11 w-full"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="dash-spark" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.28" />
            <stop offset="100%" stop-color="var(--primary)" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path :d="spark.area" fill="url(#dash-spark)" />
        <path
          :d="spark.line"
          fill="none"
          stroke="var(--primary)"
          stroke-width="1.5"
          vector-effect="non-scaling-stroke"
        />
      </svg>
    </Card>
  </div>
</template>
