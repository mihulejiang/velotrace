<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { storeToRefs } from 'pinia'
import {
  Activity as ActivityIcon,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Gauge,
  Map as MapIcon,
  X,
} from '@lucide/vue'

import {
  fetchUserActivitiesPage,
  type ActivityListFilters,
  type ActivitySortBy,
  type ActivitySortOrder,
} from '@/features/activities/services/activities'
import type { ActivitySummary } from '@/features/activities/types'
import { queryKeys } from '@/services/queryKeys'
import { useAuthStore } from '@/features/auth/stores/auth'
import type { ActivitySummaryParams } from '@/features/summary/services/summary'
import type { SummaryBreakdownRow, SummaryViewType } from '@/features/summary/types'

import ActivitySortPicker from '@/features/activities/components/ActivitySortPicker.vue'
import ActivityListItem from '@/features/activities/components/ActivityListItem.vue'
import {
  ACTIVITY_METRIC_COLUMNS,
  sortByToExtraColumn,
} from '@/features/activities/utils/activityListColumns'
import SummaryAnalyticsCharts from '@/features/summary/components/SummaryAnalyticsCharts.vue'
import SummaryBreakdownTable from '@/features/summary/components/SummaryBreakdownTable.vue'
import SummaryEddingtonCard from '@/features/summary/components/SummaryEddingtonCard.vue'
import SummaryFocusPanel from '@/features/summary/components/SummaryFocusPanel.vue'
import SummaryHero from '@/features/summary/components/SummaryHero.vue'
import SummaryPeriodStats from '@/features/summary/components/SummaryPeriodStats.vue'
import SummaryRideHighlights from '@/features/summary/components/SummaryRideHighlights.vue'
import SummaryTrendPanel from '@/features/summary/components/SummaryTrendPanel.vue'
import SummaryTypeBreakdownTable from '@/features/summary/components/SummaryTypeBreakdownTable.vue'
import SummaryYearCalendar from '@/features/summary/components/SummaryYearCalendar.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ListPanel } from '@/components/ui/list-panel'
import TypePicker from '@/components/ui/select/TypePicker.vue'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useRecordsPerPage } from '@/features/config/composables/useRecordsPerPage'
import { useListPagination } from '@/composables/useListPagination'
import {
  getScalarQueryString,
  parseActivityTypeFilterQuery,
  parseIsoDateQuery,
  useRouteQueryReplacement,
} from '@/composables/useRouteQuery'
import {
  useUserActivitiesQuery,
  useUserActivityTypesQuery,
} from '@/features/activities/composables/useActivities'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import { SUMMARY_ACTIVITY_SORT_OPTIONS } from '@/features/activities/utils/activitySortOptions'
import {
  presentActivityType,
  sortActivityTypesByLabel,
} from '@/features/activities/utils/activityType'
import {
  bucketRange,
  type PeriodRange,
  currentMonth,
  currentWeekAnchor,
  currentYear,
  formatPeriodDate,
  monthEnd,
  monthLabel,
  monthStart,
  shiftMonths,
  shiftWeeks,
  weekEnd,
  weekStart,
  yearRange,
} from '@/features/summary/utils/period'
import { defaultFocusIndex, elapsedDays } from '@/features/summary/utils/dashboard'
import { formatDateSpan, parseIsoDate, toIsoDate, todayIsoDate } from '@/utils/datetime'

const { t, locale } = useI18n()
const { data: currentUser } = useCurrentUser()
const route = useRoute()

const units = computed(() => currentUser.value?.units ?? 'metric')
const userId = computed(() => currentUser.value?.id ?? null)
const firstDayOfWeek = computed(() => currentUser.value?.firstDayOfWeek ?? 'monday')

// View type (period granularity) and its tab options.
const VIEW_TYPE_OPTIONS: ReadonlyArray<{
  value: SummaryViewType
  labelKey: string
}> = [
  { value: 'week', labelKey: 'summary.viewType.week' },
  { value: 'month', labelKey: 'summary.viewType.month' },
  { value: 'year', labelKey: 'summary.viewType.year' },
  { value: 'lifetime', labelKey: 'summary.viewType.lifetime' },
]

/** Parses the `viewType` query param, falling back to `'week'` for unknown/missing values. */
function parseViewTypeParam(value: unknown): SummaryViewType {
  const match = VIEW_TYPE_OPTIONS.find((option) => option.value === getScalarQueryString(value))
  return match ? match.value : 'week'
}

