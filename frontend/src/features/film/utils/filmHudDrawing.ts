import type { FilmHudContent, FilmUnitKey } from './filmHud'

// Conservative estimates of the mobile feed controls. These margins also drive the preview guides.
export const PORTRAIT_INSETS = { top: 0.085, right: 0.16, bottom: 0.2 } as const

/** Crisp international sport-telemetry symbols kept compact on the live video HUD. */
export const TELEMETRY_SYMBOLS: Record<FilmUnitKey, string> = {
  km: 'km',
  mi: 'mi',
  m: 'm',
  ft: 'ft',
  kmh: 'km/h',
  mph: 'mph',
  bpm: 'bpm',
  w: 'W',
  rpm: 'rpm',
}

export function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x))
}

export function easeOutCubic(x: number): number {
  const t = clamp01(x)
  return 1 - (1 - t) ** 3
}

/** Semantic colour for road gradient percentage in the HUD and climb ridge. */
export function hudGradeColor(gradePct: number | null, fallback: string): string {
  if (gradePct === null) return fallback
  if (gradePct <= -4) return '#38bdf8'
  if (gradePct < 1.5) return '#2dd4a7'
  if (gradePct < 4) return '#7ee081'
  if (gradePct < 6.5) return '#fbbf24'
  if (gradePct < 9.5) return '#fb923c'
  if (gradePct < 13) return '#f43f5e'
  return '#c084fc'
}

export interface Formatted {
  value: string
  unit: string
}

export function formatFilmDistance(
  m: number,
  content: Pick<FilmHudContent, 'units' | 'unit'>,
  digits = 1,
): Formatted {
  const imperial = content.units === 'imperial'
  const distance = m / (imperial ? 1609.344 : 1000)
  const unit = content.unit(imperial ? 'mi' : 'km')
  if (distance > 0 && distance < 0.001) return { value: '<0.001', unit }
  const precision =
    distance > 0 && distance < 1
      ? Math.max(digits, distance < 0.01 ? 3 : distance < 0.1 ? 2 : 1)
      : digits
  return { value: distance.toFixed(precision), unit }
}

export function formatFilmElevation(
  m: number,
  content: Pick<FilmHudContent, 'units' | 'unit'>,
): Formatted {
  return content.units === 'imperial'
    ? { value: Math.round(m * 3.28084).toString(), unit: content.unit('ft') }
    : { value: Math.round(m).toString(), unit: content.unit('m') }
}

export function formatFilmSpeed(
  kmh: number,
  content: Pick<FilmHudContent, 'units' | 'unit'>,
): Formatted {
  return content.units === 'imperial'
    ? { value: (kmh / 1.609344).toFixed(1), unit: content.unit('mph') }
    : { value: kmh.toFixed(1), unit: content.unit('kmh') }
}

export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

export function font(content: FilmHudContent, size: number, weight = 600): string {
  return `${weight} ${Math.round(size)}px ${content.fontFamily}`
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

/** Measures `text` with fixed-width tabular digit slots so live values never jitter horizontally. */
export function measureTabular(ctx: CanvasRenderingContext2D, text: string, condense = 1): number {
  const slot = Math.max(ctx.measureText('0').width, ctx.measureText('8').width) * 1.01
  let total = 0
  for (const ch of text) {
    total += isDigit(ch) ? slot : ctx.measureText(ch).width
  }
  return total * condense
}

/** Draws `text` with fixed-width tabular digit slots and optional athletic condensation. */
export function drawTabularText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: 'left' | 'center' | 'right' = 'left',
  condense = 1,
): number {
  const slot = Math.max(ctx.measureText('0').width, ctx.measureText('8').width) * 1.01
  const widths = Array.from(text, (ch) => (isDigit(ch) ? slot : ctx.measureText(ch).width))
  const rawTotal = widths.reduce((a, b) => a + b, 0)
  const scaledTotal = rawTotal * condense
  const startX = align === 'center' ? x - scaledTotal / 2 : align === 'right' ? x - scaledTotal : x
  ctx.save()
  ctx.translate(startX, y)
  if (condense !== 1) ctx.scale(condense, 1)
  ctx.textAlign = 'left'
  let cursor = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    const w = widths[i]!
    if (isDigit(ch)) {
      const gw = ctx.measureText(ch).width
      ctx.fillText(ch, cursor + (w - gw) / 2, 0)
    } else {
      ctx.fillText(ch, cursor, 0)
    }
    cursor += w
  }
  ctx.restore()
  return scaledTotal
}

/** Draws a zero-jitter tabular `value` large and compact `unit` after it on one baseline. */
export function drawValue(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  x: number,
  y: number,
  v: Formatted,
  size: number,
  align: 'left' | 'center' = 'left',
  options: {
    condense?: number
    weight?: number
    unitAlpha?: number
    unitRatio?: number
    maxWidth?: number
  } = {},
): number {
  const condense = options.condense ?? 0.94
  const weight = options.weight ?? 700
  const unitAlpha = options.unitAlpha ?? 0.78
  const unitRatio = options.unitRatio ?? 0.41
  ctx.font = font(content, size, weight)
  const vw = measureTabular(ctx, v.value, condense)
  const gap = size * 0.15
  ctx.font = font(content, size * unitRatio, 600)
  const uw = v.unit ? ctx.measureText(v.unit).width + gap : 0
  if (options.maxWidth && vw + uw > options.maxWidth) {
    const ratio = options.maxWidth / (vw + uw)
    return drawValue(ctx, content, x, y, v, size * ratio, align, {
      ...options,
      maxWidth: undefined,
    })
  }
  const left = align === 'center' ? x - (vw + uw) / 2 : x
  ctx.font = font(content, size, weight)
  drawTabularText(ctx, v.value, left, y, 'left', condense)
  if (v.unit) {
    ctx.save()
    ctx.textAlign = 'left'
    ctx.font = font(content, size * unitRatio, 600)
    ctx.globalAlpha *= unitAlpha
    ctx.fillText(v.unit, left + vw + gap, y - size * 0.02)
    ctx.restore()
  }
  return vw + uw
}

/** Draw the same translucent surface in preview and export, with no per-frame canvas readback. */
export function drawPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  u: number,
): void {
  ctx.save()
  roundRect(ctx, x, y, w, h, r)
  const shade = ctx.createLinearGradient(x, y, x, y + h)
  shade.addColorStop(0, 'rgba(15,24,34,0.81)')
  shade.addColorStop(1, 'rgba(7,14,22,0.89)')
  ctx.fillStyle = shade
  ctx.fill()
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'
  ctx.lineWidth = 1.5 * u
  ctx.stroke()
  ctx.restore()
}
