import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'
import type uPlot from 'uplot'

import i18n from '@/i18n'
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
  /** Label and axis units for the keyboard reader. */
  label: () => string
  unit: () => string
  distanceUnit: () => string
  /** Visible interval in the original, uncut set of chart rows. */
  zoomRange: () => readonly [number, number] | null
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
  onClear: () => void
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/** uPlot reads `matchMedia` on import, so it loads with the first chart instead of with the page. */
let uPlotLoader: Promise<typeof uPlot> | null = null
function loadUPlot(): Promise<typeof uPlot> {
  uPlotLoader ??= (async () => {
    const [mod] = await Promise.all([import('uplot'), import('uplot/dist/uPlot.min.css')])
    return mod.default
  })()
  return uPlotLoader
}

function showCursor(u: uPlot, index: number | null) {
  const value = index === null ? undefined : u.data[0][index]
  u.setCursor({ left: value === undefined ? -10 : u.valToPos(value, 'x'), top: 0 }, false)
}

function showRange(u: uPlot, start: number, end: number) {
  const left = u.valToPos(start, 'x')
  u.setSelect({ left, top: 0, width: u.valToPos(end, 'x') - left, height: u.rect.height }, false)
}

function showSelection(u: uPlot, range: readonly [number, number] | null) {
  const start = range && u.data[0][range[0]]
  const end = range && u.data[0][range[1]]
  if (start != null && end != null) showRange(u, start, end)
  else u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false)
}

function updateReading(u: uPlot, opts: TrackChartOptions) {
  const [first, last] = opts.zoomRange() ?? [0, u.data[0].length - 1]
  const index = Math.max(first, Math.min(last, opts.activeIndex() ?? first))
  const distance = u.data[0][index]
  if (distance == null) return
  const sample = u.data[1]?.[index]
  const reading = sample == null ? '—' : (opts.formatY?.(sample) ?? String(sample))
  u.over.setAttribute('aria-valuemin', String(first + 1))
  u.over.setAttribute('aria-valuemax', String(last + 1))
  u.over.setAttribute('aria-valuenow', String(index + 1))
  u.over.setAttribute(
    'aria-valuetext',
    `${distance.toFixed(3)} ${opts.distanceUnit()} · ${reading} ${opts.unit()}`,
  )
}

// Keep the graph, label and distance axis between the pinned actions and phone tabs.
function revealFocusedChart(over: HTMLElement) {
  if (over.matches(':focus-visible')) over.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function bindKeyboard(u: uPlot, opts: TrackChartOptions) {
  const { over } = u
  over.tabIndex = 0
  over.setAttribute('role', 'slider')
  over.setAttribute('aria-label', opts.label())
  over.setAttribute('aria-description', i18n.global.t('activities.track.keyboardHint'))
  over.classList.add(
    'focus-visible:ring-2',
    'focus-visible:ring-ring',
    'scroll-mt-[calc(env(safe-area-inset-top)+9rem)]',
    'max-lg:scroll-mb-[calc(env(safe-area-inset-bottom)+7rem)]',
    'lg:scroll-mb-8',
  )
  let anchor: number | null = null
  let keyboardIndex: number | null = null
  over.addEventListener('focus', () => revealFocusedChart(over))
  over.addEventListener('blur', () => {
    // The shared cursor may now belong to the map or a pinned touch reading.
    if (keyboardIndex !== null && keyboardIndex === opts.activeIndex()) opts.onHover(null)
    keyboardIndex = null
    anchor = null
  })
  over.addEventListener('pointerdown', () => {
    keyboardIndex = null
    anchor = null
  })
  over.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const [first, last] = opts.zoomRange() ?? [0, u.data[0].length - 1]
    const current = Math.max(first, Math.min(last, opts.activeIndex() ?? first))
    let next = current
    switch (event.key) {
      case 'Home':
        next = first
        break
      case 'End':
        next = last
        break
      case 'ArrowRight':
      case 'ArrowUp':
        next = Math.min(last, current + 1)
        break
      case 'ArrowLeft':
      case 'ArrowDown':
        next = Math.max(first, current - 1)
        break
      case 'Escape':
        event.preventDefault()
        anchor = null
        keyboardIndex = null
        opts.onHover(null)
        opts.onClear()
        return
      default:
        return
    }
    event.preventDefault()
    if (event.shiftKey) {
      anchor ??= current
      if (next !== anchor) opts.onSelect([Math.min(anchor, next), Math.max(anchor, next)])
      else opts.onClear()
    } else anchor = null
    keyboardIndex = next
    opts.onHover(next)
  })
}

function applyZoom(u: uPlot, opts: TrackChartOptions) {
  const [first, last] = opts.zoomRange() ?? [0, u.data[0].length - 1]
  const min = u.data[0][first],
    max = u.data[0][last]
  if (min != null && max != null && max > min) u.setScale('x', { min, max })
  updateReading(u, opts)
}