/** Parses a `YYYY-MM` query param, falling back when missing or malformed. */
function parseMonthParam(value: unknown, fallback: string): string {
  const raw = getScalarQueryString(value)
  return raw && /^\d{4}-\d{2}$/.test(raw) ? raw : fallback
}

/** Parses the `year` query param, clamped to `[1900, maxYear]`. */
function parseYearParam(value: unknown, maxYear: number): number {
  const raw = getScalarQueryString(value)
  const parsed = raw ? Number(raw) : NaN
  return Number.isFinite(parsed) && parsed >= 1900 && parsed <= maxYear ? parsed : maxYear
}

const viewType = ref<SummaryViewType>(parseViewTypeParam(route.query.viewType))

const viewTypeOptions = computed(() =>
  VIEW_TYPE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) })),
)

// Period anchors per view type. Native pickers can be cleared, so each value is
// run through a guard before use to fall back to the current period. Initial
// values are read from the URL query so a refresh doesn't reset the period
// back to the defaults.
const weekAnchor = ref(parseIsoDateQuery(route.query.weekAnchor, currentWeekAnchor()))
const month = ref(parseMonthParam(route.query.month, currentMonth()))
const thisYear = currentYear()
const year = ref(parseYearParam(route.query.year, thisYear))

// Upper bounds for the native pickers and the next-period guard: a period that
// has not started yet can't be summarized.
const maxWeekAnchor = currentWeekAnchor()
const maxMonth = currentMonth()

const safeWeekAnchor = computed(() => weekAnchor.value || currentWeekAnchor())
const safeMonth = computed(() => (/^\d{4}-\d{2}$/.test(month.value) ? month.value : currentMonth()))

/** String proxy for the numeric year input, clamped to a sane range. */
const yearModel = computed<string>({
  get: () => String(year.value),
  set: (value) => {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 1900 && parsed <= thisYear) {
      year.value = parsed
    }
  },
})

// Type filter (the empty string = all types), limited to the types the user owns.
const typeFilter = ref(parseActivityTypeFilterQuery(route.query.type))
const typesQuery = useUserActivityTypesQuery()
const typeOptions = computed(() =>
  sortActivityTypesByLabel(typesQuery.data.value ?? [], t, locale.value),
)
const selectedType = computed(() => typeFilter.value || null)

// Summary query: the date/year anchor + optional type, by view type.
const summaryParams = computed<ActivitySummaryParams>(() => {
  switch (viewType.value) {
    case 'week':
      return {
        date: weekStart(safeWeekAnchor.value, firstDayOfWeek.value),
        type: selectedType.value,
      }
    case 'month':
      return { date: monthStart(safeMonth.value), type: selectedType.value }
    case 'year':
      return { year: year.value, type: selectedType.value }
    default:
      return { type: selectedType.value }
  }
})

const summaryQuery = useActivitySummaryQuery(viewType, summaryParams)

// The previous period of the same granularity, for the KPI change badges (and
// year-over-year cumulative chart in year view, avoiding a duplicate request).
const MIN_SUMMARY_YEAR = 1900
const isAtEarliestPeriod = computed(
  () => viewType.value === 'year' && year.value <= MIN_SUMMARY_YEAR,
)
const hasPreviousPeriod = computed(() => viewType.value !== 'lifetime' && !isAtEarliestPeriod.value)
const previousParams = computed<ActivitySummaryParams>(() => {
  switch (viewType.value) {
    case 'week':
      return {
        date: weekStart(shiftWeeks(safeWeekAnchor.value, -1), firstDayOfWeek.value),
        type: selectedType.value,
      }
    case 'month':
      return { date: monthStart(shiftMonths(safeMonth.value, -1)), type: selectedType.value }
    case 'year':
      return { year: Math.max(MIN_SUMMARY_YEAR, year.value - 1), type: selectedType.value }
    default:
      return { type: selectedType.value }
  }
})
const previousQuery = useActivitySummaryQuery(viewType, previousParams, hasPreviousPeriod)
const previousTotals = computed(() =>
  hasPreviousPeriod.value ? (previousQuery.data.value?.totals ?? null) : null,
)

/** Breakdown tables are reference data: collapsed by default under the charts. */
const showDetails = ref(false)

const summary = computed(() => summaryQuery.data.value ?? null)
const isSummaryPending = computed(() => summaryQuery.isPending.value)
const isSummaryError = computed(() => summaryQuery.isError.value)

const isYearView = computed(() => viewType.value === 'year' && year.value > MIN_SUMMARY_YEAR)
const previousYearDaily = computed(() =>
  isYearView.value ? (previousQuery.data.value?.daily ?? []) : [],
)

