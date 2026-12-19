/**
 * The share set (cover, route, data, charts) at 3:4, drawn on a canvas with no map tiles, so it needs no
 * network and every page is exactly what is downloaded.
 */

import { trackSegments } from '@/features/activities/utils/trackTelemetry'
import type { Rect } from './posterLayout'
import { drawRoute, type PosterMetric } from './posterRender'
import type { RouteSample } from './route3d'

/** Export size of every page, in pixels (3:4). */
export const SHARE_SET_WIDTH = 1080
export const SHARE_SET_HEIGHT = 1440

/** One line chart on the charts page. */
export interface ShareSetSeries {
  label: string
  unit: string
  color: string
  /** Values in track order; `null` where the stream has no sample. */
  values: (number | null)[]
  /** Average, already formatted with its unit. */
  average: string
}

/** Everything the selected pages show, already formatted. */
export interface ShareSetContent {
  title: string
  /** Date and place line under the title. */
  subtitle: string
  /** The three headline numbers on the cover. */
  hero: PosterMetric[]
  /** Every metric on the data page. */
  metrics: PosterMetric[]
  /** Route samples in track order. */
  samples: RouteSample[]
  breaks?: number[]
  /** Elevation per sample for the route page's profile, `null` where unknown. */
  elevations: (number | null)[]
  /** Route facts under the profile (climb, descent, top, steepest). */
  routeFacts: PosterMetric[]
  /** Up to three line charts. */
  series: ShareSetSeries[]
  /** Total distance, formatted, for the charts' x axis. */
  distanceLabel: string
  /** Page headings: route, data, charts. */
  headings: { route: string; data: string; charts: string }
  brand: string
  routeColor: string
  fontFamily: string
}

const BG_TOP = '#0b1220'
const BG_BOTTOM = '#162033'
const TEXT = '#f8fafc'
const MUTED = 'rgba(226,232,240,0.62)'
const PAD = 72

/**
 * Evenly picks at most `count` values, keeping the first and the last.
 *
 * @param values - The values.
 * @param count - The most to keep.
 * @returns The picked values, in order.
 */
export function downsample<T>(values: readonly T[], count: number): T[] {
  if (values.length <= count) return [...values]
  if (count <= 1) return values.slice(0, Math.max(0, count))
  const step = (values.length - 1) / (count - 1)
  return Array.from({ length: count }, (_, i) => values[Math.round(i * step)]!)
}

/**
 * Centred moving average over `window` samples; a gap (`null`) stays a gap and is left out of its neighbours'
 * averages.
 *
 * @param values - Values in order.
 * @param window - Samples averaged around each one (odd works best).
 * @returns The smoothed values.
 */
export function smooth(values: readonly (number | null)[], window: number): (number | null)[] {
  const half = Math.floor(Math.max(1, window) / 2)
  return values.map((v, i) => {
    if (v === null || !Number.isFinite(v)) return null
    let sum = 0
    let count = 0
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      const w = values[j]
      if (w !== null && w !== undefined && Number.isFinite(w)) {
        sum += w
        count += 1
      }
    }
    return sum / count
  })
}

/** Smooth only within a recording segment and keep a visible gap after downsampling. */
export function sampleSeries(
  values: readonly (number | null)[],
  max: number,
  breaks: readonly number[] = [],
  window = 1,
): (number | null)[] {
  const starts = new Set(breaks)
  const runs = trackSegments(values.length, (i) => starts.has(i))
  return runs.flatMap(({ start, end }) => {
    const count = Math.max(2, Math.round((max * (end - start)) / values.length))
    const samples = values.slice(start, end)
    const part = downsample(window > 1 ? smooth(samples, window) : samples, count)
    return start === 0 ? part : [null, ...part]
  })
}

/**
 * Splits text into at most `maxLines` lines that fit `maxWidth`, breaking anywhere (titles mix CJK and Latin);
 * the last line is cut with an ellipsis when the text does not fit.
 *
 * @param text - The text.
 * @param maxWidth - Line width in pixels.
 * @param maxLines - Most lines.
 * @param measure - Width of a string in pixels.
 * @returns The lines.
 */
