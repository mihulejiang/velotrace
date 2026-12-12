<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Chart, registerables } from 'chart.js'
import { BarChart3, LineChart } from '@lucide/vue'

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type {
  SummaryBreakdownRow,
  SummaryDailyRow,
  SummaryTypeBreakdownRow,
  SummaryViewType,
} from '@/features/summary/types'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { presentActivityType } from '@/features/activities/utils/activityType'
import { bucketLabel as periodBucketLabel } from '@/features/summary/utils/period'
import { accumulateValues, buildYearCumulativeSeries } from '@/features/summary/utils/yearCalendar'
import { visibleBuckets } from '@/features/summary/utils/dashboard'
import { DEFAULT_CHART_PALETTE, installChartTheme } from '@/lib/chartTheme'
import { themeColor } from '@/lib/themeColor'

Chart.register(...registerables)
installChartTheme()

type TrendMetric = 'distance' | 'elevation' | 'duration' | 'calories' | 'count'
type PerfMetric = 'speed' | 'hr' | 'power'

const props = withDefaults(
  defineProps<{
    viewType: SummaryViewType
    rows: SummaryBreakdownRow[]
    typeRows: SummaryTypeBreakdownRow[]
    activities?: ActivityRecord[]
    units: Units
    year?: number
    daily?: SummaryDailyRow[]
    previousYearDaily?: SummaryDailyRow[]
  }>(),
  {
    activities: () => [],
    year: undefined,
    daily: () => [],
    previousYearDaily: () => [],
  },
)

const { t, locale } = useI18n()

const { unitLabel } = useUnitFormat()

// The main chart already shows distance. Prefer a second comparable metric until the user chooses.
const selectedMetric = ref<TrendMetric | null>(null)
const trendMetric = computed<TrendMetric>(() => {
  if (selectedMetric.value) return selectedMetric.value
  if (props.rows.filter((row) => row.totalDuration > 0).length >= 2) return 'duration'
  return props.rows.some((row) => row.totalDistance > 0) ? 'distance' : 'count'
})
const trendKind = ref<'bar' | 'line'>('bar')
const trendCumulative = ref(false)
const perfMetric = ref<PerfMetric>('speed')

const trendCanvas = ref<HTMLCanvasElement | null>(null)
const cumulativeCanvas = ref<HTMLCanvasElement | null>(null)
const typeCanvas = ref<HTMLCanvasElement | null>(null)
const perfCanvas = ref<HTMLCanvasElement | null>(null)

let trendChart: Chart<'bar' | 'line', number[], string> | null = null
let cumulativeChart: Chart<'line', (number | null)[], string> | null = null
let typeChart: Chart<'bar', number[], string> | null = null
let perfChart: Chart<'bar' | 'line', (number | null)[], string> | null = null

const TREND_OPTIONS: ReadonlyArray<{ key: TrendMetric; labelKey: string; color: string }> = [
  {
    key: 'distance',
    labelKey: 'summary.metrics.distance',
    color: themeColor('--color-brand') || '#1d9e75',
  },
  {
    key: 'elevation',
    labelKey: 'summary.metrics.elevation',
    color: themeColor('--color-goal') || '#639922',
  },
  {
    key: 'duration',
    labelKey: 'summary.metrics.duration',
    color: themeColor('--color-info') || '#378add',
  },
  {
    key: 'calories',
    labelKey: 'summary.metrics.calories',
    color: themeColor('--color-effort') || '#ef9f27',
  },
  {
    key: 'count',
    labelKey: 'summary.metrics.activities',
    color: themeColor('--color-cadence') || '#a855f7',
  },
]

function bucketLabel(bucket: number): string {
  return periodBucketLabel(props.viewType, bucket, locale.value, (number) =>
    t('summary.breakdown.weekNumber', { number }),
  )
}

function metricUnit(metric: TrendMetric): string {
  if (metric === 'distance') return unitLabel(props.units === 'imperial' ? 'mi' : 'km')
  if (metric === 'elevation') return unitLabel(props.units === 'imperial' ? 'ft' : 'm')
  if (metric === 'duration') return unitLabel('h')
  if (metric === 'calories') return unitLabel('kcal')
  return ''
}