/** Navigates directly to the week view anchored on a clicked calendar day. */
function jumpToWeek(isoDate: string): void {
  weekAnchor.value = isoDate
  viewType.value = 'week'
}

const showPeriodNav = computed(() => viewType.value !== 'lifetime')
// A per-type split only says something when the period has more than one ride type.
const showTypeBreakdown = computed(
  () => typeFilter.value === '' && (summary.value?.typeBreakdown.length ?? 0) > 1,
)
const showActivities = computed(() => viewType.value !== 'lifetime')

/** The week view's date range; its picker shows only the anchor day. */
const weekRangeLabel = computed(
  () =>
    `${formatPeriodDate(weekStart(safeWeekAnchor.value, firstDayOfWeek.value), locale.value)} – ${formatPeriodDate(weekEnd(safeWeekAnchor.value, firstDayOfWeek.value), locale.value)}`,
)

/**
 * Whether the active period already reaches the present, so stepping forward
 * would enter the future. Drives the next button's disabled state.
 */
const isAtLatestPeriod = computed(() => {
  switch (viewType.value) {
    case 'week':
      return (
        weekStart(safeWeekAnchor.value, firstDayOfWeek.value) >=
        weekStart(maxWeekAnchor, firstDayOfWeek.value)
      )
    case 'month':
      return safeMonth.value >= maxMonth
    case 'year':
      return year.value >= thisYear
    default:
      return true
  }
})

/** Steps the active anchor back one period, clamped at the earliest valid year. */
function goPrevious(): void {
  if (isAtEarliestPeriod.value) {
    return
  }
  if (viewType.value === 'week') {
    weekAnchor.value = shiftWeeks(safeWeekAnchor.value, -1)
  } else if (viewType.value === 'month') {
    month.value = shiftMonths(safeMonth.value, -1)
  } else if (viewType.value === 'year') {
    year.value = Math.max(MIN_SUMMARY_YEAR, year.value - 1)
  }
}

/** Steps the active anchor forward one period, unless already at the present. */
function goNext(): void {
  if (isAtLatestPeriod.value) {
    return
  }
  if (viewType.value === 'week') {
    weekAnchor.value = shiftWeeks(safeWeekAnchor.value, 1)
  } else if (viewType.value === 'month') {
    month.value = shiftMonths(safeMonth.value, 1)
  } else if (viewType.value === 'year') {
    year.value += 1
  }
}

// Activities-in-period list, reusing the activities list query. The user id is
// nulled for the lifetime view (the section is hidden) so no needless fetch runs.
const page = ref(1)
const { recordsPerPage } = useRecordsPerPage()
const sortBy = ref<ActivitySortBy>('start_time')
const sortOrder = ref<ActivitySortOrder>('desc')

// Calories/avg HR aren't part of the default headline columns, so sorting by
// either added no visible column (issue #778); append the matching one so its
// values are visible while that sort is active.
const visibleColumns = computed(() => {
  const extraColumn = sortByToExtraColumn(sortBy.value)
  return extraColumn ? [...ACTIVITY_METRIC_COLUMNS, extraColumn] : ACTIVITY_METRIC_COLUMNS
})

/** Inclusive period bounds for the activities list (matches the summary period). */
const activityRange = computed<{ startDate: string | null; endDate: string | null }>(() => {
  switch (viewType.value) {
    case 'week':
      return {
        startDate: weekStart(safeWeekAnchor.value, firstDayOfWeek.value),
        endDate: weekEnd(safeWeekAnchor.value, firstDayOfWeek.value),
      }
    case 'month':
      return { startDate: monthStart(safeMonth.value), endDate: monthEnd(safeMonth.value) }
    case 'year':
      return yearRange(year.value)
    default:
      return { startDate: null, endDate: null }
  }
})

