<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ChevronRight } from '@lucide/vue'

import type { Schemas } from '@/types'
import type { Units } from '@/features/activities/utils/format'
import type { SummaryTotals, SummaryViewType } from '@/features/summary/types'

import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import CountUp from '@/features/summary/components/CountUp.vue'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import { relativeChange } from '@/features/summary/utils/dashboard'
import {
  currentMonth,
  currentWeekAnchor,
  monthStart,
  shiftMonths,
  shiftWeeks,
} from '@/features/summary/utils/period'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'
import { weekStart } from '@/utils/datetime'

const props = defineProps<{
  /** The viewer's unit system. */
  units: Units
  /** The viewer's first day of the week. */
  firstDayOfWeek: Schemas['WeekDay']
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

const thisWeek = computed(() => weekStart(currentWeekAnchor(), props.firstDayOfWeek))
const lastWeek = computed(() =>
  weekStart(shiftWeeks(currentWeekAnchor(), -1), props.firstDayOfWeek),
)
const month = currentMonth()

const week = useActivitySummaryQuery('week', () => ({ date: thisWeek.value, type: null }))
const weekBefore = useActivitySummaryQuery('week', () => ({ date: lastWeek.value, type: null }))
const monthNow = useActivitySummaryQuery('month', { date: monthStart(month), type: null })
const monthBefore = useActivitySummaryQuery('month', {
  date: monthStart(shiftMonths(month, -1)),
  type: null,
})

const imperial = computed(() => props.units === 'imperial')
const dist = (m: number) => (imperial.value ? kmToMiles(m / 1000) : m / 1000)
const unit = computed(() => unitLabel(imperial.value ? 'mi' : 'km'))

interface Period {
  key: SummaryViewType
  label: string
  versus: string
  now: SummaryTotals | null
  before: SummaryTotals | null
}

const periods = computed<Period[]>(() => [
  {
    key: 'week',
    label: t('home.stats.thisWeek'),
    versus: t('home.period.lastWeek'),
    now: week.data.value?.totals ?? null,
    before: weekBefore.data.value?.totals ?? null,
  },
  {
    key: 'month',
    label: t('home.stats.thisMonth'),
    versus: t('home.period.lastMonth'),
    now: monthNow.data.value?.totals ?? null,
    before: monthBefore.data.value?.totals ?? null,
  },
])

const isLoading = computed(() => !week.data.value || !monthNow.data.value)

function change(p: Period): number | null {
  return p.now && p.before ? relativeChange(p.now.totalDistance, p.before.totalDistance) : null
}

/** Bar widths of this period and the previous one, against the larger. */
function bars(p: Period): { now: number; before: number } {
  const now = p.now?.totalDistance ?? 0
  const before = p.before?.totalDistance ?? 0
  const top = Math.max(now, before, 1)
  return { now: (now / top) * 100, before: (before / top) * 100 }
}

function formatChange(value: number): string {
  return `${value >= 0 ? '+' : '−'}${Math.round(Math.abs(value) * 100)}%`
}
</script>

<template>
  <Card class="flex flex-col gap-4">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-section-heading font-semibold">{{ t('home.stats.title') }}</h2>
      <RouterLink
        :to="{ name: 'summary' }"
        class="inline-flex items-center gap-0.5 text-hint hover:text-foreground"
      >
        {{ t('home.stats.viewSummary') }}
        <ChevronRight class="size-3.5" aria-hidden="true" />
      </RouterLink>
    </div>

    <div v-if="isLoading" class="flex flex-col gap-3" aria-busy="true">
      <Skeleton v-for="n in 2" :key="n" class="h-20 w-full" />
    </div>

    <div v-else class="flex flex-col gap-2.5">
      <RouterLink
        v-for="p in periods"
        :key="p.key"
        :to="{ name: 'summary', query: { viewType: p.key } }"
        class="flex flex-col gap-2 rounded-xl border border-(--surface-border) bg-foreground/[0.02] px-3.5 py-3 transition-colors hover:border-(--surface-border-hover)"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-eyebrow">{{ p.label }}</span>
          <span
            v-if="change(p) !== null"
            class="rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums"
            :class="
              change(p)! >= 0 ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
            "
            :title="p.versus"
          >
            {{ formatChange(change(p)!) }}
          </span>
        </div>
        <p class="flex items-baseline gap-1.5">
          <CountUp
            :value="dist(p.now?.totalDistance ?? 0)"
            :digits="2"
            class="text-[28px] leading-none font-semibold tracking-tight"
          />
          <span class="text-unit">{{ unit }}</span>
          <span class="ms-auto text-hint tabular-nums">
            {{
              t('home.period.ridesAndTime', {
                rides: p.now?.activityCount ?? 0,
                hours: formatFixed((p.now?.totalDuration ?? 0) / 3600, 1),
              })
            }}
          </span>
        </p>
        <!-- This period against the previous one, as two bars on the same scale. -->
        <div class="flex flex-col gap-1">
          <span class="h-1 overflow-hidden rounded-full bg-foreground/6">
            <span
              class="block h-full rounded-full bg-linear-to-r from-primary/45 to-primary transition-[width] duration-700"
              :style="{ width: `${bars(p).now}%` }"
            />
          </span>
          <span class="h-1 overflow-hidden rounded-full bg-foreground/6">
            <span
              class="block h-full rounded-full bg-foreground/25 transition-[width] duration-700"
              :style="{ width: `${bars(p).before}%` }"
            />
          </span>
          <span class="text-[11px] text-muted-foreground tabular-nums">
            {{ p.versus }} {{ formatFixed(dist(p.before?.totalDistance ?? 0), 2) }} {{ unit }}
          </span>
        </div>
      </RouterLink>
    </div>
  </Card>
</template>