function pickRowMetric(
  row: SummaryBreakdownRow | SummaryTypeBreakdownRow,
  metric: TrendMetric,
): number {
  switch (metric) {
    case 'distance':
      return Number((row.totalDistance / (props.units === 'imperial' ? 1609.34 : 1000)).toFixed(1))
    case 'elevation':
      return Math.round(
        props.units === 'imperial' ? row.totalElevationGain * 3.28084 : row.totalElevationGain,
      )
    case 'duration':
      return Number((row.totalDuration / 3600).toFixed(2))
    case 'calories':
      return Math.round(row.totalCalories)
    case 'count':
      return row.activityCount
  }
}

const perfActivities = computed(() =>
  [...props.activities]
    .filter((a) => a.startTime !== null)
    .sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? '')),
)

const availablePerfMetrics = computed<PerfMetric[]>(() => {
  const list: PerfMetric[] = []
  if (
    perfActivities.value.filter((a) => a.averageSpeed !== null && a.averageSpeed > 0).length >= 2
  ) {
    list.push('speed')
  }
  if (perfActivities.value.filter((a) => a.averageHr !== null && a.averageHr > 0).length >= 2) {
    list.push('hr')
  }
  if (
    perfActivities.value.filter((a) => a.averagePower !== null && a.averagePower > 0).length >= 2
  ) {
    list.push('power')
  }
  return list
})

watch(
  availablePerfMetrics,
  (avail) => {
    if (avail.length > 0 && !avail.includes(perfMetric.value)) {
      perfMetric.value = avail[0]!
    }
  },
  { immediate: true },
)

// A single active period can still have several activity types or active days.
const showTrend = computed(() => props.rows.filter((row) => row.activityCount > 0).length >= 2)
const showYtdCumulative = computed(
  () =>
    props.viewType === 'year' &&
    props.year !== undefined &&
    props.daily.length >= 1 &&
    (props.daily.length >= 2 || props.previousYearDaily.length > 0),
)

const ytdSeries = computed(() =>
  showYtdCumulative.value && props.year !== undefined
    ? buildYearCumulativeSeries(props.year, props.daily, trendMetric.value, props.units)
    : [],
)

const showTypes = computed(() => props.typeRows.length >= 2)
const showMetrics = computed(() => showTrend.value || ytdSeries.value.length > 0 || showTypes.value)
const showPerformance = computed(() => availablePerfMetrics.value.length > 0)

const prevYearCumulativeValues = computed<(number | null)[] | null>(() => {
  if (
    !showYtdCumulative.value ||
    props.year === undefined ||
    props.previousYearDaily.length === 0
  ) {
    return null
  }
  const prev = buildYearCumulativeSeries(
    props.year - 1,
    props.previousYearDaily,
    trendMetric.value,
    props.units,
  )
  if (prev.length === 0) return null
  return ytdSeries.value.map((_, index) => prev[index]?.value ?? null)
})

const ytdLatestDisplay = computed(() => {
  const last = ytdSeries.value[ytdSeries.value.length - 1]
  if (!last) return ''
  const unit = metricUnit(trendMetric.value)
  return `${last.value} ${unit}`.trim()
})

function shortMonthTick(monthNumber: number): string {
  return new Intl.DateTimeFormat(locale.value, { month: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, monthNumber - 1, 1)),
  )
}