export function wrapText(
  text: string,
  maxWidth: number,
  maxLines: number,
  measure: (s: string) => number,
): string[] {
  const lines: string[] = []
  let rest = text
  while (rest && lines.length < maxLines) {
    let end = rest.length
    while (end > 1 && measure(rest.slice(0, end)) > maxWidth) end -= 1
    if (lines.length === maxLines - 1 && end < rest.length) {
      while (end > 1 && measure(`${rest.slice(0, end)}…`) > maxWidth) end -= 1
      lines.push(`${rest.slice(0, end)}…`)
      return lines
    }
    lines.push(rest.slice(0, end))
    rest = rest.slice(end).trimStart()
  }
  return lines
}

/**
 * Projects a series into a box: x across by index, y from its minimum to maximum. Gaps (`null`) break the line.
 *
 * @param values - Values in order.
 * @param box - Target box.
 * @returns Line runs between gaps, each a list of points; empty when the series has no value.
 */
export function seriesRuns(
  values: readonly (number | null)[],
  box: Rect,
): { x: number; y: number }[][] {
  const present = values.filter((v): v is number => v !== null && Number.isFinite(v))
  if (present.length === 0) return []
  const min = Math.min(...present)
  const span = Math.max(...present) - min || 1
  const step = values.length > 1 ? box.width / (values.length - 1) : 0
  const runs: { x: number; y: number }[][] = []
  let run: { x: number; y: number }[] = []
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      if (run.length) runs.push(run)
      run = []
      return
    }
    run.push({ x: box.x + i * step, y: box.y + box.height - ((v - min) / span) * box.height })
  })
  if (run.length) runs.push(run)
  return runs
}

function font(c: ShareSetContent, size: number, weight = 400): string {
  return `${weight} ${size}px ${c.fontFamily}`
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return `${text.slice(0, lo)}…`
}

function background(ctx: CanvasRenderingContext2D): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, SHARE_SET_HEIGHT)
  gradient.addColorStop(0, BG_TOP)
  gradient.addColorStop(1, BG_BOTTOM)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, SHARE_SET_WIDTH, SHARE_SET_HEIGHT)
}

function footer(
  ctx: CanvasRenderingContext2D,
  c: ShareSetContent,
  page: number,
  total: number,
): void {
  ctx.font = font(c, 26, 500)
  ctx.fillStyle = MUTED
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillText(c.brand, PAD, SHARE_SET_HEIGHT - PAD + 8)
  ctx.textAlign = 'right'
  ctx.fillText(`${page} / ${total}`, SHARE_SET_WIDTH - PAD, SHARE_SET_HEIGHT - PAD + 8)
  ctx.textAlign = 'left'
}

function heading(ctx: CanvasRenderingContext2D, c: ShareSetContent, text: string): number {
  ctx.fillStyle = c.routeColor
  ctx.fillRect(PAD, PAD + 6, 10, 52)
  ctx.font = font(c, 54, 700)
  ctx.fillStyle = TEXT
  ctx.textBaseline = 'top'
  ctx.fillText(fitText(ctx, text, SHARE_SET_WIDTH - PAD * 2 - 30), PAD + 30, PAD)
  ctx.font = font(c, 28, 400)
  ctx.fillStyle = MUTED
  ctx.fillText(
    fitText(ctx, [c.title, c.subtitle].filter(Boolean).join(' · '), SHARE_SET_WIDTH - PAD * 2),
    PAD,
    PAD + 78,
  )
  return PAD + 140
}

function metricValue(
  ctx: CanvasRenderingContext2D,
  c: ShareSetContent,
  m: PosterMetric,
  x: number,
  y: number,
  size: number,
  maxWidth: number,
): void {
  // Shrink the number (and its unit with it) until both fit the column.
  let fitted = size
  const widthAt = (px: number): number => {
    ctx.font = font(c, px, 700)
    const valueWidth = ctx.measureText(m.value).width
    if (!m.unit) return valueWidth
    ctx.font = font(c, Math.round(px * 0.42), 500)
    return valueWidth + 10 + ctx.measureText(m.unit).width
  }
  while (fitted > 24 && widthAt(fitted) > maxWidth) fitted -= 2
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(c, fitted, 700)
  ctx.fillStyle = TEXT
  ctx.fillText(m.value, x, y)
  if (m.unit) {
    const w = ctx.measureText(m.value).width
    ctx.font = font(c, Math.round(fitted * 0.42), 500)
    ctx.fillStyle = MUTED
    ctx.fillText(m.unit, x + w + 10, y)
  }
}

