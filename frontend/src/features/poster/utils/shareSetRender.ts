/**
 * The share set (cover, route, data, charts) at 3:4, drawn on a canvas with no map tiles, so it needs no
 * network and every page is exactly what is downloaded.
 */

import { wrapText, fitText } from './posterText'
export { wrapText } from './posterText'
import { distanceSeries, seriesRuns } from './posterSeries'
export { downsample, sampleSeries, distanceSeries, seriesRuns, smooth } from './posterSeries'
import { drawCover, drawRoute, type PosterMetric } from './posterRender'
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
  fractions?: number[]
  /** Average, already formatted with its unit. */
  average: string
}

/** Everything the selected pages show, already formatted. */
export interface ShareSetContent {
  title: string
  coverPhoto?: HTMLImageElement
  storyPhoto?: HTMLImageElement
  moments: { text: string; distance: string; sample: number }[]
  highlights: { metric: PosterMetric; distance: string }[]
  /** Date and place line under the title. */
  subtitle: string
  /** The three headline numbers on the cover. */
  hero: PosterMetric[]
  /** Every metric on the data page. */
  metrics: PosterMetric[]
  /** Route samples in track order. */
  samples: RouteSample[]
  distances: number[]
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
  headings: { route: string; data: string; charts: string; story: string; highlights: string }
  brand: string
  routeColor: string
  fontFamily: string
}

const BG_TOP = '#0b1220'
const BG_BOTTOM = '#162033'
const TEXT = '#f8fafc'
const MUTED = 'rgba(226,232,240,0.78)'
const PAD = 72

function font(c: ShareSetContent, size: number, weight = 400): string {
  return `${weight} ${size}px ${c.fontFamily}`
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
  ctx.font = font(c, 30, 500)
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
  ctx.font = font(c, 30, 400)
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
  const unitFont = (px: number) => font(c, Math.max(26, Math.round(px * 0.42)), 500)
  const widthAt = (px: number): number => {
    ctx.font = font(c, px, 700)
    const valueWidth = ctx.measureText(m.value).width
    if (!m.unit) return valueWidth
    ctx.font = unitFont(px)
    return valueWidth + 10 + ctx.measureText(m.unit).width
  }
  while (fitted > 24 && widthAt(fitted) > maxWidth) fitted -= 2
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(c, fitted, 700)
  ctx.fillStyle = TEXT
  ctx.fillText(m.value, x, y)
  if (m.unit) {
    const w = ctx.measureText(m.value).width
    ctx.font = unitFont(fitted)
    ctx.fillStyle = MUTED
    ctx.fillText(m.unit, x + w + 10, y)
  }
}

/** the route in 3D over the title and the three headline numbers. */
function drawShareSetCover(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  ctx.font = font(c, 74, 800)
  const lines = wrapText(
    c.title,
    SHARE_SET_WIDTH - PAD * 2,
    2,
    (text) => ctx.measureText(text).width,
  )
  if (c.coverPhoto) {
    drawCover(ctx, c.coverPhoto, SHARE_SET_WIDTH, SHARE_SET_HEIGHT)
    const shade = ctx.createLinearGradient(0, 500, 0, SHARE_SET_HEIGHT)
    shade.addColorStop(0, 'rgba(0,0,0,0)')
    shade.addColorStop(0.65, 'rgba(0,0,0,0.78)')
    shade.addColorStop(1, 'rgba(0,0,0,0.9)')
    ctx.fillStyle = shade
    ctx.fillRect(0, 500, SHARE_SET_WIDTH, SHARE_SET_HEIGHT - 500)
  } else {
    const glow = ctx.createRadialGradient(
      SHARE_SET_WIDTH / 2,
      520,
      40,
      SHARE_SET_WIDTH / 2,
      520,
      700,
    )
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
      {
        x: PAD,
        y: PAD + 40,
        width: SHARE_SET_WIDTH - PAD * 2,
        height: lines.length > 1 ? 670 : 760,
      },
      c.routeColor,
      1,
    )
  }
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(c, 74, 800)
  ctx.fillStyle = TEXT
  if (!c.coverPhoto && c.samples.length === 0) ctx.translate(0, -300)
  const titleTop = 1000 - (lines.length - 1) * 86
  lines.forEach((line, i) => ctx.fillText(line, PAD, titleTop + i * 86))
  ctx.font = font(c, 32, 400)
  ctx.fillStyle = MUTED
  ctx.fillText(fitText(ctx, c.subtitle, SHARE_SET_WIDTH - PAD * 2), PAD, 1056)
  const columnWidth = (SHARE_SET_WIDTH - PAD * 2) / Math.max(1, c.hero.length)
  c.hero.forEach((m, i) => {
    const x = PAD + i * columnWidth
    ctx.font = font(c, 30, 500)
    ctx.fillStyle = MUTED
    ctx.fillText(fitText(ctx, m.label, columnWidth - 16), x, 1150)
    metricValue(ctx, c, m, x, 1232, 72, columnWidth - 24)
  })
}