function renderTrend(): void {
  if (!trendCanvas.value || props.rows.length === 0) {
    trendChart?.destroy()
    trendChart = null
    return
  }
  const meta = TREND_OPTIONS.find((o) => o.key === trendMetric.value) ?? TREND_OPTIONS[0]!
  const unit = metricUnit(trendMetric.value)
  const useCumulative = props.viewType !== 'year' && trendCumulative.value
  const orderedRows = visibleBuckets(props.rows).map((i) => props.rows[i]!)
  const labels = orderedRows.map((r) => bucketLabel(r.bucket))
  const rawValues = orderedRows.map((r) => pickRowMetric(r, trendMetric.value))
  const values = useCumulative ? accumulateValues(rawValues) : rawValues
  const chartKind = useCumulative ? 'line' : trendKind.value

  trendChart?.destroy()
  trendChart = new Chart<'bar' | 'line', number[], string>(trendCanvas.value, {
    type: chartKind,
    data: {
      labels,
      datasets: [
        {
          label: t(meta.labelKey),
          data: values,
          borderColor: meta.color,
          backgroundColor: chartKind === 'bar' ? `${meta.color}cc` : `${meta.color}24`,
          borderWidth: 2,
          borderRadius: chartKind === 'bar' ? 6 : 0,
          fill: chartKind === 'line',
          tension: 0.3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `${t(meta.labelKey)}: ${ctx.parsed.y} ${unit}`.trim(),
          },
        },
      },
      scales: {
        y: { beginAtZero: true },
      },
    },
  })
}

function renderCumulativeChart(): void {
  if (!cumulativeCanvas.value || !showYtdCumulative.value || ytdSeries.value.length === 0) {
    cumulativeChart?.destroy()
    cumulativeChart = null
    return
  }
  const meta = TREND_OPTIONS.find((o) => o.key === trendMetric.value) ?? TREND_OPTIONS[0]!
  const unit = metricUnit(trendMetric.value)
  const labels = ytdSeries.value.map((p) => p.date)
  const values = ytdSeries.value.map((p) => p.value)
  const mutedColor =
    typeof document !== 'undefined'
      ? getComputedStyle(document.documentElement).getPropertyValue('--muted-foreground').trim() ||
        'rgba(128,128,128,0.7)'
      : 'rgba(128,128,128,0.7)'

  const datasets: Array<{
    label: string
    data: (number | null)[]
    borderColor: string
    backgroundColor?: string
    borderWidth: number
    borderDash?: number[]
    pointRadius: number
    pointHitRadius: number
    fill: boolean
    tension: number
  }> = [
    {
      label: String(props.year),
      data: values,
      borderColor: meta.color,
      backgroundColor: `${meta.color}24`,
      borderWidth: 2,
      pointRadius: 0,
      pointHitRadius: 8,
      fill: true,
      tension: 0.2,
    },
  ]

  if (prevYearCumulativeValues.value && props.year !== undefined) {
    datasets.push({
      label: String(props.year - 1),
      data: prevYearCumulativeValues.value,
      borderColor: mutedColor,
      borderWidth: 1.5,
      borderDash: [5, 4],
      pointRadius: 0,
      pointHitRadius: 8,
      fill: false,
      tension: 0.2,
    })
  }

  cumulativeChart?.destroy()
  cumulativeChart = new Chart<'line', (number | null)[], string>(cumulativeCanvas.value, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: datasets.length > 1 },
        tooltip: {
          callbacks: {
            label: (ctx) =>
              ctx.parsed.y === null ? '' : `${ctx.dataset.label}: ${ctx.parsed.y} ${unit}`.trim(),
          },
        },
      },
      scales: {
        x: {
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            callback: (_val, index) => {
              const dateStr = labels[index]
              if (!dateStr?.endsWith('-01')) return ''
              return shortMonthTick(Number(dateStr.slice(5, 7)))
            },
          },
          grid: { display: false },
        },
        y: { beginAtZero: true },
      },
    },
  })
}