// A click narrows only the ride list and its destinations. Keep the parent
// period intact for totals, comparisons, and the chart that made the selection.
const pick = ref(parseIsoDateQuery(route.query.day) || getScalarQueryString(route.query.bucket))
watch([viewType, safeWeekAnchor, safeMonth, year], () => {
  pick.value = ''
})
const pickedRange = computed<PeriodRange | null>(() => {
  const { startDate, endDate } = activityRange.value
  const value = pick.value
  if (!value || !startDate || !endDate) return null
  if (parseIsoDateQuery(value)) {
    if (value < startDate || value > endDate || toIsoDate(parseIsoDate(value)) !== value)
      return null
    return { startDate: value, endDate: value }
  }
  if (!/^([0-9]|1[0-2])$/.test(value)) return null
  const bucket = Number(value)
  if (viewType.value === 'week' ? bucket > 6 : bucket < 1) return null
  const range = bucketRange(viewType.value, startDate, bucket, firstDayOfWeek.value)
  return range.startDate <= range.endDate ? range : null
})
const pickedDay = computed(() =>
  pickedRange.value && pick.value.includes('-') ? pick.value : undefined,
)
const pickedLabel = computed(() => {
  const range = pickedRange.value
  if (!range) return ''
  return formatDateSpan(range.startDate, range.endDate, locale.value)
})
const listHeader = useTemplateRef<HTMLElement>('listHeader')
async function showRides(value: string) {
  pick.value = value
  await nextTick()
  listHeader.value?.scrollIntoView?.({
    block: 'nearest',
    behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  })
}

// Mirror the active filter state into the URL query so it survives page
// refreshes and can be bookmarked/shared; browser back/forward then also works.
const summaryQueryState = computed<Record<string, string>>(() => {
  const params: Record<string, string> = { viewType: viewType.value }
  if (viewType.value === 'week') {
    params.weekAnchor = safeWeekAnchor.value
  } else if (viewType.value === 'month') {
    params.month = safeMonth.value
  } else if (viewType.value === 'year') {
    params.year = String(year.value)
  }
  if (typeFilter.value) {
    params.type = typeFilter.value
  }
  if (pickedRange.value) params[pickedDay.value ? 'day' : 'bucket'] = pick.value
  return params
})

useRouteQueryReplacement(summaryQueryState)

const rangeActions = computed(() => {
  if (showActivities.value && !isListPending.value && !isListError.value && !totalCount.value)
    return []
  const { startDate, endDate } = pickedRange.value ?? activityRange.value
  const type = typeFilter.value ? { type: typeFilter.value } : {}
  const dates = startDate && endDate ? { from: startDate, to: endDate } : null
  const fullYear = viewType.value === 'year' && !pickedRange.value
  return [
    {
      label: t('summary.period.map'),
      icon: MapIcon,
      to: {
        name: 'heatmap',
        query: { mode: 'lines', ...(dates && { range: 'custom', ...dates }), ...type },
      },
    },
    ...(startDate && startDate === endDate
      ? [
          {
            label: t('training.title'),
            icon: Gauge,
            to: { name: 'training', query: { day: startDate } },
          },
        ]
      : []),
    // The lifetime view has no dates; a range recap without them would open the last 30 days.
    ...(fullYear || dates
      ? [
          {
            label: fullYear ? t('film.recap.open') : t('film.recap.openRange'),
            icon: Clapperboard,
            to: {
              name: 'recap-film',
              query: fullYear
                ? { year: String(year.value), ...type }
                : { mode: 'range', ...dates, ...type },
            },
          },
        ]
      : []),
  ]
})

const periodFilters = computed<ActivityListFilters>(() => ({
  type: selectedType.value,
  startDate: activityRange.value.startDate,
  endDate: activityRange.value.endDate,
  nameSearch: null,
}))

const activityFilters = computed(() =>
  pickedRange.value ? { ...periodFilters.value, ...pickedRange.value } : periodFilters.value,
)
const listUserId = computed(() => (viewType.value === 'lifetime' ? null : userId.value))
const listQuery = useUserActivitiesQuery(
  listUserId,
  page,
  recordsPerPage,
  activityFilters,
  sortBy,
  sortOrder,
)

const activities = computed(() => listQuery.data.value?.records ?? [])

// The per-ride highlights and performance charts need every ride in the period,
// not just the first page. Paginate cleanly up to PERF_CHART_MAX_PAGES (1,000 rides)
// and show an explicit notice if a period still exceeds that cap.
const PERF_CHART_PAGE_SIZE = 200
const PERF_CHART_MAX_PAGES = 5
const { isAuthenticated } = storeToRefs(useAuthStore())
const perfQuery = useQuery({
  queryKey: computed(() =>
    queryKeys.activities.list({
      scope: 'summary-perf',
      userId: listUserId.value,
      filters: periodFilters.value,
      pageSize: PERF_CHART_PAGE_SIZE,
      maxPages: PERF_CHART_MAX_PAGES,
    }),
  ),
  queryFn: async ({ signal }) => {
    const uid = listUserId.value
    if (!uid) return { records: [] as ActivitySummary[], total: 0 }
    const records: ActivitySummary[] = []
    let total = 0
    for (let currentPage = 1; currentPage <= PERF_CHART_MAX_PAGES; currentPage += 1) {
      const slice = await fetchUserActivitiesPage(
        {
          userId: uid,
          page: currentPage,
          numRecords: PERF_CHART_PAGE_SIZE,
          filters: periodFilters.value,
          sortBy: 'start_time',
          sortOrder: 'asc',
        },
        signal,
      )
      total = slice.total
      records.push(...slice.records)
      if (slice.records.length < PERF_CHART_PAGE_SIZE || records.length >= total) {
        break
      }
    }
    return { records, total }
  },
  enabled: computed(() => isAuthenticated.value && !!listUserId.value),
})
const perfActivities = computed(() => perfQuery.data.value?.records ?? [])
const perfTotal = computed(() => perfQuery.data.value?.total ?? 0)
const isPerfTruncated = computed(() => perfTotal.value > perfActivities.value.length)

