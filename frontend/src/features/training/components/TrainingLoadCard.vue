<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { Activity } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { queryKeys } from '@/services/queryKeys'
import { formatMediumDate } from '@/utils/datetime'
import { fetchTrainingLoad } from '@/features/training/services/training'
import { windowStart } from '@/features/training/utils/trainingWindow'
import { dayIndexAt, formZone, loadGeometry } from '@/features/training/utils/trainingCharts'

const { t, locale } = useI18n()

type WindowDays = '90' | '180' | '365'
const windowDays = ref<WindowDays>('90')
const windowOptions = computed(() => [
  { value: '90' as const, label: t('training.window.days90') },
  { value: '180' as const, label: t('training.window.days180') },
  { value: '365' as const, label: t('training.window.year') },
])
const startDate = computed(() => windowStart(Number(windowDays.value)))

const query = useQuery({
  queryKey: computed(() => queryKeys.activities.trainingLoad({ startDate: startDate.value })),
  queryFn: ({ signal }) => fetchTrainingLoad({ startDate: startDate.value }, signal),
  staleTime: 5 * 60_000,
})
const data = computed(() => query.data.value ?? null)

const W = 720
const H = 150
const FORM_H = 56
const geometry = computed(() => (data.value ? loadGeometry(data.value.days, W, H, FORM_H) : null))

const today = computed(() => data.value?.days[data.value.days.length - 1] ?? null)
const weekLoad = computed(() =>
  (data.value?.days.slice(-7) ?? []).reduce((sum, day) => sum + day.load, 0),
)
const zone = computed(() => (today.value ? formZone(today.value.form) : null))
const zoneClass: Record<string, string> = {
  fresh: 'text-goal',
  neutral: 'text-foreground',
  productive: 'text-info',
  overreaching: 'text-destructive',
}

const hoverIndex = ref(-1)
function onPointer(event: PointerEvent): void {
  const target = event.currentTarget as SVGSVGElement
  const rect = target.getBoundingClientRect()
  hoverIndex.value = dayIndexAt(event.clientX - rect.left, rect.width, data.value?.days.length ?? 0)
}
const hovered = computed(() => (hoverIndex.value >= 0 ? data.value?.days[hoverIndex.value] : null))
const hoverX = computed(() =>
  data.value && hoverIndex.value >= 0
    ? ((hoverIndex.value + 0.5) / data.value.days.length) * W
    : null,
)

const recentRides = computed(() => [...(data.value?.rides ?? [])].reverse().slice(0, 8))
const fmt1 = (value: number) =>
  new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(value)
const fmt0 = (value: number) =>
  new Intl.NumberFormat(locale.value, { maximumFractionDigits: 0 }).format(value)

/** The four headline figures, each in the colour of its series in the chart. */
const kpis = computed(() => [
  {
    key: 'fitness',
    label: t('training.load.fitness'),
    value: fmt0(today.value?.fitness ?? 0),
    note: null as string | null,
    swatch: 'h-0.5 w-3 bg-info',
    valueClass: 'text-info',
  },
  {
    key: 'fatigue',
    label: t('training.load.fatigue'),
    value: fmt0(today.value?.fatigue ?? 0),
    note: null,
    swatch: 'h-0.5 w-3 bg-hr',
    valueClass: 'text-hr',
  },
  {
    key: 'form',
    label: t('training.load.form'),
    value: fmt0(today.value?.form ?? 0),
    note: zone.value ? t(`training.load.zone.${zone.value}`) : null,
    swatch: 'h-0.5 w-3 bg-brand',
    valueClass: zone.value ? zoneClass[zone.value] : '',
  },
  {
    key: 'week',
    label: t('training.load.week'),
    value: fmt0(weekLoad.value),
    note: null,
    swatch: 'size-2 rounded-sm bg-effort/45',
    valueClass: 'text-effort',
  },
])
</script>

