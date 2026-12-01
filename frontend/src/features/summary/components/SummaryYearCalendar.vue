<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import type { Schemas } from '@/types'
import type { Units } from '@/features/activities/utils/format'
import type { SummaryDailyRow } from '@/features/summary/types'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatPeriodDate } from '@/features/summary/utils/period'
import {
  formatSummaryDistance,
  formatSummaryDuration,
  formatSummaryElevation,
} from '@/features/summary/utils/summaryFormat'
import {
  buildYearCalendarGrid,
  type CalendarCell,
  type CalendarIntensity,
  type CalendarMetric,
} from '@/features/summary/utils/yearCalendar'

const props = defineProps<{
  year: number
  daily: SummaryDailyRow[]
  units: Units
  firstDayOfWeek: Schemas['WeekDay']
}>()

const emit = defineEmits<{
  selectWeek: [isoDate: string]
}>()

const { t, locale } = useI18n()
const { formatMetric, duration } = useUnitFormat()

const metric = ref<CalendarMetric>('distance')
const hoveredIso = ref<string | null>(null)
const pinnedIso = ref<string | null>(null)

watch(
  () => props.year,
  () => {
    hoveredIso.value = null
    pinnedIso.value = null
  },
)

const METRIC_OPTIONS: ReadonlyArray<{ key: CalendarMetric; labelKey: string }> = [
  { key: 'distance', labelKey: 'summary.metrics.distance' },
  { key: 'elevation', labelKey: 'summary.metrics.elevation' },
  { key: 'duration', labelKey: 'summary.metrics.duration' },
  { key: 'count', labelKey: 'summary.metrics.activities' },
]

const grid = computed(() =>
  buildYearCalendarGrid(props.year, props.daily, metric.value, props.firstDayOfWeek),
)

const cellMap = computed(() => {
  const map = new Map<string, CalendarCell>()
  for (const week of grid.value.weeks) {
    for (const cell of week) {
      if (cell.inYear) map.set(cell.iso, cell)
    }
  }
  return map
})

const activeCell = computed<CalendarCell | null>(() => {
  const iso = hoveredIso.value ?? pinnedIso.value
  return iso ? (cellMap.value.get(iso) ?? null) : null
})

const shortMonthFormatter = computed(
  () => new Intl.DateTimeFormat(locale.value, { month: 'short', timeZone: 'UTC' }),
)

const shortWeekdayFormatter = computed(
  () => new Intl.DateTimeFormat(locale.value, { weekday: 'short', timeZone: 'UTC' }),
)

function shortMonth(month: number): string {
  return shortMonthFormatter.value.format(new Date(Date.UTC(2024, month - 1, 1)))
}

function shortWeekday(dayIndex: number): string {
  return shortWeekdayFormatter.value.format(new Date(Date.UTC(2024, 0, 1 + dayIndex)))
}

function levelClass(level: CalendarIntensity): string {
  switch (level) {
    case 0:
      return 'bg-muted hover:bg-muted-foreground/20'
    case 1:
      return 'bg-primary/25 hover:bg-primary/35'
    case 2:
      return 'bg-primary/45 hover:bg-primary/55'
    case 3:
      return 'bg-primary/70 hover:bg-primary/80'
    case 4:
      return 'bg-primary hover:bg-primary/90'
  }
}

function summaryDuration(seconds: number): string {
  const { hours, minutes } = formatSummaryDuration(seconds)
  return duration(hours, minutes)
}

function cellAriaLabel(cell: CalendarCell): string {
  const dateText = formatPeriodDate(cell.iso, locale.value)
  if (cell.activityCount === 0) {
    return `${dateText}: ${t('summary.calendar.noActivity')}`
  }
  return `${dateText}: ${t('summary.calendar.activitiesCount', { count: cell.activityCount })}, ${formatMetric(formatSummaryDistance(cell.totalDistance, props.units))}`
}

