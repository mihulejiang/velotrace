<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { Units } from '@/features/activities/utils/format'
import type { SummaryBreakdownRow, SummaryViewType } from '@/features/summary/types'
import type { UnitKey } from '@/i18n'

import { Card } from '@/components/ui/card'
import CountUp from '@/features/summary/components/CountUp.vue'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { averageSpeedKmh, relativeChange } from '@/features/summary/utils/dashboard'
import { bucketLabel } from '@/features/summary/utils/period'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  rows: SummaryBreakdownRow[]
  /** Index of the bucket in focus. */
  focus: number
  viewType: SummaryViewType
  units: Units
  /** The year, shown before a month in the year view. */
  year: number
  /** The whole period's distance, in metres, for the share. */
  totalDistance: number
}>()

const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()

const imperial = computed(() => props.units === 'imperial')
const distUnit = computed<UnitKey>(() => (imperial.value ? 'mi' : 'km'))
const dist = (m: number) => (imperial.value ? kmToMiles(m / 1000) : m / 1000)

const row = computed(() => props.rows[props.focus] ?? null)
const prev = computed(() => (props.focus > 0 ? (props.rows[props.focus - 1] ?? null) : null))

const label = (r: SummaryBreakdownRow) =>
  bucketLabel(
    props.viewType,
    r.bucket,
    locale.value,
    (n) => t('summary.breakdown.weekNumber', { number: n }),
    'short',
  )

const title = computed(() => {
  if (!row.value) return ''
  const name = label(row.value)
  return props.viewType === 'year'
    ? t('summary.dash.focus.yearMonth', { year: props.year, month: name })
    : name
})

const change = computed(() =>
  row.value && prev.value
    ? relativeChange(row.value.totalDistance, prev.value.totalDistance)
    : null,
)
const deltaM = computed(() =>
  row.value && prev.value ? row.value.totalDistance - prev.value.totalDistance : null,
)

const sentence = computed(() => {
  if (!row.value) return ''
  const share =
    props.totalDistance > 0
      ? Math.round((row.value.totalDistance / props.totalDistance) * 1000) / 10
      : 0
  if (!prev.value) return t('summary.dash.focus.shareOnly', { share })
  const ratio =
    prev.value.totalDistance > 0 ? row.value.totalDistance / prev.value.totalDistance : null
  const trend =
    ratio === null
      ? t('summary.dash.focus.fromZero')
      : ratio >= 1.9
        ? t('summary.dash.focus.doubled')
        : ratio > 1.05
          ? t('summary.dash.focus.up')
          : ratio < 0.95
            ? t('summary.dash.focus.down')
            : t('summary.dash.focus.flat')
  return t('summary.dash.focus.sentence', {
    prev: label(prev.value),
    prevDist: formatFixed(dist(prev.value.totalDistance), 2),
    unit: unitLabel(distUnit.value),
    trend,
    share,
  })
})

/** Bar widths for this bucket and the previous one, against the larger of the two. */
const bars = computed(() => {
  const now = row.value?.totalDistance ?? 0
  const before = prev.value?.totalDistance ?? 0
  const top = Math.max(now, before, 1)
  return { now: (now / top) * 100, before: (before / top) * 100 }
})

const cells = computed(() => {
  const r = row.value
  if (!r) return []
  const speed = averageSpeedKmh(r)
  const elev = imperial.value ? r.totalElevationGain * 3.28084 : r.totalElevationGain
  return [
    { key: 'duration', value: r.totalDuration / 3600, digits: 2, unit: 'h' as UnitKey },
    { key: 'rides', value: r.activityCount, digits: 0, unit: null },
    { key: 'elevation', value: elev, digits: 0, unit: (imperial.value ? 'ft' : 'm') as UnitKey },
    {
      key: 'speed',
      value: speed === null ? 0 : imperial.value ? kmToMiles(speed) : speed,
      digits: 1,
      unit: (imperial.value ? 'mph' : 'kmh') as UnitKey,
    },
  ]
})
</script>

<template>
  <Card
    padding="none"
    class="dash-rise flex min-w-0 flex-col p-5"
    :style="{ animationDelay: '180ms' }"
  >
    <template v-if="row">
      <div class="flex items-start justify-between gap-3">
        <p class="text-eyebrow">{{ title }}</p>
        <span
          v-if="change !== null && deltaM !== null"
          class="rounded-md border px-2 py-0.5 text-[11px] font-medium tabular-nums"
          :class="
            change >= 0
              ? 'border-primary/30 bg-primary/10 text-primary'
              : 'border-(--surface-border) text-muted-foreground'
          "
        >
          {{ t('summary.dash.focus.change') }}
          {{ deltaM >= 0 ? '+' : '−' }}{{ formatFixed(dist(Math.abs(deltaM)), 2) }}
          {{ unitLabel(distUnit) }} / {{ change >= 0 ? '+' : '−'
          }}{{ formatFixed(Math.abs(change) * 100, 1) }}%
        </span>
      </div>

      <p class="mt-4 flex items-baseline gap-2">
        <CountUp :value="dist(row.totalDistance)" :digits="2" class="text-hero" />
        <span class="text-unit">{{ unitLabel(distUnit) }}</span>
      </p>
      <p class="mt-2 text-hint">{{ sentence }}</p>

      <div class="mt-4 mb-5 flex flex-col gap-2 text-[11px] text-muted-foreground">
        <div class="grid grid-cols-[2.5rem_1fr_3.5rem] items-center gap-2">
          <span class="truncate">{{ label(row) }}</span>
          <span class="h-1.5 overflow-hidden rounded-full bg-foreground/8">
            <span
              class="block h-full rounded-full bg-linear-to-r from-primary/50 to-primary transition-[width] duration-700"
              :style="{ width: `${bars.now}%` }"
            />
          </span>
          <span class="text-end font-medium text-primary tabular-nums">{{
            formatFixed(dist(row.totalDistance), 2)
          }}</span>
        </div>
        <div v-if="prev" class="grid grid-cols-[2.5rem_1fr_3.5rem] items-center gap-2">
          <span class="truncate">{{ label(prev) }}</span>
          <span class="h-1.5 overflow-hidden rounded-full bg-foreground/8">
            <span
              class="block h-full rounded-full bg-foreground/30 transition-[width] duration-700"
              :style="{ width: `${bars.before}%` }"
            />
          </span>
          <span class="text-end tabular-nums">{{ formatFixed(dist(prev.totalDistance), 2) }}</span>
        </div>
      </div>

      <div
        class="mt-auto grid grid-cols-2 overflow-hidden rounded-xl border border-(--surface-border) bg-foreground/[0.02]"
      >
        <div
          v-for="(cell, i) in cells"
          :key="cell.key"
          class="flex flex-col gap-1 px-3.5 py-3"
          :class="[
            i % 2 === 0 && 'border-e border-(--surface-border)',
            i < 2 && 'border-b border-(--surface-border)',
          ]"
        >
          <p class="text-[11px] text-muted-foreground">
            {{ t(`summary.dash.focus.cell.${cell.key}`) }}
          </p>
          <p class="flex items-baseline gap-1">
            <CountUp
              :value="cell.value"
              :digits="cell.digits"
              class="text-[20px] font-semibold tracking-tight"
            />
            <span v-if="cell.unit" class="text-unit">{{ unitLabel(cell.unit) }}</span>
            <span v-else class="text-unit">{{ t('summary.dash.timesUnit') }}</span>
          </p>
        </div>
      </div>
    </template>
  </Card>
</template>
