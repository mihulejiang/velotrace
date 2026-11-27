<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'

import type { Units } from '@/features/activities/utils/format'
import type { SummaryBreakdownRow, SummaryTotals, SummaryViewType } from '@/features/summary/types'

import { useUnitFormat } from '@/composables/useUnitFormat'
import {
  formatSummaryCalories,
  formatSummaryDistance,
  formatSummaryDuration,
  formatSummaryElevation,
  type SummaryMetric,
} from '@/features/summary/utils/summaryFormat'
import { formatNumber } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  /** The aggregated period totals. */
  totals: SummaryTotals
  /** The same totals for the previous period, for the change badge (none for lifetime). */
  previous?: SummaryTotals | null
  /** Sub-period rows, drawn as each tile's sparkline. */
  rows: SummaryBreakdownRow[]
  /** The period granularity, naming the comparison ("vs last week"). */
  viewType: SummaryViewType
  /** The viewer's unit system. */
  units: Units
}>()

const { t } = useI18n()
const { unitLabel, duration } = useUnitFormat()

/** The duration as a unitless metric: the unit is part of the localized text. */
function summaryDuration(seconds: number): SummaryMetric {
  const { hours, minutes } = formatSummaryDuration(seconds)
  return { value: duration(hours, minutes), unit: null }
}

/** Average moving speed (distance / time) in the viewer's unit, or `null` with no time. */
function avgSpeed(row: SummaryTotals): number | null {
  if (row.totalDuration <= 0) return null
  const kmh = (row.totalDistance / row.totalDuration) * 3.6
  return props.units === 'imperial' ? kmToMiles(kmh) : kmh
}

/** Average distance per ride, in metres, or `null` with no rides. */
function avgRide(row: SummaryTotals): number | null {
  return row.activityCount > 0 ? row.totalDistance / row.activityCount : null
}

interface Tile {
  key: string
  label: string
  metric: SummaryMetric
  /** Raw value per row, for the sparkline and the change badge. */
  pick: (row: SummaryTotals) => number | null
  accent: string
}

const tiles = computed<Tile[]>(() => {
  const list: Tile[] = [
    {
      key: 'distance',
      label: t('summary.metrics.distance'),
      metric: formatSummaryDistance(props.totals.totalDistance, props.units),
      pick: (r) => r.totalDistance,
      accent: 'var(--primary)',
    },
    {
      key: 'duration',
      label: t('summary.metrics.duration'),
      metric: summaryDuration(props.totals.totalDuration),
      pick: (r) => r.totalDuration,
      accent: 'var(--color-info)',
    },
    {
      key: 'elevation',
      label: t('summary.kpi.elevationGain'),
      metric: formatSummaryElevation(props.totals.totalElevationGain, props.units),
      pick: (r) => r.totalElevationGain,
      accent: 'var(--color-goal)',
    },
    {
      key: 'activities',
      label: t('summary.kpi.rides'),
      metric: { value: formatNumber(props.totals.activityCount), unit: null },
      pick: (r) => r.activityCount,
      accent: 'var(--color-cadence)',
    },
    {
      key: 'avgSpeed',
      label: t('summary.kpi.avgSpeed'),
      metric: {
        value: avgSpeed(props.totals)?.toFixed(1) ?? '--',
        unit: props.units === 'imperial' ? 'mph' : 'kmh',
      },
      pick: avgSpeed,
      accent: 'var(--color-effort)',
    },
    {
      key: 'avgRide',
      label: t('summary.kpi.avgRide'),
      metric: formatSummaryDistance(avgRide(props.totals) ?? 0, props.units),
      pick: avgRide,
      accent: 'var(--color-hr)',
    },
  ]
  // Calories only when the source recorded them: a permanent "0" tile is noise.
  if (props.totals.totalCalories > 0) {
    list.push({
      key: 'calories',
      label: t('summary.metrics.calories'),
      metric: formatSummaryCalories(props.totals.totalCalories),
      pick: (r) => r.totalCalories,
      accent: 'var(--color-temperature)',
    })
  }
  return list
})

/** Relative change against the previous period, or `null` when it can't be compared. */
function change(tile: Tile): number | null {
  if (!props.previous) return null
  const now = tile.pick(props.totals)
  const before = tile.pick(props.previous)
  if (now === null || before === null || before <= 0) return null
  return (now - before) / before
}

const comparisonLabel = computed(() => t(`summary.kpi.vs.${props.viewType}`))

const SPARK_W = 120
const SPARK_H = 28

/** SVG path pair (line + filled area) for a tile's per-bucket values. */
function sparkPaths(tile: Tile): { line: string; area: string } | null {
  const values = props.rows.map((r) => tile.pick(r) ?? 0)
  if (values.length < 2) return null
  const max = Math.max(...values)
  if (max <= 0) return null
  const step = SPARK_W / (values.length - 1)
  const pts = values.map((v, i) => [i * step, SPARK_H - 2 - (v / max) * (SPARK_H - 4)] as const)
  const line = pts
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`)
    .join('')
  return { line, area: `${line}L${SPARK_W},${SPARK_H}L0,${SPARK_H}Z` }
}

function formatChange(value: number): string {
  const pct = Math.round(Math.abs(value) * 100)
  return `${value >= 0 ? '+' : '−'}${pct}%`
}
</script>

<template>
  <div
    class="grid grid-cols-2 gap-3 sm:grid-cols-3"
    :class="tiles.length > 6 ? 'xl:grid-cols-7' : 'xl:grid-cols-6'"
  >
    <motion.div
      v-for="(tile, index) in tiles"
      :key="tile.key"
      :initial="{ opacity: 0, y: 8 }"
      :animate="{ opacity: 1, y: 0 }"
      :transition="{ type: 'spring', bounce: 0.2, duration: 0.5, delay: index * 0.03 }"
      :while-hover="{ y: -2 }"
      class="relative flex min-w-0 flex-col gap-1 overflow-hidden rounded-card border border-border bg-card p-3 shadow-[var(--card-highlight)]"
    >
      <div class="flex items-center justify-between gap-2">
        <p class="truncate text-caption">{{ tile.label }}</p>
        <span
          v-if="change(tile) !== null"
          class="shrink-0 rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums"
          :class="
            change(tile)! >= 0 ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
          "
          :title="comparisonLabel"
        >
          {{ formatChange(change(tile)!) }}
        </span>
      </div>
      <p
        class="truncate text-xl leading-tight font-semibold tracking-tight tabular-nums sm:text-[1.625rem]"
      >
        {{ tile.metric.value }}
        <span v-if="tile.metric.unit" class="text-hint font-normal">{{
          unitLabel(tile.metric.unit)
        }}</span>
      </p>
      <svg
        v-if="sparkPaths(tile)"
        :viewBox="`0 0 ${SPARK_W} ${SPARK_H}`"
        preserveAspectRatio="none"
        class="mt-1 h-7 w-full"
        aria-hidden="true"
      >
        <defs>
          <linearGradient :id="`spark-${tile.key}`" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" :stop-color="tile.accent" stop-opacity="0.35" />
            <stop offset="100%" :stop-color="tile.accent" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path :d="sparkPaths(tile)!.area" :fill="`url(#spark-${tile.key})`" />
        <path
          :d="sparkPaths(tile)!.line"
          fill="none"
          :stroke="tile.accent"
          stroke-width="1.5"
          stroke-linejoin="round"
          vector-effect="non-scaling-stroke"
        />
      </svg>
      <div v-else class="mt-1 h-7" aria-hidden="true" />
    </motion.div>
  </div>
</template>