/** the route from above with an elevation profile and the route's facts. */
function drawShareSetRoute(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const top = heading(ctx, c, c.headings.route)
  const profile = distanceSeries(c.distances, c.elevations, 400, c.breaks)
  const hasProfile = profile.values.some(
    (v, i, values) => Number.isFinite(v) && Number.isFinite(values[i - 1]),
  )
  const mapBox = {
    x: PAD,
    y: top + 10,
    width: SHARE_SET_WIDTH - PAD * 2,
    height: hasProfile ? 640 : c.routeFacts.length ? 930 : 1060,
  }
  ctx.fillStyle = 'rgba(255,255,255,0.04)'
  ctx.beginPath()
  ctx.roundRect(mapBox.x - 16, mapBox.y - 16, mapBox.width + 32, mapBox.height + 32, 28)
  ctx.fill()
  drawRoute(
    ctx,
    {
      samples: c.samples,
      markers: c.moments.map((m) => m.sample),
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
  const runs = seriesRuns(profile.values, profileBox, profile.fractions).filter(
    (run) => run.length > 1,
  )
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
    ctx.font = font(c, 28, 500)
    ctx.fillStyle = MUTED
    ctx.textBaseline = 'top'
    ctx.fillText('0', PAD, profileBox.y + profileBox.height + 8)
    ctx.textAlign = 'right'
    ctx.fillText(c.distanceLabel, SHARE_SET_WIDTH - PAD, profileBox.y + profileBox.height + 8)
    ctx.textAlign = 'left'
  }
  const factsY = hasProfile ? profileBox.y + profileBox.height + 88 : mapBox.y + mapBox.height + 70
  const columnWidth = (SHARE_SET_WIDTH - PAD * 2) / Math.max(1, c.routeFacts.length)
  c.routeFacts.forEach((m, i) => {
    const x = PAD + i * columnWidth
    ctx.textBaseline = 'alphabetic'
    ctx.font = font(c, 28, 500)
    ctx.fillStyle = MUTED
    ctx.fillText(fitText(ctx, m.label, columnWidth - 16), x, factsY)
    metricValue(ctx, c, m, x, factsY + 54, 44, columnWidth - 16)
  })
}

/** every metric in a two-column grid. */
function drawShareSetData(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const top = heading(ctx, c, c.headings.data)
  const metrics = c.metrics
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
    ctx.font = font(c, 30, 500)
    ctx.fillStyle = MUTED
    ctx.fillText(fitText(ctx, m.label, columnWidth - 56), x + 28, y + 42)
    metricValue(
      ctx,
      c,
      m,
      x + 28,
      y + rowHeight - 40,
      Math.min(58, rowHeight - 104),
      columnWidth - 56,
    )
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
    ctx.font = font(c, 30, 500)
    ctx.fillStyle = TEXT
    ctx.fillText(s.average || s.unit, SHARE_SET_WIDTH - PAD, y + 30)
    ctx.textAlign = 'left'
    const box = { x: PAD, y: y + 56, width: SHARE_SET_WIDTH - PAD * 2, height: blockHeight - 70 }
    ctx.fillStyle = 'rgba(255,255,255,0.04)'
    ctx.fillRect(box.x, box.y, box.width, box.height)
    ctx.fillStyle = 'rgba(255,255,255,0.11)'
    for (const fraction of [0.25, 0.5, 0.75]) {
      ctx.fillRect(box.x + fraction * box.width, box.y, 2, box.height)
    }
    ctx.strokeStyle = s.color
    ctx.lineWidth = 3
    ctx.lineJoin = 'round'
    for (const run of seriesRuns(s.values, box, s.fractions)) {
      ctx.beginPath()
      run.forEach((p, j) => (j === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
      ctx.stroke()
    }
  })
  ctx.font = font(c, 28, 500)
  ctx.fillStyle = MUTED
  ctx.textBaseline = 'alphabetic'
  ctx.fillText('0', PAD, SHARE_SET_HEIGHT - PAD - 52)
  ctx.textAlign = 'right'
  ctx.fillText(c.distanceLabel, SHARE_SET_WIDTH - PAD, SHARE_SET_HEIGHT - PAD - 52)
  ctx.textAlign = 'left'
}

function drawStory(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const top = heading(ctx, c, c.headings.story)
  const w = SHARE_SET_WIDTH - PAD * 2
  const extra = (3 - Math.max(1, c.moments.length)) * 194
  if (c.storyPhoto) {
    ctx.save()
    ctx.translate(PAD, top + 10)
    drawCover(ctx, c.storyPhoto, w, c.moments.length ? 440 + extra : 1060)
    ctx.restore()
  } else if (c.samples.length) {
    drawRoute(
      ctx,
      {
        samples: c.samples,
        view: { mode: '2d', bearing: 0, pitch: 0, exaggeration: 1 },
        opacity: 1,
        scale: 1,
        offsetX: 0,
        offsetY: 0,
        markers: c.moments.map((m) => m.sample),
      },
      { x: PAD + 48, y: top + 40, width: w - 96, height: 360 + extra },
      c.routeColor,
      1,
    )
  }
  const start = top + (c.storyPhoto || c.samples.length ? 500 + extra : 100)
  c.moments.forEach((moment, i) => {
    const y = start + i * 194
    ctx.fillStyle = c.routeColor
    ctx.font = font(c, 32, 600)
    ctx.textBaseline = 'top'
    ctx.fillText(
      [String(i + 1).padStart(2, '0'), moment.distance].filter(Boolean).join('  /  '),
      PAD,
      y,
    )
    ctx.font = font(c, 42, 500)
    ctx.fillStyle = TEXT
    wrapText(moment.text, w, 2, (text) => ctx.measureText(text).width).forEach((line, j) =>
      ctx.fillText(line, PAD, y + 54 + j * 52),
    )
  })
}

function drawHighlights(ctx: CanvasRenderingContext2D, c: ShareSetContent): void {
  background(ctx)
  const top = heading(ctx, c, c.headings.highlights)
  const w = SHARE_SET_WIDTH - PAD * 2
  const rowHeight = 1080 / c.highlights.length
  c.highlights.forEach(({ metric, distance }, index) => {
    const y = top + rowHeight * (index + 0.5)
    ctx.fillStyle = 'rgba(255,255,255,0.14)'
    ctx.fillRect(PAD, y - rowHeight / 2, w, 2)
    ctx.fillStyle = c.routeColor
    ctx.font = font(c, 36, 600)
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(metric.label, PAD, y - 65)
    ctx.textAlign = 'right'
    ctx.font = font(c, 34, 500)
    ctx.fillStyle = MUTED
    ctx.fillText(distance, SHARE_SET_WIDTH - PAD, y - 65)
    ctx.textAlign = 'left'
    metricValue(ctx, c, metric, PAD, y + 90, 126, w)
  })
}

const drawPage = {
  story: drawStory,
  highlights: drawHighlights,
  cover: drawShareSetCover,
  route: drawShareSetRoute,
  data: drawShareSetData,
  charts: drawShareSetCharts,
}
export type Page = keyof typeof drawPage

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
