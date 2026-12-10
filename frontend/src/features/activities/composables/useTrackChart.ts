import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'
import type uPlot from 'uplot'

import { useTheme } from '@/composables/useTheme'

/** Cursor-sync group shared by the elevation profile and the metric charts of one activity. */
export const TRACK_CHART_SYNC_KEY = 'activity-track'

export interface TrackChartOptions {
  /** Element the chart fills; its size drives the chart size. */
  el: Ref<HTMLElement | null>
  /** `[x, y]` columns; x is distance in display units, one entry per track point. */
  data: () => uPlot.AlignedData
  /** The y series (label, stroke, fill, …). */
  series: () => uPlot.Series
  /** Chart indices that start a new GPS segment. */
  breaks: () => readonly number[]
  /** Whether to draw the distance axis. */
  showXAxis: boolean
  /** Formats y tick values. */
  formatY?: (value: number) => string
  /** Track index to mark (map hover or playback), or `null`. */
  activeIndex: () => number | null
  /** Selected track index range to shade, or `null`. */
  selection: () => readonly [number, number] | null
  /** Called with the hovered track index, or `null` when the pointer leaves. */
  onHover: (index: number | null) => void
  /** Called with the dragged track index range. */
  onSelect: (range: [number, number]) => void
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/**
 * Renders one uPlot track chart that shares its cursor with every other chart of
 * the activity, marks the externally active point, shades the selected range and
 * reports hover and drag-selection as track indices.
 *
 * @param opts - Chart wiring.
 */
/** uPlot reads `matchMedia` on import, so it loads with the first chart instead of with the page. */
let uPlotLoader: Promise<typeof uPlot> | null = null
function loadUPlot(): Promise<typeof uPlot> {
  uPlotLoader ??= (async () => {
    const [mod] = await Promise.all([import('uplot'), import('uplot/dist/uPlot.min.css')])
    return mod.default
  })()
  return uPlotLoader
}

export function useTrackChart(opts: TrackChartOptions): void {
  let UPlot: typeof uPlot | null = null
  let chart: uPlot | null = null
  let disposed = false
  let observer: ResizeObserver | null = null

  const axisStroke = () => cssVar('--muted-foreground')
  const gridStroke = () => cssVar('--border')

  function drawOverlays(u: uPlot): void {
    const xs = u.data[0]
    const { left, top, width, height } = u.bbox
    const ctx = u.ctx
    const range = opts.selection()
    if (range) {
      const x0 = u.valToPos(xs[range[0]] ?? 0, 'x', true)
      const x1 = u.valToPos(xs[range[1]] ?? 0, 'x', true)
      ctx.save()
      ctx.fillStyle = cssVar('--primary')
      ctx.globalAlpha = 0.14
      ctx.fillRect(Math.min(x0, x1), top, Math.abs(x1 - x0), height)
      ctx.restore()
    }
    const active = opts.activeIndex()
    if (active !== null && xs[active] !== undefined && u.cursor.idx == null) {
      const x = u.valToPos(xs[active]!, 'x', true)
      if (x >= left && x <= left + width) {
        ctx.save()
        ctx.strokeStyle = cssVar('--foreground')
        ctx.lineWidth = devicePixelRatio
        ctx.setLineDash([4 * devicePixelRatio, 3 * devicePixelRatio])
        ctx.beginPath()
        ctx.moveTo(x, top)
        ctx.lineTo(x, top + height)
        ctx.stroke()
        ctx.restore()
      }
    }
  }

  // Distances at both sides of a recording break coincide. Leave a narrow cut in
  // the line and its fill while keeping both real samples selectable at that distance.
  function chartSeries(): uPlot.Series {
    const series = opts.series()
    const breaks = opts.breaks()
    if (!breaks.length) return series
    return {
      ...series,
      spanGaps: false,
      gaps: (u, _seriesIndex, from, to, nullGaps) => {
        const gaps: uPlot.Series.Gaps = [...nullGaps]
        for (const i of breaks) {
          if (i < from || i > to) continue
          const x = u.valToPos(u.data[0][i]!, 'x', true)
          gaps.push([x - devicePixelRatio, x + devicePixelRatio])
        }
        const merged: uPlot.Series.Gaps = []
        for (const gap of gaps.sort((a, b) => a[0] - b[0])) {
          const last = merged[merged.length - 1]
          if (last && gap[0] <= last[1]) last[1] = Math.max(last[1], gap[1])
          else merged.push([gap[0], gap[1]])
        }
        return merged
      },
    }
  }

  function build(): void {
    const el = opts.el.value
    if (!el || !UPlot) return
    chart?.destroy()
    const axis = {
      stroke: axisStroke,
      grid: { stroke: gridStroke, width: 1 },
      ticks: { show: false },
    }
    chart = new UPlot(
      {
        width: Math.max(1, el.clientWidth),
        height: Math.max(1, el.clientHeight),
        legend: { show: false },
        padding: [6, 4, opts.showXAxis ? 0 : 4, 0],
        cursor: {
          sync: { key: TRACK_CHART_SYNC_KEY },
          points: { show: false },
          drag: { x: true, y: false, setScale: false },
        },
        select: { show: true, left: 0, top: 0, width: 0, height: 0 },
        scales: { x: { time: false } },
        axes: [
          { ...axis, show: opts.showXAxis, size: 24, space: 60 },
          {
            ...axis,
            size: 40,
            space: 24,
            values: (_u, ticks) => ticks.map((v) => (opts.formatY ? opts.formatY(v) : String(v))),
          },
        ],
        series: [{}, chartSeries()],
        hooks: {
          setCursor: [(u) => opts.onHover(u.cursor.idx ?? null)],
          setSelect: [
            (u) => {
              if (u.select.width < 3) return
              const from = u.posToIdx(u.select.left)
              const to = u.posToIdx(u.select.left + u.select.width)
              u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false)
              if (to > from) opts.onSelect([from, to])
            },
          ],
          draw: [drawOverlays],
        },
      },
      opts.data(),
      el,
    )
    // uPlot reports a pointer leaving through setCursor with idx null only when synced charts move;
    // clear the hover explicitly when the pointer leaves this chart.
    chart.over.addEventListener('mouseleave', () => opts.onHover(null))
  }

  onMounted(async () => {
    UPlot = await loadUPlot()
    if (disposed) return
    build()
    observer = new ResizeObserver(() => {
      const el = opts.el.value
      if (!chart || !el) return
      if (el.clientWidth === 0 || el.clientHeight === 0) return
      chart.setSize({ width: el.clientWidth, height: el.clientHeight })
    })
    if (opts.el.value) observer.observe(opts.el.value)
  })

  // New data or series styling (units, metric, grade colours) rebuilds; markers only redraw.
  watch([opts.data, opts.series, opts.breaks], build)
  watch([opts.activeIndex, opts.selection], () => chart?.redraw(false, false))
  watch(useTheme().theme, () => chart?.redraw(false, true), { flush: 'post' })

  onBeforeUnmount(() => {
    disposed = true
    observer?.disconnect()
    chart?.destroy()
    chart = null
  })
}