/** Days the period has run so far, for "a ride every N days". */
const periodDays = computed(() =>
  elapsedDays(activityRange.value.startDate, activityRange.value.endDate, todayIsoDate()),
)

// Monthly responses omit weeks without rides. Keep those dates selectable
// and compare adjacent calendar weeks even when a type filter leaves gaps.
const trendRows = computed(() => {
  const rows = summary.value?.breakdown ?? []
  const start = activityRange.value.startDate
  if (viewType.value !== 'month' || !start || !rows.length) return rows
  const calendar: SummaryBreakdownRow[] = []
  const today = todayIsoDate()
  for (let bucket = 1; bucket <= 6; bucket++) {
    const week = bucketRange('month', start, bucket, firstDayOfWeek.value)
    if (week.startDate > week.endDate || week.startDate > today) break
    calendar.push(
      rows.find((row) => row.bucket === bucket) ?? {
        bucket,
        activityCount: 0,
        totalDistance: 0,
        totalDuration: 0,
        totalElevationGain: 0,
        totalCalories: 0,
      },
    )
  }
  return calendar
})

// The trend chart's highlighted bucket: the latest one ridden, until the user picks another.
const lifetimeFocus = ref<number | null>(null)
const focusIndex = computed(() => {
  const rows = trendRows.value
  if (viewType.value === 'lifetime' && lifetimeFocus.value !== null && rows[lifetimeFocus.value])
    return lifetimeFocus.value
  const start = activityRange.value.startDate
  if (pickedRange.value && start) {
    const day = pickedRange.value.startDate
    const index = rows.findIndex(({ bucket }) => {
      const range = bucketRange(viewType.value, start, bucket, firstDayOfWeek.value)
      return range.startDate <= day && day <= range.endDate
    })
    if (index >= 0) return index
  }
  return defaultFocusIndex(rows)
})
function selectBucket(index: number) {
  const row = trendRows.value[index]
  if (!row) return
  if (viewType.value === 'lifetime') lifetimeFocus.value = index
  else void showRides(String(row.bucket))
}
const totalCount = computed(() => listQuery.data.value?.total ?? 0)
const { totalPages: listTotalPages, reset: resetPage } = useListPagination(
  page,
  totalCount,
  recordsPerPage,
)

const isListPending = computed(() => listQuery.isPending.value || listQuery.isPlaceholderData.value)
const isListError = computed(() => listQuery.isError.value)
const isListEmpty = computed(
  () => !isListPending.value && !isListError.value && activities.value.length === 0,
)

// Any change to the period, type, or sort changes the result set: restart at page 1.
watch([activityFilters, sortBy, sortOrder], resetPage)

function refetchSummary(): void {
  void summaryQuery.refetch()
}

function refetchList(): void {
  void listQuery.refetch()
}
</script>

