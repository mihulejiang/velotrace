<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type { SummaryTotals, SummaryViewType } from '@/features/summary/types'
import type { UnitKey } from '@/i18n'

import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { averageSpeedKmh, relativeChange } from '@/features/summary/utils/dashboard'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  totals: SummaryTotals
  /** The previous period's totals, for the change badges (none for lifetime). */
  previous: SummaryTotals | null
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
        count > 1
          ? t('summary.dash.note.distance', {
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
        props.elapsedDays && count > 1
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
        count > 1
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
        count > 1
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
        count > 1 && fastest > 0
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
            {{ formatFixed(tile.value, tile.digits) }}
          </span>
          <span v-if="tile.unit" class="text-unit">{{ unitLabel(tile.unit) }}</span>
        </dd>
        <dd v-if="tile.note" class="text-hint text-balance break-keep">{{ tile.note }}</dd>
      </div>
    </dl>
  </Card>
</template>
