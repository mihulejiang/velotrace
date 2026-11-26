<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Chart, registerables } from 'chart.js'
import { BarChart3, LineChart } from '@lucide/vue'

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type {
  SummaryBreakdownRow,
  SummaryTypeBreakdownRow,
  SummaryViewType,
} from '@/features/summary/types'

import { Card } from '@/components/ui/card'
import { presentActivityType } from '@/features/activities/utils/activityType'
import { monthNameLabel, weekdayLabel } from '@/features/summary/utils/period'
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
  }>(),
  {
    activities: () => [],
  },
)

const { t, locale } = useI18n()

const trendMetric = ref<TrendMetric>('distance')
const trendKind = ref<'bar' | 'line'>('bar')
const perfMetric = ref<PerfMetric>('speed')

const trendCanvas = ref<HTMLCanvasElement | null>(null)
const typeCanvas = ref<HTMLCanvasElement | null>(null)
const perfCanvas = ref<HTMLCanvasElement | null>(null)

let trendChart: Chart<'bar' | 'line', number[], string> | null = null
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
  switch (props.viewType) {
    case 'week':
      return weekdayLabel(bucket, locale.value)
    case 'month':
      return t('summary.breakdown.weekNumber', { number: bucket })
    case 'year':
      return monthNameLabel(bucket, locale.value)
    case 'lifetime':
      return String(bucket)
  }
}

function metricUnit(metric: TrendMetric): string {
  if (metric === 'distance') return props.units === 'imperial' ? 'mi' : 'km'
  if (metric === 'elevation') return props.units === 'imperial' ? 'ft' : 'm'
  if (metric === 'duration') return 'h'
  if (metric === 'calories') return 'kcal'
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
  if (perfActivities.value.some((a) => a.averageSpeed !== null && a.averageSpeed > 0)) {
    list.push('speed')
  }
  if (perfActivities.value.some((a) => a.averageHr !== null && a.averageHr > 0)) {
    list.push('hr')
  }
  if (perfActivities.value.some((a) => a.averagePower !== null && a.averagePower > 0)) {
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

function renderTrend(): void {
  if (!trendCanvas.value || props.rows.length === 0) {
    trendChart?.destroy()
    trendChart = null
    return
  }
  const meta = TREND_OPTIONS.find((o) => o.key === trendMetric.value) ?? TREND_OPTIONS[0]!
  const unit = metricUnit(trendMetric.value)
  const labels = props.rows.map((r) => bucketLabel(r.bucket))
  const values = props.rows.map((r) => pickRowMetric(r, trendMetric.value))

  trendChart?.destroy()
  trendChart = new Chart<'bar' | 'line', number[], string>(trendCanvas.value, {
    type: trendKind.value,
    data: {
      labels,
      datasets: [
        {
          label: t(meta.labelKey),
          data: values,
          borderColor: meta.color,
          backgroundColor: trendKind.value === 'bar' ? `${meta.color}cc` : `${meta.color}24`,
          borderWidth: 2,
          borderRadius: trendKind.value === 'bar' ? 6 : 0,
          fill: trendKind.value === 'line',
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
  if (
    !perfCanvas.value ||
    perfActivities.value.length < 2 ||
    availablePerfMetrics.value.length === 0
  ) {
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
  const unit =
    perfMetric.value === 'speed'
      ? props.units === 'imperial'
        ? 'mph'
        : 'km/h'
      : perfMetric.value === 'hr'
        ? 'bpm'
        : 'W'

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
                return `${ctx.dataset.label}: ${ctx.parsed.y} ${props.units === 'imperial' ? 'mi' : 'km'}`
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

onMounted(() => {
  renderTrend()
  renderTypeChart()
  renderPerfChart()
})

watch(
  [
    trendCanvas,
    () => props.rows,
    () => props.viewType,
    () => props.units,
    trendMetric,
    trendKind,
    locale,
  ],
  renderTrend,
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
  typeChart?.destroy()
  perfChart?.destroy()
})
</script>

<template>
  <div v-if="rows.length > 0" class="grid gap-3 lg:grid-cols-2">
    <!-- Period trend chart -->
    <Card
      class="flex min-w-0 flex-col gap-3"
      :class="typeRows.length === 0 && perfActivities.length < 2 ? 'lg:col-span-2' : ''"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-item-title">{{ t('summary.charts.trendTitle') }}</h2>
        <div class="flex flex-wrap items-center gap-1">
          <button
            v-for="opt in TREND_OPTIONS"
            :key="opt.key"
            type="button"
            class="rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
            :class="
              trendMetric === opt.key
                ? 'border-border bg-secondary text-secondary-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            "
            @click="trendMetric = opt.key"
          >
            {{ t(opt.labelKey) }}
          </button>
          <button
            type="button"
            class="ms-1 inline-flex size-7 items-center justify-center rounded-input border border-border text-muted-foreground hover:bg-muted hover:text-foreground"
            :aria-label="t('summary.charts.toggleKind')"
            @click="trendKind = trendKind === 'bar' ? 'line' : 'bar'"
          >
            <LineChart v-if="trendKind === 'bar'" class="size-3.5" />
            <BarChart3 v-else class="size-3.5" />
          </button>
        </div>
      </div>
      <div class="relative h-60 w-full min-w-0">
        <canvas ref="trendCanvas" />
      </div>
    </Card>

    <!-- Type breakdown bar chart -->
    <Card v-if="typeRows.length > 0" class="flex min-w-0 flex-col gap-3">
      <h2 class="text-item-title">{{ t('summary.charts.byTypeTitle') }}</h2>
      <div class="relative h-60 w-full min-w-0">
        <canvas ref="typeCanvas" />
      </div>
    </Card>

    <!-- Per-ride performance progression -->
    <Card
      v-if="perfActivities.length >= 2 && availablePerfMetrics.length > 0"
      class="flex min-w-0 flex-col gap-3 lg:col-span-2"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-item-title">{{ t('summary.charts.performanceTitle') }}</h2>
        <div class="flex items-center gap-1">
          <button
            v-for="m in availablePerfMetrics"
            :key="m"
            type="button"
            class="rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
            :class="
              perfMetric === m
                ? 'border-border bg-secondary text-secondary-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            "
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
          </button>
        </div>
      </div>
      <div class="relative h-60 w-full min-w-0">
        <canvas ref="perfCanvas" />
      </div>
    </Card>
  </div>
</template>