<template>
  <section class="flex min-w-0 flex-col gap-4">
    <header class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-page-title">{{ t('summary.title') }}</h1>
      <Button
        v-if="pickedRange"
        size="sm"
        variant="secondary"
        class="max-lg:min-h-11"
        :aria-label="t('summary.period.clear')"
        @click="pick = ''"
      >
        {{ pickedLabel }}<X class="size-3.5" aria-hidden="true" />
      </Button>
      <div v-else class="flex items-center gap-1.5">
        <Button
          v-for="action in rangeActions"
          :key="action.to.name"
          as-child
          variant="outline"
          size="sm"
          class="max-lg:min-h-11 max-sm:px-2"
        >
          <RouterLink :to="action.to">
            <component :is="action.icon" class="size-4" aria-hidden="true" />{{ action.label }}
          </RouterLink>
        </Button>
      </div>
    </header>

    <div
      class="glass sticky top-[calc(env(safe-area-inset-top)+0.5rem)] z-30 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card p-2 lg:top-[4.25rem]"
    >
      <Segmented
        v-model="viewType"
        :options="viewTypeOptions"
        :label="t('summary.viewType.label')"
        class="max-w-full overflow-x-auto bg-muted/60 [&>button]:h-8 max-[360px]:[&>button]:px-1.5 max-lg:[&>button]:min-h-10"
        size="sm"
      />

      <div
        v-if="showPeriodNav"
        class="flex flex-wrap items-center gap-1 max-md:order-last max-md:w-full max-md:justify-between"
      >
        <Button
          variant="ghost"
          size="icon"
          class="size-9 max-lg:size-11"
          :disabled="isAtEarliestPeriod"
          :aria-label="t('summary.period.previous')"
          @click="goPrevious"
        >
          <ChevronLeft class="size-4" aria-hidden="true" />
        </Button>
        <Label for="summary-period-picker" class="sr-only">{{ t('summary.period.picker') }}</Label>
        <!-- Native fields follow the OS language. Localize the resting label,
             and keep the actual picker and its keyboard editing on focus. -->
        <div
          v-if="viewType === 'week' || viewType === 'month'"
          class="relative w-52 min-w-0 rounded-input border border-input hover:border-foreground/25 max-md:flex-1"
        >
          <Input
            v-if="viewType === 'week'"
            id="summary-period-picker"
            v-model="weekAnchor"
            type="date"
            :max="maxWeekAnchor"
            class="peer h-9 w-full min-w-0 border-0 bg-transparent opacity-0 focus:opacity-100 max-lg:h-11 dark:scheme-dark"
          />
          <Input
            v-else
            id="summary-period-picker"
            v-model="month"
            type="month"
            :max="maxMonth"
            class="peer h-9 w-full min-w-0 border-0 bg-transparent opacity-0 focus:opacity-100 max-lg:h-11 dark:scheme-dark"
          />
          <div
            aria-hidden="true"
            class="pointer-events-none absolute inset-0 flex items-center justify-between gap-1 px-3 text-body peer-focus:hidden"
          >
            <time v-if="viewType === 'month'" :datetime="safeMonth">{{
              monthLabel(monthStart(safeMonth), locale)
            }}</time>
            <time v-else :datetime="safeWeekAnchor">{{
              formatPeriodDate(safeWeekAnchor, locale)
            }}</time>
            <CalendarDays class="size-4 shrink-0 text-muted-foreground" />
          </div>
        </div>
        <Input
          v-else
          id="summary-period-picker"
          v-model="yearModel"
          type="number"
          min="1900"
          :max="thisYear"
          class="h-9 w-24 bg-transparent max-md:flex-1 max-lg:h-11"
          :aria-label="t('summary.period.picker')"
        />
        <Button
          variant="ghost"
          size="icon"
          class="size-9 max-lg:size-11"
          :disabled="isAtLatestPeriod"
          :aria-label="t('summary.period.next')"
          @click="goNext"
        >
          <ChevronRight class="size-4" aria-hidden="true" />
        </Button>
        <span v-if="viewType === 'week'" class="ms-1 hidden text-hint tabular-nums xl:inline">{{
          weekRangeLabel
        }}</span>
      </div>

      <div class="ms-auto min-w-0 [&_button]:h-9 [&_button]:text-meta max-lg:[&_button]:size-11">
        <TypePicker
          v-model="typeFilter"
          compact
          :options="typeOptions"
          :option-label="(code) => t(presentActivityType(code).labelKey)"
          :label="t('summary.filters.type')"
          :all-label="t('summary.filters.allTypes')"
        />
      </div>
    </div>

    <!-- Summary error / loading / content. -->
    <Card v-if="isSummaryError">
      <ErrorState
        :title="t('summary.error.title')"
        :description="t('summary.error.description')"
        @retry="refetchSummary"
      >
        <template #action="{ retry }">
          <Button variant="outline" size="sm" @click="retry">{{ t('summary.error.retry') }}</Button>
        </template>
      </ErrorState>
    </Card>

    <div v-else-if="isSummaryPending" class="flex flex-col gap-4" aria-busy="true">
      <Card
        padding="none"
        class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-[1.5fr_repeat(4,minmax(0,1fr))]"
      >
        <div
          v-for="n in 5"
          :key="n"
          class="flex min-w-0 flex-col gap-2 p-3 sm:p-4"
          :class="n === 1 && 'col-span-full lg:col-span-1'"
        >
          <Skeleton class="h-4 w-16" />
          <Skeleton class="h-7 w-24" />
          <Skeleton class="h-4 w-3/4" />
        </div>
      </Card>
      <Card class="flex flex-col gap-3">
        <Skeleton class="h-4 w-28" />
        <Skeleton v-for="n in 4" :key="n" class="h-5 w-full" />
      </Card>
      <div class="grid gap-4 lg:grid-cols-3">
        <Skeleton class="h-72 rounded-card lg:col-span-2" />
        <Skeleton class="h-72 rounded-card" />
      </div>
      <Skeleton v-if="showActivities" class="h-56 rounded-card" />
    </div>

    <template v-else-if="summary">
      <SummaryHero
        :totals="summary.totals"
        :previous="previousTotals"
        :loading-comparison="hasPreviousPeriod && previousQuery.isPending.value"
        :period-start="activityRange.startDate"
        :first-day-of-week="firstDayOfWeek"
        :rows="summary.breakdown"
        :previous-rows="hasPreviousPeriod ? previousQuery.data.value?.breakdown : undefined"
        :view-type="viewType"
        :units="units"
        :activities="perfActivities"
        :elapsed-days="periodDays"
      />
      <!-- Totals and individual rides resolve independently. Reserve the daily
           panel so loading it does not move the trend while it is in use. -->
      <template
        v-if="
          (viewType === 'week' || viewType === 'month') &&
          activityRange.startDate &&
          activityRange.endDate &&
          summary.totals.activityCount > 0
        "
      >
        <Card
          v-if="perfQuery.isLoading.value"
          aria-busy="true"
          class="grid h-[18.5rem] grid-cols-2 items-center gap-4 sm:h-52 sm:grid-cols-4 sm:p-4 lg:h-[7.25rem] lg:grid-cols-[2.6fr_repeat(4,1fr)]"
        >
          <div class="col-span-full space-y-3 lg:col-span-1">
            <Skeleton class="h-4 w-24" />
            <Skeleton class="h-8 w-full" />
          </div>
          <div v-for="n in 4" :key="n" class="space-y-2">
            <Skeleton class="h-3 w-2/3" />
            <Skeleton class="h-5 w-1/2" />
          </div>
        </Card>
        <SummaryPeriodStats
          v-else-if="!isPerfTruncated && perfActivities.length === summary.totals.activityCount"
          :selection="pickedRange"
          :activities="perfActivities"
          :start="activityRange.startDate"
          :end="activityRange.endDate"
          :units="units"
          @pick="showRides"
        />
      </template>
      <!-- Keep a single ridden week accessible in a sparse month. -->
      <div
        v-if="
          summary.breakdown.filter((r) => r.totalDistance > 0).length >= 2 ||
          (viewType === 'month' && summary.breakdown.length > 0)
        "
        class="grid gap-4 lg:grid-cols-3"
        :class="pickedDay && 'order-last'"
      >
        <SummaryTrendPanel
          :focus="focusIndex"
          @update:focus="selectBucket"
          class="lg:col-span-2"
          :rows="trendRows"
          :view-type="viewType"
          :units="units"
        />
        <SummaryFocusPanel
          :rows="trendRows"
          :focus="focusIndex"
          :view-type="viewType"
          :units="units"
          :year="year"
          :total-distance="summary.totals.totalDistance"
        />
      </div>
      <p
        v-if="isPerfTruncated"
        class="rounded-xl border border-effort/30 bg-effort/10 px-3 py-2 text-hint text-foreground"
      >
        {{
          t('summary.perfTruncated', {
            shown: perfActivities.length,
            total: perfTotal,
          })
        }}
      </p>
      <div class="flex min-w-0 flex-col gap-4" :class="pickedRange && 'order-last'">
        <SummaryRideHighlights
          v-if="perfActivities.length >= 2"
          :activities="perfActivities"
          :units="units"
        />
        <!-- All-time view: the Eddington number is a lifetime score. -->
        <SummaryEddingtonCard v-if="viewType === 'lifetime'" :type="selectedType" :units="units" />
        <SummaryYearCalendar
          v-if="viewType === 'year' && summary.daily.length > 0"
          :year="year"
          :daily="summary.daily"
          :units="units"
          :first-day-of-week="firstDayOfWeek"
          @select-week="jumpToWeek"
        />
        <SummaryAnalyticsCharts
          :view-type="viewType"
          :rows="summary.breakdown"
          :type-rows="showTypeBreakdown ? summary.typeBreakdown : []"
          :activities="perfActivities"
          :units="units"
          :year="year"
          :daily="summary.daily"
          :previous-year-daily="previousYearDaily"
        />
        <button
          type="button"
          class="inline-flex min-h-9 items-center gap-1.5 self-start rounded-input px-2 text-meta font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          :aria-expanded="showDetails"
          @click="showDetails = !showDetails"
        >
          <ChevronDown
            class="size-4 transition-transform duration-200 motion-reduce:transition-none"
            :class="showDetails && 'rotate-180'"
            aria-hidden="true"
          />
          {{ showDetails ? t('summary.details.hide') : t('summary.details.show') }}
        </button>
        <template v-if="showDetails">
          <SummaryBreakdownTable :view-type="viewType" :rows="summary.breakdown" :units="units" />
          <SummaryTypeBreakdownTable
            v-if="showTypeBreakdown"
            :rows="summary.typeBreakdown"
            :units="units"
          />
        </template>
      </div>
    </template>

    <!-- Activities recorded in the selected period (hidden for lifetime). -->
    <section v-if="showActivities && !isSummaryPending" class="flex flex-col gap-3">
      <ListPanel
        v-model:page="page"
        :is-loading="isListPending"
        :is-error="isListError"
        :is-empty="isListEmpty"
        :error-title="t('activities.list.error.title')"
        :error-description="t('activities.list.error.description')"
        :retry-label="t('activities.list.error.retry')"
        paginated
        :total-pages="listTotalPages"
        @retry="refetchList"
      >
        <template #header>
          <div
            ref="listHeader"
            class="flex scroll-mt-36 scroll-mb-72 lg:scroll-mb-52 flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-4"
          >
            <div
              v-if="pickedRange"
              class="flex flex-wrap items-center gap-2"
              :class="totalCount > 1 && 'max-[380px]:flex-col max-[380px]:gap-0.5'"
            >
              <Button
                data-clear-period
                size="sm"
                variant="secondary"
                class="max-lg:min-h-11"
                :aria-label="t('summary.period.clear')"
                @click="pick = ''"
              >
                {{ pickedLabel }}<X class="size-3.5" aria-hidden="true" />
              </Button>
              <h2
                v-if="!isListPending && !isListError"
                class="text-meta tabular-nums"
                aria-live="polite"
              >
                {{ t('summary.period.rides', totalCount) }}
              </h2>
            </div>
            <h2 v-else class="text-item-title">
              {{
                isListPending || isListError
                  ? t('summary.activities.title')
                  : t('summary.dash.rides.title', { n: totalCount })
              }}
            </h2>
            <div
              v-if="pickedRange && rangeActions.length"
              class="flex items-center gap-1 max-sm:order-last max-sm:w-full"
            >
              <Button
                v-for="action in rangeActions"
                :key="action.to.name"
                as-child
                variant="ghost"
                size="sm"
                class="text-primary max-lg:min-h-11 max-sm:flex-auto max-sm:gap-1 max-sm:text-meta max-sm:has-[>svg]:px-1"
              >
                <RouterLink :to="action.to">
                  <component :is="action.icon" class="size-4" aria-hidden="true" />{{
                    action.label
                  }}
                </RouterLink>
              </Button>
            </div>
            <ActivitySortPicker
              v-if="!pickedRange || totalCount > 1"
              :class="
                pickedRange && 'max-[380px]:flex-1 max-[380px]:justify-end max-[380px]:[&>div]:w-24'
              "
              v-model:sort-by="sortBy"
              v-model:order="sortOrder"
              :options="SUMMARY_ACTIVITY_SORT_OPTIONS"
            />
          </div>
        </template>

        <template #loading>
          <div class="divide-y divide-border" aria-busy="true">
            <div v-for="n in 6" :key="n" class="flex items-center gap-3 px-4 py-3">
              <Skeleton class="size-10 shrink-0 rounded-full" />
              <div class="flex-1 space-y-2">
                <Skeleton class="h-4 w-1/3" />
                <Skeleton class="h-3 w-1/5" />
              </div>
              <Skeleton class="hidden h-8 w-40 sm:block" />
            </div>
          </div>
        </template>

        <template #empty>
          <EmptyState :title="t('activities.list.empty.filteredTitle')" variant="filtered">
            <template #icon>
              <ActivityIcon class="size-8" aria-hidden="true" />
            </template>
          </EmptyState>
        </template>

        <ul class="divide-y divide-border">
          <li v-for="activity in activities" :key="activity.id">
            <ActivityListItem :activity="activity" :units="units" :columns="visibleColumns" />
          </li>
        </ul>
      </ListPanel>
    </section>
  </section>
</template>
