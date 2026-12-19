<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Map as MapIcon, RotateCcw } from '@lucide/vue'
import { RouterLink } from 'vue-router'
import { keepPreviousData, useQuery } from '@tanstack/vue-query'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { queryKeys } from '@/services/queryKeys'
import { formatMediumDate, todayIsoDate } from '@/utils/datetime'
import TrainingLoadChart from '@/features/training/components/TrainingLoadChart.vue'
import { fetchTrainingDayRides, fetchTrainingLoad } from '@/features/training/services/training'
import type { TrainingLoadDay } from '@/features/training/types'
import { windowStart } from '@/features/training/utils/trainingWindow'
import { formZone } from '@/features/training/utils/trainingCharts'

const props = defineProps<{ windowDays: number }>()
const { t, locale } = useI18n()
const { withUnit } = useUnitFormat()
const day = defineModel<string>('day', { required: true })
const metric = ref<Exclude<keyof TrainingLoadDay, 'date'> | null>(null)
const preview = ref<number | null>(null)
// A linked ride's local date can be ahead of the viewer's date. Anchor the
// initial window explicitly in that case, then keep the axis still while scrubbing.
const endDate = ref(day.value > todayIsoDate() ? day.value : undefined)
watch(
  [day, () => props.windowDays],
  ([date, length]) => {
    preview.value = null
    if (!date) endDate.value = undefined
    else if (date < windowStart(length, endDate.value)) endDate.value = date
  },
  { immediate: true },
)
const period = computed(() => ({
  startDate: windowStart(props.windowDays, endDate.value),
  // The API's default end follows the profile zone and can shift this window by a day.
  endDate: endDate.value ?? todayIsoDate(),
}))
const query = useQuery({
  queryKey: computed(() => queryKeys.activities.trainingLoad(period.value)),
  queryFn: ({ signal }) => fetchTrainingLoad(period.value, signal),
  staleTime: 5 * 60_000,
  placeholderData: keepPreviousData,
})
const data = computed(() => query.data.value)
const pinned = computed(() => data.value?.days.findIndex((d) => d.date === day.value) ?? -1)
const index = computed(() => preview.value ?? pinned.value)
const focused = computed(() => index.value >= 0)
const reading = computed(() => {
  const days = data.value?.days ?? []
  return days[focused.value ? index.value : days.length - 1]
})
// Fitness and fatigue may carry over even when there are no rides in this window.
const hasHistory = computed(
  () =>
    !!data.value?.rides.length ||
    data.value?.days.some((d) => d.load || d.fitness || d.fatigue || d.form),
)
const weekLoad = computed(() =>
  (data.value?.days.slice(-7) ?? []).reduce((sum, d) => sum + d.load, 0),
)
const zone = computed(() => reading.value && formZone(reading.value.form))

