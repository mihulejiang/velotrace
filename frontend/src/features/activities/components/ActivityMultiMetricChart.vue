<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Chart, registerables, type ChartDataset, type Plugin } from 'chart.js'
import zoomPlugin from 'chartjs-plugin-zoom'
import { RotateCcw } from '@lucide/vue'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import type { Units } from '@/features/activities/utils/format'
import type { OverlayMetric } from '@/features/activities/utils/multiMetricAxes'

import { Card } from '@/components/ui/card'
import { installChartTheme } from '@/lib/chartTheme'
import { themeColor } from '@/lib/themeColor'
import { metricAxes } from '@/features/activities/utils/multiMetricAxes'

Chart.register(...registerables, zoomPlugin)
installChartTheme()

const props = withDefaults(
  defineProps<{
    telemetry: AlignedTrackPoint[]
    activeIndex?: number | null
    units?: Units
  }>(),
  {
    activeIndex: null,
    units: 'metric',
  },
)

const emit = defineEmits<{
  'hover-index': [index: number | null]
}>()

const { t } = useI18n()
const canvasRef = ref<HTMLCanvasElement | null>(null)
let chart: Chart<'line', (number | null)[], string> | null = null

const METRIC_META: Record<
  OverlayMetric,
  { labelKey: string; color: string; unitMetric: string; unitImperial: string }
> = {
  elevation: {
    labelKey: 'activities.streams.elevation',
    color: themeColor('--color-goal') || '#639922',
    unitMetric: 'm',
    unitImperial: 'ft',
  },
  grade: {
    labelKey: 'activities.map3d.color.grade',
    color: themeColor('--color-brand') || '#1d9e75',
    unitMetric: '%',
    unitImperial: '%',
  },
  speed: {
    labelKey: 'activities.streams.speed',
    color: themeColor('--color-info') || '#378add',
    unitMetric: 'km/h',
    unitImperial: 'mph',
  },
  hr: {
    labelKey: 'activities.streams.heartRate',
    color: themeColor('--color-hr') || '#e24b4a',
    unitMetric: 'bpm',
    unitImperial: 'bpm',
  },
  power: {
    labelKey: 'activities.streams.power',
    color: themeColor('--color-effort') || '#ef9f27',
    unitMetric: 'W',
    unitImperial: 'W',
  },
  cadence: {
    labelKey: 'activities.streams.cadence',
    color: themeColor('--color-cadence') || '#a855f7',
    unitMetric: 'rpm',
    unitImperial: 'rpm',
  },
}

const availableMetrics = computed<OverlayMetric[]>(() => {
  const pts = props.telemetry
  const list: OverlayMetric[] = []
  if (pts.some((p) => p.elevationM !== null)) list.push('elevation')
  if (pts.some((p) => p.gradePct !== null)) list.push('grade')
  if (pts.some((p) => p.speedKmh !== null)) list.push('speed')
  if (pts.some((p) => p.hr !== null)) list.push('hr')
  if (pts.some((p) => p.power !== null)) list.push('power')
  if (pts.some((p) => p.cadence !== null)) list.push('cadence')
  return list
})

const selectedMetrics = ref<OverlayMetric[]>(['elevation', 'speed', 'hr'])

watch(
  availableMetrics,
  (avail) => {
    const kept = selectedMetrics.value.filter((m) => avail.includes(m))
    if (kept.length >= 2) {
      selectedMetrics.value = kept
      return
    }
    const defaults: OverlayMetric[] = []
    for (const candidate of ['elevation', 'speed', 'hr', 'power', 'grade', 'cadence'] as const) {
      if (avail.includes(candidate) && defaults.length < 3) {
        defaults.push(candidate)
      }
    }
    selectedMetrics.value = defaults
  },
  { immediate: true },
)

/** Downsample indices to at most 400 slots for crisp 60 FPS multi-line rendering. */
const sampledPoints = computed(() => {
  const pts = props.telemetry
  const maxSamples = 400
  if (pts.length <= maxSamples) return pts
  const out: AlignedTrackPoint[] = []
  const step = (pts.length - 1) / (maxSamples - 1)
  for (let i = 0; i < maxSamples - 1; i += 1) {
    out.push(pts[Math.round(i * step)]!)
  }
  out.push(pts[pts.length - 1]!)
  return out
})

function toggleMetric(metric: OverlayMetric): void {
  if (selectedMetrics.value.includes(metric)) {
    if (selectedMetrics.value.length <= 1) return
    selectedMetrics.value = selectedMetrics.value.filter((m) => m !== metric)
  } else {
    selectedMetrics.value = [...selectedMetrics.value, metric]
  }
}

function metricValue(pt: AlignedTrackPoint, metric: OverlayMetric): number | null {
  switch (metric) {
    case 'elevation':
      if (pt.elevationM === null) return null
      return props.units === 'imperial' ? pt.elevationM * 3.28084 : pt.elevationM
    case 'grade':
      return pt.gradePct
    case 'speed':
      if (pt.speedKmh === null) return null
      return props.units === 'imperial' ? pt.speedKmh * 0.621371 : pt.speedKmh
    case 'hr':
      return pt.hr
    case 'power':
      return pt.power
    case 'cadence':
      return pt.cadence
  }
}

/** Vertical playhead plugin synced with the 3D map playback cursor. */
const activeCursorPlugin: Plugin<'line'> = {
  id: 'activeCursorLine',
  afterDatasetsDraw(c) {
    const active = props.activeIndex
    if (active === null || active === undefined || sampledPoints.value.length === 0) return
    let bestSlot = 0
    let bestDiff = Infinity
    for (let i = 0; i < sampledPoints.value.length; i += 1) {
      const diff = Math.abs(sampledPoints.value[i]!.index - active)
      if (diff < bestDiff) {
        bestDiff = diff
        bestSlot = i
      }
    }
    const xScale = c.scales.x
    if (!xScale) return
    const x = xScale.getPixelForValue(bestSlot)
    const { top, bottom } = c.chartArea
    const ctx = c.ctx
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(x, top)
    ctx.lineTo(x, bottom)
    ctx.lineWidth = 2
    ctx.strokeStyle = '#0ea5e9'
    ctx.setLineDash([4, 3])
    ctx.stroke()
    ctx.restore()
  },
}

