<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { Zap } from '@lucide/vue'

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
})
const points = computed(() => query.data.value?.points ?? [])

function durationLabel(seconds: number): string {
  const [n, unit] = durationParts(seconds)
  return t(`training.duration.${unit}`, { n })
}
</script>

<template>
  <Card class="flex flex-col gap-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex min-w-0 flex-col gap-1">
        <div class="flex items-center gap-2">
          <Zap class="size-4 text-effort" aria-hidden="true" />
          <h2 class="text-item-title">{{ t('training.curve.title') }}</h2>
        </div>
        <p class="max-w-2xl text-hint">{{ t('training.curve.explain') }}</p>
      </div>
      <Segmented
        v-model="curveWindow"
        :options="windowOptions"
        :label="t('training.window.label')"
        size="sm"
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
    <p v-else-if="points.length === 0" class="text-hint">{{ t('training.curve.empty') }}</p>
    <template v-else>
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
      <table class="w-full text-meta">
        <thead class="text-caption">
          <tr class="text-left">
            <th class="py-1 font-normal">{{ t('training.curve.duration') }}</th>
            <th class="py-1 text-right font-normal">{{ t('training.curve.power') }}</th>
            <th class="py-1 ps-4 font-normal">{{ t('training.curve.ride') }}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-border">
          <tr v-for="point in points" :key="point.durationSeconds">
            <td class="py-1 tabular-nums">{{ durationLabel(point.durationSeconds) }}</td>
            <td class="py-1 text-right font-medium tabular-nums text-foreground">
              {{ point.watts }} W
            </td>
            <td class="max-w-0 truncate py-1 ps-4">
              <RouterLink
                :to="{ name: 'activity', params: { id: point.activityId } }"
                class="text-foreground hover:underline"
              >
                {{ point.name }}
              </RouterLink>
              <span class="ms-2 text-caption tabular-nums">{{
                formatMediumDate(point.date, locale, 'UTC')
              }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </template>
  </Card>
</template>