<template>
  <Card class="flex flex-col gap-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex min-w-0 flex-col gap-1">
        <div class="flex items-center gap-2">
          <Activity class="size-4 text-info" aria-hidden="true" />
          <h2 class="text-item-title">{{ t('training.load.title') }}</h2>
        </div>
        <p class="max-w-2xl text-hint">{{ t('training.load.explain') }}</p>
      </div>
      <Segmented
        v-model="windowDays"
        :options="windowOptions"
        :label="t('training.window.label')"
        size="sm"
      />
    </div>

    <div v-if="query.isPending.value" class="flex flex-col gap-2" aria-busy="true">
      <Skeleton class="h-14 w-full" />
      <Skeleton class="h-48 w-full" />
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

    <template v-else-if="data && geometry">
      <div
        class="grid grid-cols-2 overflow-hidden rounded-xl border border-(--surface-border) bg-foreground/[0.02] sm:grid-cols-4"
      >
        <div
          v-for="(kpi, i) in kpis"
          :key="kpi.key"
          class="flex flex-col gap-2 px-4 py-3.5"
          :class="i > 0 && 'sm:border-s sm:border-(--surface-border)'"
        >
          <p class="flex items-center gap-1.5 text-eyebrow">
            <span class="shrink-0" :class="kpi.swatch" aria-hidden="true" />{{ kpi.label }}
          </p>
          <p class="flex items-baseline gap-2">
            <span class="text-kpi" :class="kpi.valueClass">{{ kpi.value }}</span>
            <span v-if="kpi.note" class="text-unit">{{ kpi.note }}</span>
          </p>
        </div>
      </div>

      <div class="flex flex-col gap-1">
        <p class="h-5 text-meta tabular-nums text-foreground" aria-live="polite">
          <template v-if="hovered">
            {{
              t('training.load.readout', {
                date: formatMediumDate(hovered.date, locale, 'UTC'),
                load: fmt0(hovered.load),
                fitness: fmt1(hovered.fitness),
                fatigue: fmt1(hovered.fatigue),
                form: fmt1(hovered.form),
              })
            }}
          </template>
        </p>
        <svg
          :viewBox="`0 0 ${W} ${H + FORM_H}`"
          preserveAspectRatio="none"
          class="h-56 w-full touch-none"
          role="img"
          :aria-label="t('training.load.chartLabel')"
          @pointermove="onPointer"
          @pointerleave="hoverIndex = -1"
        >
          <rect
            v-for="(bar, i) in geometry.bars"
            :key="i"
            :x="bar.x"
            :y="bar.y"
            :width="bar.w"
            :height="bar.h"
            rx="1.5"
            class="fill-effort/45"
          />
          <path
            :d="geometry.fitness"
            fill="none"
            class="stroke-info"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
          <path
            :d="geometry.fatigue"
            fill="none"
            class="stroke-hr"
            stroke-width="1.5"
            vector-effect="non-scaling-stroke"
          />
          <line
            x1="0"
            :x2="W"
            :y1="H"
            :y2="H"
            class="stroke-border"
            vector-effect="non-scaling-stroke"
          />
          <line
            x1="0"
            :x2="W"
            :y1="geometry.formZeroY"
            :y2="geometry.formZeroY"
            class="stroke-muted-foreground/40"
            stroke-dasharray="4 4"
            vector-effect="non-scaling-stroke"
          />
          <path
            :d="geometry.form"
            fill="none"
            class="stroke-brand"
            stroke-width="1.5"
            vector-effect="non-scaling-stroke"
          />
          <line
            v-if="hoverX !== null"
            :x1="hoverX"
            :x2="hoverX"
            y1="0"
            :y2="H + FORM_H"
            class="stroke-foreground/50"
            vector-effect="non-scaling-stroke"
          />
        </svg>
        <div class="flex flex-wrap items-center justify-between gap-2 text-caption">
          <span class="tabular-nums">{{ formatMediumDate(data.startDate, locale, 'UTC') }}</span>
          <span class="flex flex-wrap items-center gap-3">
            <span class="flex items-center gap-1">
              <span class="size-2.5 rounded-sm bg-effort/45" aria-hidden="true" />
              {{ t('training.load.load') }}
            </span>
            <span class="flex items-center gap-1">
              <span class="h-0.5 w-3 bg-info" aria-hidden="true" />{{ t('training.load.fitness') }}
            </span>
            <span class="flex items-center gap-1">
              <span class="h-0.5 w-3 bg-hr" aria-hidden="true" />{{ t('training.load.fatigue') }}
            </span>
            <span class="flex items-center gap-1">
              <span class="h-0.5 w-3 bg-brand" aria-hidden="true" />{{ t('training.load.form') }}
            </span>
          </span>
          <span class="tabular-nums">{{ formatMediumDate(data.endDate, locale, 'UTC') }}</span>
        </div>
        <p class="text-hint">
          {{ t('training.load.scale', { load: geometry.maxLoad, trend: geometry.maxTrend }) }} ·
          {{ t('training.load.zoneHint') }}
        </p>
      </div>

      <div
        v-if="!data.ftpWatts || !data.maxHeartRate || data.ridesWithoutLoad > 0"
        class="flex flex-col gap-1 rounded-lg border border-effort/40 bg-effort/10 px-3 py-2 text-meta"
      >
        <p v-if="data.ridesWithoutLoad > 0">
          {{ t('training.load.withoutLoad', { n: data.ridesWithoutLoad }, data.ridesWithoutLoad) }}
        </p>
        <p v-if="!data.ftpWatts">{{ t('training.load.missingFtp') }}</p>
        <p v-if="!data.maxHeartRate">{{ t('training.load.missingMaxHr') }}</p>
        <RouterLink
          :to="{ name: 'settings-profile' }"
          class="self-start font-medium underline underline-offset-2"
        >
          {{ t('training.load.setInProfile') }}
        </RouterLink>
      </div>

      <p class="text-hint">
        {{
          t('training.load.references', {
            ftp: data.ftpWatts ? `${data.ftpWatts} W` : t('training.load.unset'),
            maxHr: data.maxHeartRate ? `${data.maxHeartRate} bpm` : t('training.load.unset'),
            restHr: data.hasMeasuredRestingHeartRate
              ? t('training.load.restingMeasured', { bpm: data.restingHeartRate })
              : t('training.load.restingAssumed', { bpm: data.restingHeartRate }),
          })
        }}
        · {{ t('training.load.currentFtpNote') }}
      </p>

      <div class="flex flex-col gap-1">
        <h3 class="text-card-heading">{{ t('training.load.rides') }}</h3>
        <p v-if="recentRides.length === 0" class="text-hint">{{ t('training.load.empty') }}</p>
        <ul v-else class="flex flex-col divide-y divide-border">
          <li
            v-for="ride in recentRides"
            :key="ride.activityId"
            class="flex items-center gap-3 py-1.5 text-meta"
          >
            <span class="w-24 shrink-0 text-caption tabular-nums">
              {{ formatMediumDate(ride.date, locale, 'UTC') }}
            </span>
            <RouterLink
              :to="{ name: 'activity', params: { id: ride.activityId } }"
              class="min-w-0 flex-1 truncate text-foreground hover:underline"
            >
              {{ ride.name }}
            </RouterLink>
            <span
              class="shrink-0 rounded-full px-2 py-0.5 text-caption"
              :class="ride.source === 'power' ? 'bg-effort/15 text-effort' : 'bg-hr/15 text-hr'"
            >
              {{ t(`training.load.source.${ride.source}`) }}
            </span>
            <span
              v-if="ride.intensityFactor !== null"
              class="w-14 shrink-0 text-right tabular-nums"
            >
              {{ t('training.load.intensity', { value: ride.intensityFactor.toFixed(2) }) }}
            </span>
            <span v-else class="w-14 shrink-0" />
            <span class="w-12 shrink-0 text-right font-medium tabular-nums text-foreground">
              {{ fmt0(ride.load) }}
            </span>
          </li>
        </ul>
      </div>
    </template>
  </Card>
</template>