// The load API omits rides without a measurement. Only a pinned day in an
// incomplete window requires a separate lookup, never a pointer movement.
const checkRides = computed(
  () => !!day.value && !!data.value?.ridesWithoutLoad && !query.isPlaceholderData.value,
)
const dayQuery = useQuery({
  queryKey: computed(() => queryKeys.activities.list({ scope: 'training-day', date: day.value })),
  queryFn: ({ signal }) => fetchTrainingDayRides(day.value, signal),
  enabled: checkRides,
  staleTime: 5 * 60_000,
})
const rides = computed(() => {
  const measured = data.value?.rides ?? []
  if (!day.value) return measured.slice(-8).reverse()
  const matching = measured.filter((ride) => ride.date === day.value)
  if (!checkRides.value) return matching
  const missing = (dayQuery.data.value ?? [])
    .filter((ride) => !matching.some((m) => m.activityId === ride.activityId))
    .map((ride) => ({ ...ride, date: day.value, source: null, load: null, intensityFactor: null }))
  return [...matching, ...missing]
})
const missingLoad = computed(() => {
  if (!data.value?.ridesWithoutLoad) return false
  if (!focused.value) {
    const weekStart = windowStart(7, data.value.endDate)
    return !data.value.rides.some((ride) => ride.date >= weekStart)
  }
  if (data.value.rides.some((ride) => ride.date === reading.value?.date)) return false
  return reading.value?.date !== day.value || !dayQuery.isSuccess.value || !!rides.value.length
})
const zoneClass = {
  fresh: 'text-goal',
  neutral: 'text-foreground',
  productive: 'text-info',
  overreaching: 'text-destructive',
}
const whole = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 0 }))
const maxHrReference = computed(() => {
  if (!data.value?.maxHeartRate) return t('training.load.unset')
  const bpm = withUnit(whole.value.format(data.value.maxHeartRate), 'bpm')
  return data.value.maxHeartRateEstimated ? t('training.load.maxHrEstimated', { bpm }) : bpm
})
const decimal = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }))
const intensity = computed(
  () => new Intl.NumberFormat(locale.value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
)
</script>

<template>
  <Card
    class="flex min-w-0 flex-col gap-3 transition-opacity aria-busy:opacity-60"
    :aria-busy="query.isPlaceholderData.value"
  >
    <div v-if="query.isPending.value" class="grid gap-4 lg:grid-cols-3" aria-busy="true">
      <div class="flex min-w-0 flex-col gap-3 lg:col-span-2">
        <Skeleton class="h-9 w-40 max-lg:h-11" />
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Skeleton v-for="i in 4" :key="i" class="h-14" />
        </div>
        <Skeleton class="h-9 w-3/5 max-lg:h-11" />
        <Skeleton class="h-48 w-full sm:h-56" />
        <Skeleton class="h-5 w-1/2" />
        <Skeleton class="h-6 w-32" />
      </div>
      <div class="flex flex-col gap-3">
        <Skeleton class="h-9 w-40" />
        <Skeleton v-for="i in day ? 1 : 5" :key="i" class="h-12" />
      </div>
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
      <div class="grid min-w-0 gap-4" :class="(day || rides.length > 0) && 'lg:grid-cols-3'">
        <div
          class="flex min-w-0 flex-col gap-3"
          :class="(day || rides.length > 0) && 'lg:col-span-2'"
        >
          <div class="flex min-h-9 flex-wrap items-center justify-between gap-x-2 max-lg:min-h-11">
            <h2 class="text-section-heading">{{ t('training.load.title') }}</h2>
            <div class="flex items-center gap-2 text-meta">
              <time
                v-if="reading && hasHistory"
                :datetime="reading.date"
                class="tabular-nums text-muted-foreground"
              >
                {{ formatMediumDate(reading.date, locale, 'UTC') }}
              </time>
              <Button
                v-if="day"
                variant="ghost"
                size="icon"
                class="text-primary max-lg:size-11"
                :aria-label="t('training.load.reset')"
                :title="t('training.load.reset')"
                @click="day = ''"
              >
                <RotateCcw class="size-4" />
              </Button>
            </div>
          </div>
          <template v-if="hasHistory && reading && zone">
            <dl
              class="grid grid-cols-2 gap-x-3 gap-y-2 max-sm:[&_.text-kpi]:text-2xl sm:grid-cols-[1.65fr_repeat(3,1fr)]"
            >
              <div class="flex flex-col gap-1">
                <dt class="text-hint">{{ t('training.load.form') }}</dt>
                <dd
                  class="flex flex-col gap-x-2 gap-y-1 sm:flex-row sm:items-center"
                  :class="zoneClass[zone]"
                >
                  <span class="text-kpi">{{ decimal.format(reading.form) }}</span>
                  <span class="text-meta leading-tight font-medium">{{
                    t(`training.load.zone.${zone}`)
                  }}</span>
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-hint">{{ t('training.load.fitness') }}</dt>
                <dd class="text-kpi">{{ decimal.format(reading.fitness) }}</dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-hint">{{ t('training.load.fatigue') }}</dt>
                <dd class="text-kpi">{{ decimal.format(reading.fatigue) }}</dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-hint">
                  {{ t(focused ? 'training.load.load' : 'training.load.week') }}
                </dt>
                <dd class="text-kpi">
                  {{ missingLoad ? '—' : whole.format(focused ? reading.load : weekLoad) }}
                </dd>
              </div>
            </dl>
            <TrainingLoadChart
              v-model:metric="metric"
              :days="data.days"
              :index="index"
              :missing-load="missingLoad"
              @preview="preview = $event"
              @select="day = $event"
            />
          </template>
          <p v-if="!data.rides.length" class="text-hint">{{ t('training.load.empty') }}</p>
        </div>
        <section
          v-if="day || rides.length"
          class="min-w-0 border-t border-border pt-3 lg:row-span-2 lg:border-s lg:border-t-0 lg:pt-0 lg:ps-4"
        >
          <div class="flex min-h-9 items-center justify-between gap-2 max-lg:min-h-11">
            <h2 class="text-section-heading">
              {{
                day
                  ? t('training.load.dayRides', { date: formatMediumDate(day, locale, 'UTC') })
                  : t('training.load.rides')
              }}
            </h2>
            <RouterLink
              v-if="day && rides.length"
              class="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-input px-2 text-meta text-primary hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11"
              :to="{
                name: 'heatmap',
                query: { range: 'custom', from: day, to: day, mode: 'lines' },
              }"
            >
              <MapIcon class="size-4" />{{ t('training.load.map') }}
            </RouterLink>
            <span v-else-if="!day" class="text-hint">{{ t('training.load.load') }}</span>
          </div>
          <Skeleton
            v-if="checkRides && dayQuery.isPending.value"
            class="h-12 w-full"
            aria-busy="true"
          />
          <div
            v-else-if="checkRides && dayQuery.isError.value"
            role="alert"
            class="flex items-center gap-2 text-hint"
          >
            {{ t('training.error.title') }}
            <Button variant="ghost" size="sm" @click="dayQuery.refetch()">{{
              t('training.error.retry')
            }}</Button>
          </div>
          <p v-else-if="!rides.length" class="py-2 text-hint">{{ t('training.load.noRides') }}</p>
          <ul class="mt-1 divide-y divide-border">
            <li v-for="ride in rides" :key="ride.activityId">
              <RouterLink
                :to="{ name: 'activity', params: { id: ride.activityId } }"
                class="group flex items-center gap-3 rounded-input py-1.5 text-meta focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-foreground group-hover:underline">
                    {{ ride.name || t('training.curve.ride') }}
                  </span>
                  <span class="flex flex-wrap gap-x-2 text-hint tabular-nums">
                    <span v-if="!day">{{ formatMediumDate(ride.date, locale, 'UTC') }}</span>
                    <span>{{
                      ride.source
                        ? t(`training.load.source.${ride.source}`)
                        : t('training.load.unmeasured')
                    }}</span>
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
                  {{ ride.load === null ? '—' : whole.format(ride.load) }}
                </span>
              </RouterLink>
            </li>
          </ul>
        </section>
        <details
          class="border-t border-border pt-2 text-meta text-muted-foreground lg:col-start-1 lg:row-start-2"
          :class="(day || rides.length > 0) && 'lg:col-span-2'"
        >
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
                  maxHr: maxHrReference,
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
