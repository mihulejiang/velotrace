<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { keepPreviousData, useQuery } from '@tanstack/vue-query'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { queryKeys } from '@/services/queryKeys'
import { formatMediumDate } from '@/utils/datetime'
import PowerCurveChart from '@/features/training/components/PowerCurveChart.vue'
import { fetchPowerCurve } from '@/features/training/services/training'
import { durationParts } from '@/features/training/utils/trainingCharts'
import { windowStart } from '@/features/training/utils/trainingWindow'

const { t, locale } = useI18n()

type CurveWindow = '90' | '365' | 'all'
const curveWindow = ref<CurveWindow>('90')
const windowOptions = computed(() => [
  { value: '90' as const, label: t('training.window.days90') },
  { value: '365' as const, label: t('training.window.year') },
  { value: 'all' as const, label: t('training.window.all') },
])
const startDate = computed(() =>
  curveWindow.value === 'all' ? null : windowStart(Number(curveWindow.value)),
)

const query = useQuery({
  queryKey: computed(() => queryKeys.activities.powerCurve({ startDate: startDate.value })),
  queryFn: ({ signal }) => fetchPowerCurve({ startDate: startDate.value }, signal),
  staleTime: 5 * 60_000,
  placeholderData: keepPreviousData,
})
const points = computed(() => query.data.value?.points ?? [])

function durationLabel(seconds: number): string {
  const [n, unit] = durationParts(seconds)
  return t(`training.duration.${unit}`, { n })
}
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-section-heading">{{ t('training.curve.title') }}</h2>
      <Segmented
        v-model="curveWindow"
        :options="windowOptions"
        :label="t('training.curve.window')"
        size="sm"
        class="ms-auto"
      />
    </div>

    <div v-if="query.isPending.value" class="flex flex-col gap-2" aria-busy="true">
      <Skeleton class="h-52 w-full" />
    </div>
    <ErrorState
      v-else-if="query.isError.value"
      :title="t('training.error.title')"
      :description="t('training.error.description')"
      @retry="query.refetch()"
    >
      <template #action="{ retry }">
        <Button variant="outline" size="sm" @click="retry">{{ t('training.error.retry') }}</Button>
      </template>
    </ErrorState>
    <p
      v-else-if="points.length === 0"
      :aria-busy="query.isPlaceholderData.value"
      class="text-hint transition-opacity aria-busy:opacity-60"
    >
      {{ t('training.curve.empty') }}
    </p>
    <div
      v-else
      :aria-busy="query.isPlaceholderData.value"
      class="grid min-w-0 items-start gap-4 transition-opacity aria-busy:opacity-60 lg:grid-cols-2"
    >
      <div class="flex min-w-0 flex-col gap-3">
        <p class="text-hint">{{ t('training.curve.explain') }}</p>
        <PowerCurveChart :curves="[points]" />
        <p class="text-hint">
          {{
            t(
              'training.curve.rides',
              { n: query.data.value?.ridesWithPower ?? 0 },
              query.data.value?.ridesWithPower ?? 0,
            )
          }}
        </p>
      </div>
      <table class="w-full text-meta">
        <thead class="text-hint">
          <tr class="text-start">
            <th class="py-1 font-normal">{{ t('training.curve.duration') }}</th>
            <th class="py-1 ps-2 text-end font-normal">{{ t('training.curve.power') }}</th>
            <th class="py-1 ps-4 font-normal">{{ t('training.curve.ride') }}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-border">
          <tr v-for="point in points" :key="point.durationSeconds">
            <td class="py-1 whitespace-nowrap tabular-nums">
              {{ durationLabel(point.durationSeconds) }}
            </td>
            <td
              class="py-1 ps-2 text-end font-medium whitespace-nowrap tabular-nums text-foreground"
            >
              {{ point.watts.toLocaleString(locale) }} {{ t('units.w') }}
            </td>
            <td class="w-full max-w-0 ps-4">
              <RouterLink
                :to="{ name: 'activity', params: { id: point.activityId } }"
                class="flex min-w-0 flex-col gap-x-2 rounded-input py-1.5 text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-baseline sm:justify-between"
              >
                <span class="truncate">{{ point.name || t('training.curve.ride') }}</span>
                <span class="shrink-0 text-hint tabular-nums">{{
                  formatMediumDate(point.date, locale, 'UTC')
                }}</span>
              </RouterLink>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </Card>
</template>