function buildDatasets(): ChartDataset<'line', (number | null)[]>[] {
  const pts = sampledPoints.value
  const axes = metricAxes(selectedMetrics.value)
  return selectedMetrics.value.map((metric) => {
    const meta = METRIC_META[metric]
    const isEle = metric === 'elevation'
    return {
      label: t(meta.labelKey),
      data: pts.map((p) => metricValue(p, metric)),
      borderColor: meta.color,
      backgroundColor: isEle ? `${meta.color}28` : 'transparent',
      borderWidth: isEle ? 1.5 : 2,
      fill: isEle,
      tension: 0.25,
      pointRadius: 0,
      pointHoverRadius: 4,
      spanGaps: true,
      yAxisID: axes[metric]!.id,
    }
  })
}

function buildLabels(): string[] {
  return sampledPoints.value.map((pt) =>
    props.units === 'imperial'
      ? (pt.distanceM / 1609.34).toFixed(1)
      : (pt.distanceM / 1000).toFixed(1),
  )
}

/** One y scale per selected metric, so each metric is scaled to its own range. */
function buildScales() {
  const scales: Record<string, object> = {
    x: { display: true, ticks: { maxTicksLimit: 10 } },
  }
  for (const [metric, axis] of Object.entries(metricAxes(selectedMetrics.value))) {
    scales[axis.id] = {
      type: 'linear',
      position: axis.position,
      display: axis.display,
      grid: { drawOnChartArea: axis.drawGrid },
      ticks: { color: METRIC_META[metric as OverlayMetric].color },
    }
  }
  return scales
}

function renderChart(): void {
  if (!canvasRef.value || sampledPoints.value.length < 2) return
  const distUnit = props.units === 'imperial' ? 'mi' : 'km'

  if (chart) {
    chart.data.labels = buildLabels()
    chart.data.datasets = buildDatasets()
    chart.options.scales = buildScales()
    chart.update('none')
    return
  }

  chart = new Chart<'line', (number | null)[], string>(canvasRef.value, {
    type: 'line',
    data: {
      labels: buildLabels(),
      datasets: buildDatasets(),
    },
    plugins: [activeCursorPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      onHover: (_evt, elements) => {
        const slot = elements[0]?.index
        if (slot !== undefined && sampledPoints.value[slot]) {
          emit('hover-index', sampledPoints.value[slot]!.index)
        }
      },
      onClick: (_evt, elements) => {
        const slot = elements[0]?.index
        if (slot !== undefined && sampledPoints.value[slot]) {
          emit('hover-index', sampledPoints.value[slot]!.index)
        }
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => {
              const raw = items[0]?.label ?? ''
              return raw ? `${raw} ${distUnit}` : ''
            },
            label: (ctx) => {
              const metric = selectedMetrics.value[ctx.datasetIndex]
              const val = ctx.parsed.y
              if (!metric || val === null || val === undefined) return ''
              const meta = METRIC_META[metric]
              const unit = props.units === 'imperial' ? meta.unitImperial : meta.unitMetric
              const formatted =
                metric === 'speed' || metric === 'grade' ? val.toFixed(1) : Math.round(val)
              return `${t(meta.labelKey)}: ${formatted} ${unit}`
            },
          },
        },
        zoom: {
          // Ctrl + wheel, so a plain wheel keeps scrolling the page.
          zoom: {
            wheel: { enabled: true, modifierKey: 'ctrl' },
            pinch: { enabled: true },
            mode: 'x',
          },
          pan: { enabled: true, mode: 'x' },
        },
      },
      scales: buildScales(),
    },
  })
}

function resetZoom(): void {
  chart?.resetZoom()
}

function onMouseLeave(): void {
  emit('hover-index', null)
}

onMounted(renderChart)
watch([sampledPoints, selectedMetrics, () => props.units], renderChart)
watch(
  () => props.activeIndex,
  () => {
    chart?.draw()
  },
)

onBeforeUnmount(() => {
  chart?.destroy()
  chart = null
})
</script>

<template>
  <Card v-if="availableMetrics.length >= 2" class="flex min-w-0 flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 class="text-card-heading">{{ t('activities.multiChart.title') }}</h3>
        <p class="text-hint">{{ t('activities.multiChart.subtitle') }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="metric in availableMetrics"
          :key="metric"
          type="button"
          class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
          :class="
            selectedMetrics.includes(metric)
              ? 'border-border bg-secondary text-secondary-foreground'
              : 'border-border bg-card text-muted-foreground hover:text-foreground'
          "
          @click="toggleMetric(metric)"
        >
          <span
            class="size-2 rounded-full"
            :style="{ backgroundColor: METRIC_META[metric].color }"
          />
          <span>{{ t(METRIC_META[metric].labelKey) }}</span>
        </button>
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-input border border-border text-muted-foreground hover:bg-muted hover:text-foreground"
          :title="t('activities.multiChart.resetZoom')"
          :aria-label="t('activities.multiChart.resetZoom')"
          @click="resetZoom"
        >
          <RotateCcw class="size-3.5" />
        </button>
      </div>
    </div>

    <div class="relative h-64 w-full min-w-0" @mouseleave="onMouseLeave">
      <canvas ref="canvasRef" />
    </div>
  </Card>
</template>
