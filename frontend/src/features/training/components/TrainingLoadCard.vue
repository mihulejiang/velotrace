<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { keepPreviousData, useQuery } from '@tanstack/vue-query'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { queryKeys } from '@/services/queryKeys'
import { formatMediumDate } from '@/utils/datetime'
import TrainingLoadChart from '@/features/training/components/TrainingLoadChart.vue'
import { fetchTrainingLoad } from '@/features/training/services/training'
import { windowStart } from '@/features/training/utils/trainingWindow'
import { formZone } from '@/features/training/utils/trainingCharts'

const props = defineProps<{ windowDays: number }>()
const { t, locale } = useI18n()
const { withUnit } = useUnitFormat()
const startDate = computed(() => windowStart(props.windowDays))

const query = useQuery({
  queryKey: computed(() => queryKeys.activities.trainingLoad({ startDate: startDate.value })),
  queryFn: ({ signal }) => fetchTrainingLoad({ startDate: startDate.value }, signal),
  staleTime: 5 * 60_000,
  placeholderData: keepPreviousData,
})
const data = computed(() => query.data.value)
const recentRides = computed(() => (data.value?.rides.slice(-8) ?? []).reverse())

// Even without a ride in this window, fitness and fatigue can carry over from earlier rides.
const today = computed(() => {
  const days = data.value?.days ?? []
  if (
    !data.value?.rides.length &&
    !days.some((day) => day.load || day.fitness || day.fatigue || day.form)
  ) {
    return null
  }
  return days[days.length - 1] ?? null
})
const weekLoad = computed(() =>
  (data.value?.days.slice(-7) ?? []).reduce((sum, day) => sum + day.load, 0),
)
const zone = computed(() => today.value && formZone(today.value.form))
const zoneClass = {
  fresh: 'text-goal',
  neutral: 'text-foreground',
  productive: 'text-info',
  overreaching: 'text-destructive',
}
const whole = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 0 }))
const intensity = computed(
  () => new Intl.NumberFormat(locale.value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
)
</script>

<template>
  <Card
    class="flex min-w-0 flex-col gap-3 transition-opacity aria-busy:opacity-60"
    :aria-busy="query.isPlaceholderData.value"
  >
    <div v-if="query.isPending.value" class="flex flex-col gap-3" aria-busy="true">
      <Skeleton class="h-20 w-full" />
      <Skeleton class="h-56 w-full" />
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

    <template v-else-if="data">
      <div class="grid min-w-0 gap-4" :class="recentRides.length > 0 && 'lg:grid-cols-3'">
        <div class="flex min-w-0 flex-col gap-3" :class="recentRides.length > 0 && 'lg:col-span-2'">
          <h2 class="text-section-heading">{{ t('training.load.title') }}</h2>
          <template v-if="today && zone">
            <dl class="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4">
              <div class="flex flex-col gap-1">
                <dt class="text-hint">{{ t('training.load.form') }}</dt>
                <dd class="flex flex-wrap items-baseline gap-x-2 gap-y-1" :class="zoneClass[zone]">
                  <span class="text-kpi">{{ whole.format(today.form) }}</span>
                  <span class="text-meta font-medium">{{ t(`training.load.zone.${zone}`) }}</span>
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-hint">{{ t('training.load.fitness') }}</dt>
                <dd class="text-kpi">{{ whole.format(today.fitness) }}</dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-hint">{{ t('training.load.fatigue') }}</dt>
                <dd class="text-kpi">{{ whole.format(today.fatigue) }}</dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-hint">{{ t('training.load.week') }}</dt>
                <dd class="text-kpi">{{ whole.format(weekLoad) }}</dd>
              </div>
            </dl>
            <TrainingLoadChart :key="startDate" :days="data.days" />
          </template>
          <p v-if="!recentRides.length" class="text-hint">{{ t('training.load.empty') }}</p>
          <details class="border-t border-border pt-2 text-meta text-muted-foreground">
            <summary
              class="cursor-pointer rounded-input py-1 select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ t('training.load.method') }}
            </summary>
            <div class="flex flex-col gap-1 pt-1">
              <p>{{ t('training.load.explain') }}</p>
              <p>{{ t('training.load.zoneHint') }}</p>
              <p>
                {{
                  t('training.load.references', {
                    ftp: data.ftpWatts
                      ? withUnit(whole.format(data.ftpWatts), 'w')
                      : t('training.load.unset'),
                    maxHr: data.maxHeartRate
                      ? withUnit(whole.format(data.maxHeartRate), 'bpm')
                      : t('training.load.unset'),
                    restHr: data.hasMeasuredRestingHeartRate
                      ? t('training.load.restingMeasured', { bpm: data.restingHeartRate })
                      : t('training.load.restingAssumed', { bpm: data.restingHeartRate }),
                  })
                }}
              </p>
              <p>{{ t('training.load.currentFtpNote') }}</p>
            </div>
          </details>
        </div>
        <section
          v-if="recentRides.length"
          class="min-w-0 border-t border-border pt-3 lg:border-s lg:border-t-0 lg:pt-0 lg:ps-4"
        >
          <div class="flex items-baseline justify-between gap-2">
            <h2 class="text-section-heading">{{ t('training.load.rides') }}</h2>
            <span class="text-hint">{{ t('training.load.load') }}</span>
          </div>
          <ul class="mt-1 divide-y divide-border">
            <li v-for="ride in recentRides" :key="ride.activityId">
              <RouterLink
                :to="{ name: 'activity', params: { id: ride.activityId } }"
                class="group flex items-center gap-3 rounded-input py-1.5 text-meta focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-foreground group-hover:underline">
                    {{ ride.name || t('training.curve.ride') }}
                  </span>
                  <span class="flex flex-wrap gap-x-2 text-hint tabular-nums">
                    <span>{{ formatMediumDate(ride.date, locale, 'UTC') }}</span>
                    <span>{{ t(`training.load.source.${ride.source}`) }}</span>
                    <span v-if="ride.intensityFactor !== null">
                      {{
                        t('training.load.intensity', {
                          value: intensity.format(ride.intensityFactor),
                        })
                      }}
                    </span>
                  </span>
                </span>
                <span class="shrink-0 font-medium tabular-nums text-foreground">
                  {{ whole.format(ride.load) }}
                </span>
              </RouterLink>
            </li>
          </ul>
        </section>
      </div>

      <div
        v-if="!data.ftpWatts || !data.maxHeartRate || data.ridesWithoutLoad > 0"
        class="flex flex-wrap items-center justify-between gap-2 border-s-2 border-effort ps-3 text-meta"
      >
        <div class="flex min-w-0 flex-col gap-1">
          <p v-if="data.ridesWithoutLoad > 0">
            {{
              t('training.load.withoutLoad', { n: data.ridesWithoutLoad }, data.ridesWithoutLoad)
            }}
          </p>
          <p v-if="!data.ftpWatts">{{ t('training.load.missingFtp') }}</p>
          <p v-if="!data.maxHeartRate">{{ t('training.load.missingMaxHr') }}</p>
        </div>
        <RouterLink
          :to="{ name: 'settings-profile' }"
          class="py-1 font-medium underline underline-offset-2"
        >
          {{ t('training.load.setInProfile') }}
        </RouterLink>
      </div>
    </template>
  </Card>
</template>