/** the route in 3D over the title and the three headline numbers. */
function drawShareSetCover(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const glow = ctx.createRadialGradient(SHARE_SET_WIDTH / 2, 520, 40, SHARE_SET_WIDTH / 2, 520, 700)
  glow.addColorStop(0, 'rgba(249,115,22,0.18)')
  glow.addColorStop(1, 'rgba(249,115,22,0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, SHARE_SET_WIDTH, SHARE_SET_HEIGHT)
  drawRoute(
    ctx,
    {
      samples: c.samples,
      view: { mode: '3d', bearing: 0, pitch: 52, exaggeration: 1.2 },
      opacity: 1,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
    },
    { x: PAD, y: PAD + 40, width: SHARE_SET_WIDTH - PAD * 2, height: 760 },
    c.routeColor,
    1,
  )
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(c, 74, 800)
  ctx.fillStyle = TEXT
  const lines = wrapText(
    c.title,
    SHARE_SET_WIDTH - PAD * 2,
    2,
    (text) => ctx.measureText(text).width,
  )
  if (c.samples.length === 0) ctx.translate(0, -300)
  const titleTop = 1000 - (lines.length - 1) * 86
  lines.forEach((line, i) => ctx.fillText(line, PAD, titleTop + i * 86))
  ctx.font = font(c, 32, 400)
  ctx.fillStyle = MUTED
  ctx.fillText(fitText(ctx, c.subtitle, SHARE_SET_WIDTH - PAD * 2), PAD, 1056)
  const columnWidth = (SHARE_SET_WIDTH - PAD * 2) / Math.max(1, c.hero.length)
  c.hero.forEach((m, i) => {
    const x = PAD + i * columnWidth
    ctx.font = font(c, 28, 500)
    ctx.fillStyle = MUTED
    ctx.fillText(m.label, x, 1150)
    metricValue(ctx, c, m, x, 1232, 72, columnWidth - 24)
  })
}

/** the route from above with an elevation profile and the route's facts. */
function drawShareSetRoute(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const top = heading(ctx, c, c.headings.route)
  const mapBox = { x: PAD, y: top + 10, width: SHARE_SET_WIDTH - PAD * 2, height: 640 }
  ctx.fillStyle = 'rgba(255,255,255,0.04)'
  ctx.beginPath()
  ctx.roundRect(mapBox.x - 16, mapBox.y - 16, mapBox.width + 32, mapBox.height + 32, 28)
  ctx.fill()
  drawRoute(
    ctx,
    {
      samples: c.samples,
      view: { mode: '2d', bearing: 0, pitch: 0, exaggeration: 1 },
      opacity: 1,
      scale: 0.92,
      offsetX: 0,
      offsetY: 0,
    },
    {
      ...mapBox,
      x: mapBox.x + mapBox.width * 0.04,
      y: mapBox.y + mapBox.height * 0.04,
      width: mapBox.width * 0.92,
      height: mapBox.height * 0.92,
    },
    c.routeColor,
    1,
  )

  const profileBox = {
    x: PAD,
    y: mapBox.y + mapBox.height + 70,
    width: SHARE_SET_WIDTH - PAD * 2,
    height: 220,
  }
  const runs = seriesRuns(sampleSeries(c.elevations, 400, c.breaks), profileBox)
  if (runs.length) {
    const fill = ctx.createLinearGradient(0, profileBox.y, 0, profileBox.y + profileBox.height)
    fill.addColorStop(0, 'rgba(249,115,22,0.55)')
    fill.addColorStop(1, 'rgba(249,115,22,0.05)')
    for (const run of runs) {
      ctx.beginPath()
      ctx.moveTo(run[0]!.x, profileBox.y + profileBox.height)
      run.forEach((p) => ctx.lineTo(p.x, p.y))
      ctx.lineTo(run[run.length - 1]!.x, profileBox.y + profileBox.height)
      ctx.closePath()
      ctx.fillStyle = fill
      ctx.fill()
      ctx.beginPath()
      run.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
      ctx.strokeStyle = c.routeColor
      ctx.lineWidth = 4
      ctx.stroke()
    }
  }
  const factsY = profileBox.y + profileBox.height + 70
  const columnWidth = (SHARE_SET_WIDTH - PAD * 2) / Math.max(1, c.routeFacts.length)
  c.routeFacts.forEach((m, i) => {
    const x = PAD + i * columnWidth
    ctx.textBaseline = 'alphabetic'
    ctx.font = font(c, 24, 500)
    ctx.fillStyle = MUTED
    ctx.fillText(m.label, x, factsY)
    metricValue(ctx, c, m, x, factsY + 54, 44, columnWidth - 16)
  })
}

/** every metric in a two-column grid. */
function drawShareSetData(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const top = heading(ctx, c, c.headings.data)
  const metrics = c.metrics.slice(0, 12)
  const rows = Math.ceil(metrics.length / 2)
  const rowHeight = Math.min(180, (SHARE_SET_HEIGHT - top - PAD * 2 - 40) / Math.max(1, rows))
  const columnWidth = (SHARE_SET_WIDTH - PAD * 2 - 24) / 2
  metrics.forEach((m, i) => {
    const x = PAD + (i % 2) * (columnWidth + 24)
    const y = top + 20 + Math.floor(i / 2) * rowHeight
    ctx.fillStyle = 'rgba(255,255,255,0.05)'
    ctx.beginPath()
    ctx.roundRect(x, y, columnWidth, rowHeight - 20, 22)
    ctx.fill()
    ctx.textBaseline = 'alphabetic'
    ctx.font = font(c, 26, 500)
    ctx.fillStyle = MUTED
    ctx.fillText(fitText(ctx, m.label, columnWidth - 56), x + 28, y + 50)
    metricValue(ctx, c, m, x + 28, y + rowHeight - 50, 58, columnWidth - 56)
  })
}

/** up to three line charts against distance. */
function drawShareSetCharts(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const top = heading(ctx, c, c.headings.charts)
  const series = c.series
  const gap = 56
  const blockHeight =
    (SHARE_SET_HEIGHT - top - PAD * 2 - 60 - gap * (series.length - 1)) / Math.max(1, series.length)
  series.forEach((s, i) => {
    const y = top + 20 + i * (blockHeight + gap)
    ctx.textBaseline = 'alphabetic'
    ctx.font = font(c, 30, 600)
    ctx.fillStyle = s.color
    ctx.fillText(s.label, PAD, y + 30)
    ctx.textAlign = 'right'
    ctx.font = font(c, 28, 500)
    ctx.fillStyle = TEXT
    ctx.fillText(s.average, SHARE_SET_WIDTH - PAD, y + 30)
    ctx.textAlign = 'left'
    const box = { x: PAD, y: y + 56, width: SHARE_SET_WIDTH - PAD * 2, height: blockHeight - 70 }
    ctx.fillStyle = 'rgba(255,255,255,0.04)'
    ctx.fillRect(box.x, box.y, box.width, box.height)
    ctx.strokeStyle = s.color
    ctx.lineWidth = 3
    ctx.lineJoin = 'round'
    for (const run of seriesRuns(s.values, box)) {
      ctx.beginPath()
      run.forEach((p, j) => (j === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
      ctx.stroke()
    }
  })
  ctx.font = font(c, 24, 500)
  ctx.fillStyle = MUTED
  ctx.textBaseline = 'alphabetic'
  ctx.fillText('0', PAD, SHARE_SET_HEIGHT - PAD - 52)
  ctx.textAlign = 'right'
  ctx.fillText(c.distanceLabel, SHARE_SET_WIDTH - PAD, SHARE_SET_HEIGHT - PAD - 52)
  ctx.textAlign = 'left'
}

const drawPage = {
  cover: drawShareSetCover,
  route: drawShareSetRoute,
  data: drawShareSetData,
  charts: drawShareSetCharts,
}
type Page = keyof typeof drawPage

/** Select pages using only data that survives the activity's sharing settings. */
export function shareSetPages(c: Pick<ShareSetContent, 'samples' | 'metrics' | 'series'>): Page[] {
  const pages: Page[] = ['cover']
  if (
    c.samples.some(
      ([lng, lat, , gap], i) =>
        i > 0 && !gap && (lng !== c.samples[i - 1]![0] || lat !== c.samples[i - 1]![1]),
    )
  )
    pages.push('route')
  if (c.metrics.length) pages.push('data')
  if (c.series.length) pages.push('charts')
  return pages
}

/** Draw a single preview and its footer in the same order as the exported set. */
export function drawShareSetPage(
  ctx: CanvasRenderingContext2D,
  c: ShareSetContent,
  pages: Page[],
  index: number,
): void {
  ctx.save()
  drawPage[pages[index]!](ctx, c)
  ctx.restore()
  footer(ctx, c, index + 1, pages.length)
}