function togglePin(cell: CalendarCell): void {
  pinnedIso.value = pinnedIso.value === cell.iso ? null : cell.iso
}
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 class="text-item-title">{{ t('summary.calendar.title', { year }) }}</h2>
        <span class="text-hint tabular-nums">
          {{ t('summary.calendar.activeDays', { count: grid.activeDays }) }} ·
          {{ t('summary.calendar.longestStreak', { count: grid.longestStreak }) }}
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-1">
        <button
          v-for="opt in METRIC_OPTIONS"
          :key="opt.key"
          type="button"
          class="rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
          :class="
            metric === opt.key
              ? 'border-border bg-secondary text-secondary-foreground'
              : 'border-border bg-card text-muted-foreground hover:text-foreground'
          "
          @click="metric = opt.key"
        >
          {{ t(opt.labelKey) }}
        </button>
      </div>
    </div>

    <div class="overflow-x-auto pb-1">
      <!-- Columns share the card's width, so the year fills the row instead of a corner of it. -->
      <div class="flex min-w-[46rem] flex-col gap-1">
        <!-- Month labels aligned to the week column holding each month's 1st day. -->
        <div class="flex items-center gap-1.5">
          <span class="w-8 shrink-0" aria-hidden="true" />
          <div
            class="grid flex-1 gap-[3px] text-[10px] leading-none text-muted-foreground"
            :style="{ gridTemplateColumns: `repeat(${grid.weeks.length}, minmax(0, 1fr))` }"
          >
            <span
              v-for="m in grid.monthLabels"
              :key="m.month"
              class="whitespace-nowrap"
              :style="{ gridColumnStart: m.weekIndex + 1, gridRowStart: 1 }"
            >
              {{ shortMonth(m.month) }}
            </span>
          </div>
        </div>

        <!-- Weekday labels + 52–54 week columns -->
        <div class="flex gap-1.5">
          <div
            class="grid w-8 shrink-0 grid-rows-7 gap-[3px] text-[10px] leading-3 text-muted-foreground"
          >
            <span
              v-for="(dayIdx, rowIdx) in grid.weekdayIndices"
              :key="dayIdx"
              class="flex items-center justify-end pe-1"
            >
              {{ rowIdx === 0 || rowIdx === 2 || rowIdx === 4 ? shortWeekday(dayIdx) : '' }}
            </span>
          </div>

          <div
            class="grid flex-1 gap-[3px]"
            :style="{ gridTemplateColumns: `repeat(${grid.weeks.length}, minmax(0, 1fr))` }"
          >
            <div v-for="(week, wIdx) in grid.weeks" :key="wIdx" class="grid grid-rows-7 gap-[3px]">
              <template v-for="cell in week" :key="cell.iso">
                <button
                  v-if="cell.inYear"
                  type="button"
                  class="aspect-square w-full rounded-[3px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  :class="[
                    levelClass(cell.level),
                    activeCell?.iso === cell.iso ? 'ring-1 ring-foreground' : '',
                  ]"
                  :aria-label="cellAriaLabel(cell)"
                  :aria-pressed="pinnedIso === cell.iso"
                  @mouseenter="hoveredIso = cell.iso"
                  @mouseleave="hoveredIso = null"
                  @focus="hoveredIso = cell.iso"
                  @blur="hoveredIso = null"
                  @click="togglePin(cell)"
                />
                <span v-else class="aspect-square w-full" aria-hidden="true" />
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Readout bar + intensity legend -->
    <div
      class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-xs"
    >
      <div v-if="activeCell" class="flex flex-wrap items-center gap-x-2 gap-y-1 text-foreground">
        <span class="font-medium">{{ formatPeriodDate(activeCell.iso, locale) }}</span>
        <span v-if="activeCell.activityCount === 0" class="text-muted-foreground">
          {{ t('summary.calendar.noActivity') }}
        </span>
        <template v-else>
          <span class="text-muted-foreground">
            {{ t('summary.calendar.activitiesCount', { count: activeCell.activityCount }) }}
          </span>
          <span class="tabular-nums">
            {{ formatMetric(formatSummaryDistance(activeCell.totalDistance, units)) }}
          </span>
          <span v-if="activeCell.totalElevationGain > 0" class="tabular-nums text-muted-foreground">
            +{{ formatMetric(formatSummaryElevation(activeCell.totalElevationGain, units)) }}
          </span>
          <span class="tabular-nums text-muted-foreground">
            {{ summaryDuration(activeCell.totalDuration) }}
          </span>
          <Button
            variant="ghost"
            size="sm"
            class="h-6 px-2 text-xs"
            @click="emit('selectWeek', activeCell.iso)"
          >
            {{ t('summary.calendar.viewWeek') }}
          </Button>
        </template>
      </div>
      <span v-else aria-hidden="true" />

      <div class="flex items-center gap-1 text-[11px] text-muted-foreground">
        <span>{{ t('summary.calendar.less') }}</span>
        <span
          v-for="lvl in [0, 1, 2, 3, 4] as const"
          :key="lvl"
          class="size-2.5 rounded-[2px]"
          :class="levelClass(lvl)"
          aria-hidden="true"
        />
        <span>{{ t('summary.calendar.more') }}</span>
      </div>
    </div>
  </Card>
</template>
