import { coverCrop, fitRouteToBox, type Rect } from './posterLayout'

export interface PosterMetric {
  label: string
  value: string
  unit: string
}

/** What the overlay draws on top of the background. */
export interface PosterContent {
  title: string
  subtitle: string
  metrics: PosterMetric[]
  /** Elevation samples for the mini profile, or `null` to omit it. */
  elevations: (number | null)[] | null
  /** Route to draw as a shape (photo and plain backgrounds); `null` when the map already shows it. */
  route: (readonly [number, number])[] | null
  routeColor: string
  /** Watermark text, or `null` for none. */
  brand: string | null
  /** Map tile attribution printed in the corner, or `null` without map tiles. */
  attribution: string | null
}

export interface PosterTheme {
  /** Light text on a dark scrim, or dark text on a light one. */
  text: 'light' | 'dark'
  /** Whether to darken/lighten the lower part so the text stays legible. */
  scrim: boolean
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
const TITLE_BLOCK = 120
const PROFILE_BLOCK = 110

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
  const metricColumns = Math.min(Math.max(content.metrics.length, 1), width > height ? 4 : 3)
  const metricRows = Math.ceil(content.metrics.length / metricColumns)
  const metricsHeight = metricRows * METRIC_ROW * unit
  const brandGap = content.brand || content.attribution ? 44 * unit : 0

  let y = height - padding - brandGap - metricsHeight
  const metrics = { x: padding, y, width: innerWidth, height: metricsHeight }
  let profile: Rect | null = null
  if (content.elevations && content.elevations.some((e) => e !== null)) {
    y -= PROFILE_BLOCK * unit
    profile = { x: padding, y, width: innerWidth, height: (PROFILE_BLOCK - 24) * unit }
  }
  y -= TITLE_BLOCK * unit
  const title = { x: padding, y, width: innerWidth, height: TITLE_BLOCK * unit }
  const route = {
    x: padding,
    y: padding,
    width: innerWidth,
    height: Math.max(0, y - padding * 1.5),
  }
  return { unit, padding, route, title, profile, metrics, metricColumns }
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
 * Draws the poster overlay (scrim, route shape, title, mini profile, metrics,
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

  if (theme.scrim) {
    const top = b.title.y - 120 * u
    const gradient = ctx.createLinearGradient(0, top, 0, height)
    const shade = light ? '0,0,0' : '255,255,255'
    gradient.addColorStop(0, `rgba(${shade},0)`)
    gradient.addColorStop(0.35, `rgba(${shade},0.45)`)
    gradient.addColorStop(1, `rgba(${shade},0.78)`)
    ctx.fillStyle = gradient
    ctx.fillRect(0, top, width, height - top)
  }

  if (content.route && b.route.height > 40 * u) {
    const pts = fitRouteToBox(content.route, b.route)
    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.shadowColor = 'rgba(0,0,0,0.35)'
    ctx.shadowBlur = 18 * u
    ctx.strokeStyle = content.routeColor
    ctx.lineWidth = 10 * u
    ctx.beginPath()
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    ctx.stroke()
    ctx.restore()
  }

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = ink
  ctx.font = font(60, 600)
  ctx.fillText(fitText(ctx, content.title, b.title.width), b.title.x, b.title.y + 64 * u)
  ctx.fillStyle = muted
  ctx.font = font(28, 400)
  ctx.fillText(fitText(ctx, content.subtitle, b.title.width), b.title.x, b.title.y + 104 * u)

  if (b.profile && content.elevations) {
    const values = content.elevations
    const present = values.filter((v): v is number => v !== null)
    const min = Math.min(...present)
    const span = Math.max(...present) - min || 1
    const { x, y, width: w, height: h } = b.profile
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(x, y + h)
    values.forEach((v, i) => {
      const px = x + (i / Math.max(1, values.length - 1)) * w
      const py = v === null ? y + h : y + h - ((v - min) / span) * h
      ctx.lineTo(px, py)
    })
    ctx.lineTo(x + w, y + h)
    ctx.closePath()
    ctx.fillStyle = light ? 'rgba(255,255,255,0.28)' : 'rgba(17,24,39,0.18)'
    ctx.fill()
    ctx.strokeStyle = content.routeColor
    ctx.lineWidth = 3 * u
    ctx.stroke()
    ctx.restore()
  }

  const colWidth = b.metrics.width / b.metricColumns
  content.metrics.forEach((m, i) => {
    const col = i % b.metricColumns
    const row = Math.floor(i / b.metricColumns)
    const x = b.metrics.x + col * colWidth
    const y = b.metrics.y + row * METRIC_ROW * u
    ctx.fillStyle = muted
    ctx.font = font(26, 500)
    ctx.fillText(fitText(ctx, m.label, colWidth - 16 * u), x, y + 30 * u)
    ctx.fillStyle = ink
    ctx.font = font(58, 600)
    const value = fitText(ctx, m.value, colWidth - 16 * u)
    ctx.fillText(value, x, y + 92 * u)
    if (m.unit) {
      const vw = ctx.measureText(value).width
      ctx.fillStyle = muted
      ctx.font = font(26, 500)
      ctx.fillText(m.unit, x + vw + 8 * u, y + 92 * u)
    }
  })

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