function renderTypeChart(): void {
  if (!typeCanvas.value || props.typeRows.length === 0) {
    typeChart?.destroy()
    typeChart = null
    return
  }
  const labels = props.typeRows.map((r) => t(presentActivityType(r.activityType).labelKey))
  const values = props.typeRows.map((r) => pickRowMetric(r, trendMetric.value))
  const unit = metricUnit(trendMetric.value)
  const palette = DEFAULT_CHART_PALETTE

  typeChart?.destroy()
  typeChart = new Chart<'bar', number[], string>(typeCanvas.value, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: t(
            TREND_OPTIONS.find((o) => o.key === trendMetric.value)?.labelKey ??
              'summary.metrics.distance',
          ),
          data: values,
          backgroundColor: labels.map((_, i) => palette[i % palette.length]!),
          borderRadius: 6,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.parsed.x} ${unit}`.trim(),
          },
        },
      },
      scales: {
        x: { beginAtZero: true },
      },
    },
  })
}

function renderPerfChart(): void {
  if (!perfCanvas.value || !showPerformance.value) {
    perfChart?.destroy()
    perfChart = null
    return
  }
  const labels = perfActivities.value.map((a) => (a.startTime ?? '').slice(5, 10))
  const color =
    perfMetric.value === 'speed'
      ? themeColor('--color-info') || '#378add'
      : perfMetric.value === 'hr'
        ? themeColor('--color-hr') || '#e24b4a'
        : themeColor('--color-effort') || '#ef9f27'
  const unit = unitLabel(
    perfMetric.value === 'speed'
      ? props.units === 'imperial'
        ? 'mph'
        : 'kmh'
      : perfMetric.value === 'hr'
        ? 'bpm'
        : 'w',
  )

  const values = perfActivities.value.map((a) => {
    if (perfMetric.value === 'speed') {
      if (a.averageSpeed === null) return null
      return Number((a.averageSpeed * (props.units === 'imperial' ? 2.23694 : 3.6)).toFixed(1))
    }
    if (perfMetric.value === 'hr') return a.averageHr
    return a.averagePower
  })

  const distances = perfActivities.value.map((a) =>
    Number((a.distance / (props.units === 'imperial' ? 1609.34 : 1000)).toFixed(1)),
  )

  perfChart?.destroy()
  perfChart = new Chart<'bar' | 'line', (number | null)[], string>(perfCanvas.value, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          type: 'bar',
          label: t('summary.metrics.distance'),
          data: distances,
          backgroundColor: 'rgba(29, 158, 117, 0.25)',
          borderRadius: 4,
          yAxisID: 'yDist',
        },
        {
          type: 'line',
          label: t(
            perfMetric.value === 'speed'
              ? 'activities.metrics.avgSpeed'
              : perfMetric.value === 'hr'
                ? 'activities.metrics.avgHr'
                : 'activities.metrics.avgPower',
          ),
          data: values,
          borderColor: color,
          backgroundColor: color,
          borderWidth: 2,
          tension: 0.25,
          spanGaps: true,
          yAxisID: 'yPerf',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        tooltip: {
          callbacks: {
            label: (ctx) => {
              if (ctx.datasetIndex === 0) {
                return `${ctx.dataset.label}: ${ctx.parsed.y} ${metricUnit('distance')}`
              }
              return `${ctx.dataset.label}: ${ctx.parsed.y} ${unit}`
            },
          },
        },
      },
      scales: {
        yDist: { type: 'linear', position: 'left', beginAtZero: true },
        yPerf: { type: 'linear', position: 'right', grid: { drawOnChartArea: false } },
      },
    },
  })
}

watch(
  [
    trendCanvas,
    () => props.rows,
    () => props.viewType,
    () => props.units,
    trendMetric,
    trendKind,
    trendCumulative,
    locale,
  ],
  renderTrend,
  { flush: 'post' },
)
watch(
  [cumulativeCanvas, ytdSeries, prevYearCumulativeValues, trendMetric, locale],
  renderCumulativeChart,
  { flush: 'post' },
)
watch([typeCanvas, () => props.typeRows, () => props.units, trendMetric, locale], renderTypeChart, {
  flush: 'post',
})
watch(
  [perfCanvas, perfActivities, availablePerfMetrics, perfMetric, () => props.units, locale],
  renderPerfChart,
  { flush: 'post' },
)

onBeforeUnmount(() => {
  trendChart?.destroy()
  cumulativeChart?.destroy()
  typeChart?.destroy()
  perfChart?.destroy()
})
</script>

<template>
  <div
    v-if="showMetrics || showPerformance"
    class="grid gap-4"
    :class="showMetrics && showPerformance && !ytdSeries.length && !showTypes && 'lg:grid-cols-2'"
  >
    <Card v-if="showMetrics" class="flex min-w-0 flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 v-if="showTrend" class="text-item-title">
          {{ t('summary.charts.trendTitle') }}
          <span class="text-unit">{{ metricUnit(trendMetric) }}</span>
        </h2>
        <div class="flex flex-wrap items-center gap-1">
          <Button
            v-for="opt in TREND_OPTIONS"
            :key="opt.key"
            variant="ghost"
            size="sm"
            type="button"
            class="px-2 text-xs text-muted-foreground aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
            :aria-pressed="trendMetric === opt.key"
            @click="selectedMetric = opt.key"
          >
            {{ t(opt.labelKey) }}
          </Button>
          <Button
            v-if="showTrend && viewType !== 'year'"
            variant="ghost"
            size="sm"
            type="button"
            class="px-2 text-xs text-muted-foreground aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
            :aria-pressed="trendCumulative"
            @click="trendCumulative = !trendCumulative"
          >
            {{ t('summary.charts.cumulative') }}
          </Button>
          <Button
            v-if="showTrend && (viewType === 'year' || !trendCumulative)"
            variant="ghost"
            size="icon"
            class="size-8"
            :aria-label="t('summary.charts.toggleKind')"
            @click="trendKind = trendKind === 'bar' ? 'line' : 'bar'"
          >
            <LineChart v-if="trendKind === 'bar'" class="size-4" aria-hidden="true" />
            <BarChart3 v-else class="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div
        v-if="showTrend || ytdSeries.length"
        class="grid gap-4"
        :class="showTrend && ytdSeries.length > 0 && 'lg:grid-cols-2'"
      >
        <div v-if="showTrend" class="relative h-48 w-full min-w-0 sm:h-56">
          <canvas ref="trendCanvas" role="img" :aria-label="t('summary.charts.trendTitle')" />
        </div>
        <div v-if="ytdSeries.length" class="flex min-w-0 flex-col gap-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-item-title">{{ t('summary.charts.cumulativeTitle') }}</h2>
            <span class="text-hint font-medium tabular-nums">{{ ytdLatestDisplay }}</span>
          </div>
          <div class="relative h-44 w-full min-w-0 sm:h-48">
            <canvas
              ref="cumulativeCanvas"
              role="img"
              :aria-label="t('summary.charts.cumulativeTitle')"
            />
          </div>
        </div>
      </div>

      <template v-if="showTypes">
        <h2 class="text-item-title">
          {{ t('summary.charts.byTypeTitle') }}
          <span class="text-unit">{{ metricUnit(trendMetric) }}</span>
        </h2>
        <div class="relative w-full min-w-0" :style="{ height: `${typeRows.length * 40 + 36}px` }">
          <canvas ref="typeCanvas" role="img" :aria-label="t('summary.charts.byTypeTitle')" />
        </div>
      </template>
    </Card>

    <Card v-if="showPerformance" class="flex min-w-0 flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-item-title">{{ t('summary.charts.performanceTitle') }}</h2>
        <div v-if="availablePerfMetrics.length > 1" class="flex flex-wrap items-center gap-1">
          <Button
            v-for="m in availablePerfMetrics"
            :key="m"
            variant="ghost"
            size="sm"
            type="button"
            class="px-2 text-xs text-muted-foreground aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
            :aria-pressed="perfMetric === m"
            @click="perfMetric = m"
          >
            {{
              t(
                m === 'speed'
                  ? 'activities.metrics.avgSpeed'
                  : m === 'hr'
                    ? 'activities.metrics.avgHr'
                    : 'activities.metrics.avgPower',
              )
            }}
          </Button>
        </div>
      </div>
      <div class="relative h-48 w-full min-w-0 sm:h-56">
        <canvas ref="perfCanvas" role="img" :aria-label="t('summary.charts.performanceTitle')" />
      </div>
    </Card>
  </div>
</template>