// Use one input path for touch, pen and mouse. Only the source chart commits a
// range. Preview the linked overlays directly, without redrawing series or computing stats.
function bindPointers(u: uPlot, group: uPlot.SyncPubSub, opts: TrackChartOptions) {
  const { over } = u
  over.style.touchAction = 'pan-y pinch-zoom'
  over.classList.add(
    'cursor-crosshair',
    '[&_.u-select]:bg-primary/20!',
    '[&_.u-select]:border-x',
    '[&_.u-select]:border-primary',
  )
  let drag: {
    id: number
    start: number
    y: number
    moving: boolean
    previous: number | null
  } | null = null
  const xAt = (event: PointerEvent) =>
    Math.min(u.rect.width, Math.max(0, event.clientX - u.rect.left))

  function release() {
    drag = null
    window.removeEventListener('pointerdown', cancel, true)
  }

  function cancel() {
    if (drag?.moving) {
      for (const plot of group.plots) showSelection(plot, opts.selection())
      opts.onHover(drag.previous)
    }
    release()
  }

  over.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return
    u.syncRect()
    drag = {
      id: e.pointerId,
      start: xAt(e),
      y: e.clientY,
      moving: false,
      previous: opts.activeIndex(),
    }
    over.setPointerCapture(e.pointerId)
    // A second finger can land anywhere, including another chart.
    window.addEventListener('pointerdown', cancel, true)
  })

  function update(e: PointerEvent) {
    if (!drag) {
      if (e.pointerType === 'mouse' && e.type === 'pointermove') opts.onHover(u.posToIdx(xAt(e)))
      return
    }
    if (e.pointerId !== drag.id) return
    const x = xAt(e)
    const dx = Math.abs(x - drag.start)
    const dy = Math.abs(e.clientY - drag.y)
    const threshold = e.pointerType === 'mouse' ? 3 : 6
    const end = e.type === 'pointerup'
    if (!drag.moving) {
      if (dy >= threshold && dy > dx && e.pointerType !== 'mouse') return cancel()
      if (dx < threshold) {
        if (end) {
          release()
          opts.onHover(u.posToIdx(x))
        }
        return
      }
      drag.moving = true
    }
    const left = Math.min(drag.start, x)
    const right = Math.max(drag.start, x)
    if (!end) {
      // The brush follows the finger even between sparse samples. Snap only on release.
      const start = u.posToVal(left, 'x')
      const finish = u.posToVal(right, 'x')
      for (const plot of group.plots) showRange(plot, start, finish)
      opts.onHover(u.posToIdx(x))
      return
    }
    const from = u.posToIdx(left)
    const to = u.posToIdx(right)
    if (dx < threshold || from === to) return cancel()
    release()
    opts.onHover(null)
    opts.onSelect([from, to])
  }

  over.addEventListener('pointermove', update)
  over.addEventListener('pointerup', update)
  over.addEventListener('pointercancel', cancel)
  over.addEventListener('lostpointercapture', cancel)
  over.addEventListener('pointerleave', (e) => {
    if (!drag && e.pointerType === 'mouse') opts.onHover(null)
  })
  return cancel
}

/**
 * Renders one uPlot track chart that shares its cursor with every other chart of
 * the activity, marks the externally active point, shades the selected range and
 * reports hover and drag-selection as track indices.
 *
 * @param opts - Chart wiring.
 */
export function useTrackChart(opts: TrackChartOptions): void {
  let UPlot: typeof uPlot | null = null
  let chart: uPlot | null = null
  let disposed = false
  let observer: ResizeObserver | null = null

  const axisStroke = () => cssVar('--muted-foreground')
  const gridStroke = () => cssVar('--border')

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
    const group = UPlot.sync(TRACK_CHART_SYNC_KEY)
    let cancelDrag: (() => void) | undefined
    chart = new UPlot(
      {
        width: Math.max(1, el.clientWidth),
        height: Math.max(1, el.clientHeight),
        legend: { show: false },
        padding: [6, 4, opts.showXAxis ? 0 : 4, 0],
        cursor: {
          sync: { key: TRACK_CHART_SYNC_KEY },
          points: { show: false },
          y: false,
          // Ignore compatibility mouse events synthesized after pointer events.
          bind: {
            mousedown: () => null,
            mousemove: () => null,
            mouseleave: () => null,
            dblclick: () => null,
          },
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
          ready: [
            (u) => {
              cancelDrag = bindPointers(u, group, opts)
              bindKeyboard(u, opts)
              updateReading(u, opts)
              if (opts.zoomRange()) applyZoom(u, opts)
            },
          ],
          draw: [
            (u) => {
              showCursor(u, opts.activeIndex())
              showSelection(u, opts.selection())
            },
          ],
          destroy: [() => cancelDrag?.()],
        },
      },
      opts.data(),
      el,
    )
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

  // Only data or series changes rebuild the chart. Cursor and selection use DOM overlays.
  watch([opts.data, opts.series, opts.breaks], build)
  watch(opts.activeIndex, (index) => {
    if (chart?.status) {
      showCursor(chart, index)
      updateReading(chart, opts)
    }
  })
  watch(opts.zoomRange, () => {
    if (chart?.status) applyZoom(chart, opts)
  })
  watch(
    opts.selection,
    (range, previous) => {
      if (!chart?.status) return
      showSelection(chart, range)
      // Inserting a summary above a keyboard selection shifts the focused chart.
      if (!!range !== !!previous) revealFocusedChart(chart.over)
    },
    { flush: 'post' },
  )
  watch(useTheme().theme, () => chart?.redraw(false, true), { flush: 'post' })

  onBeforeUnmount(() => {
    disposed = true
    observer?.disconnect()
    chart?.destroy()
    chart = null
  })
}
