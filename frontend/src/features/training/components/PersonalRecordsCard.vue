<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'

import type { Units } from '@/features/activities/utils/format'
import type { PersonalRecord } from '@/features/training/types'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { queryKeys } from '@/services/queryKeys'
import { formatMediumDate } from '@/utils/datetime'
import {
  formatDistance,
  formatElevation,
  formatHmsDuration,
} from '@/features/activities/utils/format'
import { fetchPersonalRecords, fetchPowerCurve } from '@/features/training/services/training'
import { durationParts } from '@/features/training/utils/trainingCharts'

const props = defineProps<{ units: Units }>()

const { t, locale } = useI18n()
const { formatMetric, withUnit } = useUnitFormat()

/** The power durations shown as records, in seconds. */
const POWER_RECORDS = [5, 60, 300, 1200]

const records = useQuery({
  queryKey: queryKeys.activities.personalRecords(),
  queryFn: ({ signal }) => fetchPersonalRecords(signal),
  staleTime: 5 * 60_000,
})
const curve = useQuery({
  queryKey: queryKeys.activities.powerCurve({ startDate: null }),
  queryFn: ({ signal }) => fetchPowerCurve({ startDate: null }, signal),
  staleTime: 5 * 60_000,
})

const isError = computed(() => records.isError.value || curve.isError.value)
function refetch(): void {
  if (records.isError.value) void records.refetch()
  if (curve.isError.value) void curve.refetch()
}

interface Tile {
  key: string
  label: string
  value: string
  record: PersonalRecord
}

function durationLabel(seconds: number): string {
  const [n, unit] = durationParts(seconds)
  return t(`training.duration.${unit}`, { n })
}

const tiles = computed<Tile[]>(() => {
  const data = records.data.value
  const out: Tile[] = []
  if (data?.longestDistance) {
    out.push({
      key: 'distance',
      label: t('training.records.longestDistance'),
      value: formatMetric(formatDistance(data.longestDistance.value, 'ride', props.units)),
      record: data.longestDistance,
    })
  }
  if (data?.mostElevationGain) {
    out.push({
      key: 'elevation',
      label: t('training.records.mostElevationGain'),
      value: formatMetric(formatElevation(data.mostElevationGain.value, props.units)),
      record: data.mostElevationGain,
    })
  }
  if (data?.longestMovingTime) {
    out.push({
      key: 'time',
      label: t('training.records.longestMovingTime'),
      value: formatHmsDuration(data.longestMovingTime.value),
      record: data.longestMovingTime,
    })
  }
  for (const seconds of POWER_RECORDS) {
    const point = curve.data.value?.points.find((p) => p.durationSeconds === seconds)
    if (point) {
      out.push({
        key: `power-${seconds}`,
        label: t('training.records.power', { duration: durationLabel(seconds) }),
        value: withUnit(point.watts.toLocaleString(locale.value), 'w'),
        record: {
          activityId: point.activityId,
          name: point.name,
          date: point.date,
          value: point.watts,
        },
      })
    }
  }
  return out
})
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3">
    <h2 class="text-section-heading">{{ t('training.records.title') }}</h2>
    <div
      v-if="records.isPending.value || curve.isPending.value"
      class="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-flow-col xl:auto-cols-fr xl:grid-cols-none"
      aria-busy="true"
    >
      <Skeleton v-for="i in 7" :key="i" class="h-22" />
    </div>
    <ErrorState
      v-else-if="isError"
      :title="t('training.error.title')"
      :description="t('training.error.description')"
      @retry="refetch"
    >
      <template #action="{ retry }">
        <Button variant="outline" size="sm" @click="retry">{{ t('training.error.retry') }}</Button>
      </template>
    </ErrorState>
    <p v-else-if="tiles.length === 0" class="text-hint">{{ t('training.records.empty') }}</p>
    <ul
      v-else
      class="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 xl:grid-flow-col xl:auto-cols-fr xl:grid-cols-none"
    >
      <li v-for="tile in tiles" :key="tile.key" class="min-w-0">
        <RouterLink
          :to="{ name: 'activity', params: { id: tile.record.activityId } }"
          class="group flex min-w-0 flex-col gap-0.5 rounded-input focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span class="text-hint">{{ tile.label }}</span>
          <span class="text-metric font-medium text-foreground group-hover:underline">{{
            tile.value
          }}</span>
          <span v-if="tile.record.name" class="truncate text-hint">{{ tile.record.name }}</span>
          <span class="text-hint tabular-nums">{{
            formatMediumDate(tile.record.date, locale, 'UTC')
          }}</span>
        </RouterLink>
      </li>
    </ul>
  </Card>
</template>
