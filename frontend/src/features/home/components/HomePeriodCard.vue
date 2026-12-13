<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ChevronRight } from '@lucide/vue'

import type { Schemas } from '@/types'
import type { Units } from '@/features/activities/utils/format'
import type { ActivitySummaryParams } from '@/features/summary/services/summary'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import { relativeChange } from '@/features/summary/utils/dashboard'
import {
  currentMonth,
  currentWeekAnchor,
  currentYear,
  monthNameLabel,
  monthStart,
  shiftMonths,
  shiftWeeks,
  weekStart,
} from '@/features/summary/utils/period'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  /** The viewer's unit system. */
  units: Units
  /** The viewer's first day of the week. */
  firstDayOfWeek: Schemas['WeekDay']
}>()

const { t, locale } = useI18n()
const { unitLabel, percent } = useUnitFormat()

const period = defineModel<'week' | 'month' | 'year'>('period', { default: 'week' })
const options = computed(
  () =>
    [
      { value: 'week', label: t('home.stats.thisWeek') },
      { value: 'month', label: t('home.stats.thisMonth') },
      { value: 'year', label: t('home.stats.thisYear') },
    ] as const,
)
const year = currentYear()
const month = currentMonth()
const week = currentWeekAnchor()
const summaryRoute = computed(() => ({
  name: 'summary',
  query:
    period.value === 'year' ? { viewType: 'year', year: String(year) } : { viewType: period.value },
}))

function params(offset: 0 | -1): ActivitySummaryParams {
  switch (period.value) {
    case 'week':
      return { date: weekStart(shiftWeeks(week, offset), props.firstDayOfWeek), type: null }
    case 'month':
      return { date: monthStart(shiftMonths(month, offset)), type: null }
    case 'year':
      return { year: year + offset, type: null }
  }
}

const current = useActivitySummaryQuery(period, () => params(0))
const previous = useActivitySummaryQuery(
  period,
  () => params(-1),
  () => period.value !== 'year',
)

const summary = current.data
const totals = computed(() => summary.value?.totals)
const before = computed(() => previous.data.value?.totals)
const change = computed(() =>
  totals.value && before.value
    ? relativeChange(totals.value.totalDistance, before.value.totalDistance)
    : null,
)

const unit = computed(() => unitLabel(props.units === 'imperial' ? 'mi' : 'km'))
function distance(metres: number, digits = 2): string {
  const km = metres / 1000
  return formatFixed(props.units === 'imperial' ? kmToMiles(km) : km, digits)
}

const months = computed(() => {
  const thisMonth = Number(month.slice(5))
  const rows = (summary.value?.breakdown ?? []).filter((row) => row.bucket <= thisMonth)
  const max = Math.max(0, ...rows.map((row) => row.totalDistance))
  if (max === 0) return []
  return rows.map((row) => ({
    month: row.bucket,
    current: row.bucket === thisMonth,
    height: (row.totalDistance / max) * 100,
    label: `${monthNameLabel(row.bucket, locale.value, 'short')} · ${distance(row.totalDistance, 1)} ${unit.value}`,
  }))
})
const best = computed(() => months.value.find((bar) => bar.height === 100))
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <Segmented
        v-model="period"
        :options="options"
        :label="t('summary.viewType.label')"
        size="sm"
        class="bg-muted"
      />
      <RouterLink
        :to="summaryRoute"
        class="inline-flex min-h-8 items-center gap-0.5 text-hint hover:text-foreground"
      >
        {{ t('home.stats.viewSummary') }}
        <ChevronRight class="size-3.5" aria-hidden="true" />
      </RouterLink>
    </div>

    <div
      v-if="current.isError.value"
      role="alert"
      class="flex flex-wrap items-center justify-between gap-2 text-hint"
    >
      {{ t('summary.error.title') }}
      <Button variant="outline" size="sm" @click="current.refetch()">{{
        t('summary.error.retry')
      }}</Button>
    </div>
    <div v-else-if="!totals" class="flex flex-col gap-3" aria-busy="true">
      <Skeleton class="h-8 w-32" />
      <Skeleton class="h-5 w-full" />
    </div>
    <template v-else>
      <div
        v-if="totals.activityCount"
        class="flex flex-wrap items-baseline justify-between gap-2 tabular-nums"
      >
        <p class="flex items-baseline gap-1.5">
          <span class="text-metric font-medium">{{
            distance(totals.totalDistance, period === 'year' ? 1 : 2)
          }}</span>
          <span class="text-unit">{{ unit }}</span>
        </p>
        <span class="text-hint">
          {{
            t(
              'home.period.ridesAndTime',
              {
                rides: totals.activityCount,
                hours: formatFixed(totals.totalDuration / 3600, 1),
              },
              totals.activityCount,
            )
          }}
        </span>
      </div>
      <p v-else class="text-body">{{ t('home.stats.empty') }}</p>

      <div
        v-if="period === 'year' && best"
        class="flex flex-col gap-2 border-t border-(--surface-border) pt-3"
      >
        <div class="flex h-12 items-end gap-1" role="img" :aria-label="t('home.year.chartLabel')">
          <div
            v-for="bar in months"
            :key="bar.month"
            class="flex h-full flex-1 flex-col gap-1"
            :title="bar.label"
          >
            <div class="flex flex-1 items-end">
              <span
                class="w-full rounded-t-sm"
                :class="bar.current ? 'bg-primary' : 'bg-primary/40'"
                :style="{ height: bar.height + '%' }"
              />
            </div>
            <span class="text-center text-micro text-muted-foreground tabular-nums">{{
              bar.month
            }}</span>
          </div>
        </div>
        <p class="flex flex-wrap items-center justify-between gap-2 text-hint">
          {{ t('home.year.bestMonth') }}
          <span class="font-medium text-foreground tabular-nums">{{ best.label }}</span>
        </p>
      </div>
      <div
        v-else-if="period !== 'year'"
        class="flex flex-wrap items-center justify-between gap-2 border-t border-(--surface-border) pt-2 text-hint tabular-nums"
      >
        <span>{{
          period === 'week' ? t('home.period.lastWeek') : t('home.period.lastMonth')
        }}</span>
        <div v-if="previous.isError.value" role="alert">
          <Button variant="ghost" size="sm" @click="previous.refetch()">{{
            t('summary.error.retry')
          }}</Button>
        </div>
        <Skeleton v-else-if="!before" class="h-4 w-24" aria-busy="true" />
        <div v-else class="flex gap-3">
          <span>{{ distance(before.totalDistance) }} {{ unit }}</span>
          <span
            v-if="change !== null"
            class="font-medium"
            :class="change > 0 ? 'text-primary' : 'text-foreground'"
          >
            {{ change > 0 ? '+' : '' }}{{ percent(change * 100) }}
          </span>
        </div>
      </div>
    </template>
  </Card>
</template>
