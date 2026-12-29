import { fitText } from './posterText'
import { seriesRuns } from './posterSeries'
import { coverCrop, type Rect } from './posterLayout'
import type { PosterLayout } from './posterFields'
import { projectRoute, type RouteSample, type RouteView } from './route3d'

export interface PosterMetric {
  label: string
  value: string
  unit: string
}

/** The route drawn over a photo or plain background. */
export interface PosterRouteOverlay {
  samples: RouteSample[]
  view: RouteView
  /** 0–1. */
  opacity: number
  /** Size relative to the free area above the text (1 = fill it). */
  scale: number
  /** Offset of the route's centre, as a share of the poster width / height. */
  offsetX: number
  offsetY: number
  markers?: number[]
}

/** What the overlay draws on top of the background. */
export interface PosterContent {
  edition?: 'standard' | 'magazine' | 'route' | 'sticker'
  title: string
  subtitle: string
  metrics: PosterMetric[]
  layout: PosterLayout
  /** Elevation samples for the mini profile, or `null` to omit it. */
  elevations: (number | null)[] | null
  fractions?: number[]
  /** Route to draw (photo and plain backgrounds); `null` when the map already shows it. */
  route: PosterRouteOverlay | null
  routeColor: string
  /** Watermark text, or `null` for none. */
  brand: string | null
  /** Map tile attribution printed in the corner, or `null` without map tiles. */
  attribution: string | null
}

export interface PosterTheme {
  /** Light text on a dark scrim, or dark text on a light one. */
  text: 'light' | 'dark'
  /** Strength of the gradient behind the text, 0 (none) to 1. */
  scrim: number
  fontFamily: string
}

/** Where each part of the overlay goes, in export pixels. */
export interface PosterBlocks {
  unit: number
  padding: number
  route: Rect
  title: Rect
  profile: Rect | null
  metrics: Rect
  metricColumns: number
}

const METRIC_ROW = 118
const HERO_ROW = 196
const STRIP_ROW = 96
const TITLE_BLOCK = 120
const PROFILE_BLOCK = 110

/** Height of the metrics block for a layout, in 1080-based units. */
function metricsLayout(
  layout: PosterLayout,
  count: number,
  landscape: boolean,
): { height: number; columns: number } {
  if (count === 0) return { height: 0, columns: 1 }
  if (layout === 'strip') return { height: STRIP_ROW, columns: Math.min(count, landscape ? 6 : 4) }
  if (layout === 'hero') {
    const rest = count - 1
    const columns = Math.max(1, Math.min(rest, landscape ? 5 : 4))
    return { height: HERO_ROW + (rest > 0 ? METRIC_ROW : 0), columns }
  }
  const columns = Math.min(count, landscape ? 4 : 3)
  return { height: Math.ceil(count / columns) * METRIC_ROW, columns }
}

/**
 * Lays out the overlay: the text block (title, mini profile, metrics) is
 * stacked from the bottom, and the route takes the space left above it.
 *
 * @param width - Poster width in pixels.
 * @param height - Poster height in pixels.
 * @param content - What will be drawn.
 * @returns Rectangles for each block.
 */
export function posterBlocks(width: number, height: number, content: PosterContent): PosterBlocks {
  const unit = Math.min(width, height) / 1080
  const padding = 64 * unit
  const innerWidth = width - padding * 2
  const m = metricsLayout(content.layout, content.metrics.length, width > height)
  const metricsHeight = m.height * unit
  const brandGap = content.brand || content.attribution ? 44 * unit : 0

  let y = height - padding - brandGap - metricsHeight
  const metrics = { x: padding, y, width: innerWidth, height: metricsHeight }
  let profile: Rect | null = null
  if (
    content.elevations &&
    content.elevations.some((e, i, series) => Number.isFinite(e) && Number.isFinite(series[i - 1]))
  ) {
    y -= PROFILE_BLOCK * unit
    profile = { x: padding, y, width: innerWidth, height: (PROFILE_BLOCK - 24) * unit }
  }
  const titleHeight = (content.title ? TITLE_BLOCK : content.subtitle ? 60 : 0) * unit
  y -= titleHeight
  const title = { x: padding, y, width: innerWidth, height: titleHeight }
  const routeGap = content.edition === 'route' ? 80 * unit : padding / 2
  const route = {
    x: padding,
    y: padding,
    width: innerWidth,
    height: Math.max(0, y - padding - routeGap),
  }
  return { unit, padding, route, title, profile, metrics, metricColumns: m.columns }
}

/**
 * Draws an image cropped to cover the whole canvas.
 *
 * @param ctx - Target context.
 * @param image - Loaded image or canvas.
 * @param width - Canvas width.
 * @param height - Canvas height.
 */
export function drawCover(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource & { width: number; height: number },
  width: number,
  height: number,
): void {
  const crop = coverCrop(image.width, image.height, width, height)
  ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height)
}

/**
 * The box the route overlay is fitted into: the free area above the text,
 * resized by `scale` and moved by the offsets.
 *
 * @param free - The free area from {@link posterBlocks}.
 * @param overlay - Scale and offsets.
 * @param width - Poster width.
 * @param height - Poster height.
 * @returns The route box in pixels.
 */
export function routeOverlayBox(
  free: Rect,
  overlay: Pick<PosterRouteOverlay, 'scale' | 'offsetX' | 'offsetY'>,
  width: number,
  height: number,
): Rect {
  const w = free.width * overlay.scale
  const h = free.height * overlay.scale
  return {
    x: free.x + (free.width - w) / 2 + overlay.offsetX * width,
    y: free.y + (free.height - h) / 2 + overlay.offsetY * height,
    width: w,
    height: h,
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/**
 * Draws a route into a box: a glowing line from a green start to a red finish, raised over an elevation curtain
 * in 3D.
 *
 * @param ctx - Target context.
 * @param overlay - The route samples, view and opacity.
 * @param box - Where to fit the route.
 * @param color - Route colour, `#rrggbb`.
 * @param u - Pixels per 1080-based unit.
 * @param glow - Draw a glow for contrast on dark or photographic backgrounds.
 */
export function drawRoute(
  ctx: CanvasRenderingContext2D,
  overlay: PosterRouteOverlay,
  box: Rect,
  color: string,
  u: number,
  glow = true,
): void {
  const projected = projectRoute(overlay.samples, overlay.view, box)
  if (!projected) return
  const { top, ground, segmentOrder } = projected
  const [r, g, b] = hexToRgb(color)
  const line = (pts: { x: number; y: number }[]): void => {
    ctx.beginPath()
    pts.forEach((p, i) =>
      i === 0 || overlay.samples[i]![3] ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y),
    )
  }

  ctx.save()
  ctx.globalAlpha = overlay.opacity
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  if (ground) {
    // Curtain from the footprint up to the raised line, painted far to near.
    const minY = top.reduce((min, p) => Math.min(min, p.y), Infinity)
    const curtain = ctx.createLinearGradient(0, minY, 0, box.y + box.height)
    curtain.addColorStop(0, `rgba(${r},${g},${b},0.55)`)
    curtain.addColorStop(1, `rgba(${r},${g},${b},0.04)`)
    ctx.fillStyle = curtain
    for (const i of segmentOrder) {
      ctx.beginPath()
      ctx.moveTo(ground[i]!.x, ground[i]!.y)
      ctx.lineTo(ground[i + 1]!.x, ground[i + 1]!.y)
      ctx.lineTo(top[i + 1]!.x, top[i + 1]!.y)
      ctx.lineTo(top[i]!.x, top[i]!.y)
      ctx.closePath()
      ctx.fill()
    }
    ctx.strokeStyle = `rgba(${r},${g},${b},0.35)`
    ctx.lineWidth = 3 * u
    line(ground)
    ctx.stroke()
  }

  ctx.shadowColor = `rgba(${r},${g},${b},0.6)`
  ctx.shadowBlur = glow ? 22 * u : 0
  ctx.strokeStyle = color
  ctx.lineWidth = 9 * u
  line(top)
  ctx.stroke()
  ctx.shadowBlur = 0

  for (const [p, fill] of [
    [top[0]!, '#22c55e'],
    [top[top.length - 1]!, '#ef4444'],
  ] as const) {
    ctx.beginPath()
    ctx.arc(p.x, p.y, 11 * u, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(p.x, p.y, 7 * u, 0, Math.PI * 2)
    ctx.fillStyle = fill
    ctx.fill()
  }
  overlay.markers?.forEach((index, i) => {
    const p = top[index]
    if (!p) return
    ctx.beginPath()
    ctx.arc(p.x, p.y, 24 * u, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.fillStyle = '#0b1220'
    ctx.font = '700 ' + Math.round(28 * u) + 'px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(i + 1), p.x, p.y)
  })
  ctx.restore()
}

/**
 * Draws the poster overlay (scrim, route, title, mini profile, metrics,
 * watermark) at export resolution.
 *
 * @param ctx - Target context, sized `width` × `height`.
 * @param width - Poster width in pixels.
 * @param height - Poster height in pixels.
 * @param content - What to draw.
 * @param theme - Colours and font.
 */
export function drawPosterOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: PosterContent,
  theme: PosterTheme,
): void {
  const b = posterBlocks(width, height, content)
  const u = b.unit
  const light = theme.text === 'light'
  const ink = light ? '#ffffff' : '#111827'
  const muted = light ? 'rgba(255,255,255,0.78)' : 'rgba(17,24,39,0.72)'
  const font = (size: number, weight = 500) =>
    `${weight} ${Math.round(size * u)}px ${theme.fontFamily}`

  const magazine = content.edition === 'magazine'
  if (theme.scrim > 0) {
    const top = b.title.y - 120 * u
    const gradient = ctx.createLinearGradient(0, top, 0, height)
    const shade = light ? '0,0,0' : '255,255,255'
    const s = Math.min(1, theme.scrim)
    gradient.addColorStop(0, `rgba(${shade},0)`)
    gradient.addColorStop(0.35, `rgba(${shade},${0.58 * s})`)
    gradient.addColorStop(1, `rgba(${shade},${0.95 * s})`)
    ctx.fillStyle = gradient
    ctx.fillRect(0, top, width, height - top)
  }

  if (content.route && b.route.height > 40 * u) {
    const box = routeOverlayBox(b.route, content.route, width, height)
    drawRoute(
      ctx,
      content.route,
      box,
      content.routeColor,
      u,
      content.edition !== 'sticker' && (light || content.edition !== 'route'),
    )
  }

  ctx.save()
  ctx.textBaseline = 'alphabetic'
  if (content.edition === 'sticker') {
    ctx.shadowColor = light ? 'rgba(0,0,0,0.72)' : 'rgba(255,255,255,0.5)'
    ctx.shadowBlur = 7 * u
    ctx.shadowOffsetY = 2 * u
  }
  if (magazine) {
    ctx.fillStyle = content.routeColor
    ctx.fillRect(b.padding, b.title.y - 24 * u, 148 * u, 9 * u)
  } else if (content.edition === 'route') {
    ctx.fillStyle = content.routeColor
    ctx.fillRect(b.padding, b.title.y - 24 * u, b.title.width, 3 * u)
  }
  ctx.fillStyle = ink
  ctx.font = font(magazine ? 76 : 60, magazine ? 800 : 600)
  ctx.fillText(
    fitText(ctx, content.title, b.title.width),
    b.title.x,
    b.title.y + (content.subtitle ? 64 : 90) * u,
  )
  ctx.fillStyle = muted
  ctx.font = font(28, 400)
  ctx.fillText(
    fitText(ctx, content.subtitle, b.title.width),
    b.title.x,
    b.title.y + (content.title ? 104 : 38) * u,
  )
  if (b.profile && content.elevations) {
    const bottom = b.profile.y + b.profile.height
    for (const run of seriesRuns(content.elevations, b.profile, content.fractions)) {
      if (run.length < 2) continue
      ctx.beginPath()
      run.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
      ctx.strokeStyle = content.routeColor
      ctx.lineWidth = 3 * u
      ctx.stroke()
      ctx.lineTo(run.at(-1)!.x, bottom)
      ctx.lineTo(run[0]!.x, bottom)
      ctx.closePath()
      ctx.fillStyle = light ? 'rgba(255,255,255,0.28)' : 'rgba(17,24,39,0.18)'
      ctx.fill()
    }
  }
  /** One label + value (+ unit) cell at the given sizes. */
  const cell = (
    m: PosterMetric,
    x: number,
    y: number,
    maxWidth: number,
    labelSize: number,
    valueSize: number,
  ): void => {
    ctx.fillStyle = muted
    ctx.font = font(labelSize, 500)
    ctx.fillText(fitText(ctx, m.label, maxWidth), x, y + labelSize * 1.15 * u)
    ctx.fillStyle = ink
    const unitSize = Math.max(22, valueSize * 0.42)
    ctx.font = font(unitSize, 500)
    const free = maxWidth - (m.unit ? ctx.measureText(m.unit).width + 8 * u : 0)
    const weight = magazine && valueSize > 90 ? 800 : 600
    ctx.font = font(valueSize, weight)
    const valueWidth = ctx.measureText(m.value).width
    if (valueWidth > free)
      ctx.font = font(Math.max(24, Math.floor((valueSize * free) / valueWidth)), weight)
    const baseline = y + (labelSize * 1.3 + valueSize) * u
    const value = fitText(ctx, m.value, free)
    ctx.fillText(value, x, baseline)
    if (m.unit) {
      const vw = ctx.measureText(value).width
      ctx.fillStyle = muted
      ctx.font = font(unitSize, 500)
      ctx.fillText(m.unit, x + vw + 8 * u, baseline)
    }
  }

  const metrics = content.metrics
  const colWidth = b.metrics.width / b.metricColumns
  if (content.layout === 'hero' && metrics.length > 0) {
    cell(metrics[0]!, b.metrics.x, b.metrics.y, b.metrics.width, 30, 132)
    metrics.slice(1, 1 + b.metricColumns).forEach((m, i) => {
      cell(m, b.metrics.x + i * colWidth, b.metrics.y + HERO_ROW * u, colWidth - 16 * u, 24, 52)
    })
  } else if (content.layout === 'strip') {
    metrics.slice(0, b.metricColumns).forEach((m, i) => {
      cell(m, b.metrics.x + i * colWidth, b.metrics.y, colWidth - 16 * u, 22, 44)
    })
  } else {
    metrics.forEach((m, i) => {
      const col = i % b.metricColumns
      const row = Math.floor(i / b.metricColumns)
      const y = b.metrics.y + row * METRIC_ROW * u
      cell(m, b.metrics.x + col * colWidth, y, colWidth - 16 * u, 26, 58)
    })
  }

  ctx.restore()
  const footerY = height - b.padding + 8 * u
  if (content.brand) {
    ctx.fillStyle = muted
    ctx.font = font(24, 500)
    ctx.textAlign = 'right'
    ctx.fillText(content.brand, width - b.padding, footerY)
    ctx.textAlign = 'left'
  }
  if (content.attribution) {
    ctx.fillStyle = muted
    ctx.font = font(16, 400)
    ctx.fillText(fitText(ctx, content.attribution, b.metrics.width * 0.6), b.padding, footerY)
  }
}
