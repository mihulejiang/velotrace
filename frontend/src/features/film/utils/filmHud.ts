import { easeInOutCubic } from './filmCamera'
import {
  drawTopBar,
  drawFloatingClipData,
  drawMinimalDashboard,
  drawTelemetryDock,
  hudFootprintHeight,
  resolveHudStyle,
} from './filmDashboard'
import {
  clamp01,
  PORTRAIT_INSETS,
  drawPanel,
  drawValue,
  easeOutCubic,
  font,
  formatFilmDistance,
  formatFilmElevation,
  formatFilmSpeed,
  measureTabular,
  roundRect,
  type Formatted,
} from './filmHudDrawing'
import type { FilmEvent, FilmEventKind } from './filmEvents'
import type { FilmCard } from './filmScript'
import type { FilmClipInset, FilmHudStyle } from './filmStyle'
import type { FilmSample } from './filmTrack'

export { formatFilmDistance, formatFilmElevation, formatFilmSpeed }

export type FilmUnits = 'metric' | 'imperial'

/** Units used by both the compact HUD and the localised editor. */
export type FilmUnitKey = 'km' | 'mi' | 'm' | 'ft' | 'kmh' | 'mph' | 'bpm' | 'w' | 'rpm'

/** Telemetry channels the HUD can show. */
export type FilmChannel = 'ascent' | 'distance' | 'elevation' | 'grade' | 'hr' | 'power' | 'cadence'

export interface FilmSummaryItem {
  label: string
  value: string
  unit: string
}

/** Everything the HUD draws that does not change from frame to frame. */
export interface FilmHudContent {
  title: string
  subtitle: string
  /** One-line stats under the intro title, e.g. `45.6 km · ↑ 820 m · 2:31`. */
  introLine: string
  /** Short line above the intro title (may be empty). */
  hook: string
  /** The place the route is in at a distance, for the top bar, or `null`. */
  placeAt: (distanceM: number) => string | null
  units: FilmUnits
  unit: (key: FilmUnitKey) => string
  label: (key: string) => string
  /** Channels with data on this ride, in display order (speed is always shown when present). */
  channels: FilmChannel[]
  hasSpeed: boolean
  ascentAt?: (distanceM: number) => number
  /** Downsampled elevation profile (with optional gradient), or `null` without elevation. */
  profile: { d: number[]; e: number[]; g?: (number | null)[]; breaks: number[] } | null
  /** Normalized 2D silhouette of the whole route for the vector clip inset. */
  miniRoute?: { x: number[]; y: number[]; d: number[]; breaks: number[] } | null
  summary: FilmSummaryItem[]
  events: ReadonlyMap<string, FilmEvent>
  images: ReadonlyMap<string, CanvasImageSource & { width: number; height: number }>
  /** Formats a ride clock time (seconds since the first sample) as local wall-clock time. */
  clockAt: (timeS: number | null) => string | null
  attribution: string
  brand: string | null
  fontFamily: string
  accent: string
  showDashboard: boolean
  /** Active HUD visual style (defaults to `'minimal'` when `showDashboard` is true). */
  hudStyle?: FilmHudStyle
  /** Corner overlay drawn during action-camera clips (defaults to `'route'`). */
  clipInset?: FilmClipInset
  clipFloating?: boolean
  segment?: boolean
  highlight?: boolean
  /** Highlight the elevation ridge with grade colours (e.g. climb template). */
  emphasizeProfile?: boolean
  /** Activity max speed in km/h, used to scale the speed dial ceiling dynamically. */
  maxSpeedKmh?: number | null
  /** True on light basemaps (e.g. Topo) so borderless HUD scrims keep strong contrast. */
  isLightBasemap?: boolean
}

export interface FilmPin {
  id?: string
  x: number
  y: number
  active?: boolean
}

/** What changes every frame. */
export interface FilmHudState {
  t: number
  sample: FilmSample
  totalM: number
  /** 0 during the intro, rising to 1 as the ride starts; fades the dashboard in and out. */
  dashboardAlpha: number
  /** Dip only the map and rider when the recording jumps to another location. */
  mapFade?: number
  cards: { card: FilmCard; alpha: number; localT: number }[]
  /** Rider position on the frame (export pixels), or `null` when off screen or hidden. */
  cursor: { x: number; y: number } | null
  /** Rider travel angle in export screen space (radians, 0 = right, -π/2 = up), when known. */
  cursorHeadingRad?: number | null
  /** Subtle 0–1 pulse triggered right after detected music beats (beat template). */
  beatEnergy?: number
  /** Photo locations on the frame. */
  pins: FilmPin[]
  /** Start/finish route anchors shown during panoramic intro & outro overview frames. */
  endpoints?: {
    start: { x: number; y: number } | null
    finish: { x: number; y: number } | null
    alpha: number
  } | null
  /** Full-resolution map behind the dock and in the 3D inset. */
  map: HTMLCanvasElement | null
  /** A video clip playing, with its frame and how far it has faded in. */
  clip?: {
    frame: CanvasImageSource | null
    frameSize: { width: number; height: number } | null
    /** Projected rider point on the map canvas (normalized 0–1), if available. */
    mapCursor?: { x: number; y: number } | null
    alpha: number
  } | null
}

function easeOutQuint(x: number): number {
  const t = clamp01(x)
  return 1 - (1 - t) ** 5
}

/** Draws `img` (of the given size) to cover the whole frame, cropping the overflow. */
export function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  size: { width: number; height: number },
  W: number,
  H: number,
  extraScale = 1,
): void {
  const scale = Math.max(W / size.width, H / size.height) * extraScale
  const w = size.width * scale
  const h = size.height * scale
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h)
}

/** The map inset's rectangle while a clip plays. */
export function clipInsetRect(
  W: number,
  H: number,
): { x: number; y: number; w: number; h: number } {
  const u = Math.min(W, H) / 1080
  const pad = 48 * u
  const w = (H > W ? 0.28 : 0.25) * W
  const h = (w * H) / W
  return {
    x: W * (H > W ? 1 - PORTRAIT_INSETS.right : 1) - pad - w,
    y: (H > W ? H * PORTRAIT_INSETS.top : 0) + pad + 96 * u,
    w,
    h,
  }
}

function drawMiniRouteInset(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  W: number,
  H: number,
  u: number,
): void {
  const mini = content.miniRoute
  if (!mini || mini.x.length < 2) return
  const pad = 48 * u
  const portrait = H > W
  const boxW = (portrait ? 228 : 232) * u
  const boxH = (portrait ? 186 : 168) * u
  const bx = W * (portrait ? 1 - PORTRAIT_INSETS.right : 1) - pad - boxW
  const by = (portrait ? H * PORTRAIT_INSETS.top : 0) + pad + 96 * u
  const inset = 22 * u
  // The route already fits a square in geographic proportions. Letterbox that square inside the inset.
  const side = Math.min(boxW, boxH) - 2 * inset
  drawPanel(ctx, bx, by, boxW, boxH, 20 * u, u)
  const sx = (nx: number) => bx + boxW / 2 + (nx - 0.5) * side
  const sy = (ny: number) => by + boxH / 2 + (ny - 0.5) * side

  const segments: [number, number][] = []
  let start = 0
  for (const b of [...mini.breaks, mini.x.length]) {
    if (b - start >= 2) segments.push([start, b])
    start = b
  }

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  // Full route ghost silhouette
  ctx.strokeStyle = 'rgba(255,255,255,0.26)'
  ctx.lineWidth = 2.6 * u
  for (const [s, e] of segments) {
    ctx.beginPath()
    ctx.moveTo(sx(mini.x[s]!), sy(mini.y[s]!))
    for (let i = s + 1; i < e; i += 1) ctx.lineTo(sx(mini.x[i]!), sy(mini.y[i]!))
    ctx.stroke()
  }

  // Ridden portion glowing path + live rider dot
  const dist = state.sample.distanceM
  let headX = sx(mini.x[0]!)
  let headY = sy(mini.y[0]!)
  ctx.shadowColor = content.accent
  ctx.shadowBlur = 10 * u
  ctx.strokeStyle = content.accent
  ctx.lineWidth = 3.6 * u
  for (const [s, e] of segments) {
    if (mini.d[s]! > dist) break
    ctx.beginPath()
    ctx.moveTo(sx(mini.x[s]!), sy(mini.y[s]!))
    headX = sx(mini.x[s]!)
    headY = sy(mini.y[s]!)
    for (let i = s + 1; i < e; i += 1) {
      const dPrev = mini.d[i - 1]!
      const dCurr = mini.d[i]!
      if (dCurr <= dist) {
        headX = sx(mini.x[i]!)
        headY = sy(mini.y[i]!)
        ctx.lineTo(headX, headY)
      } else {
        const span = dCurr - dPrev
        const f = span > 0 ? clamp01((dist - dPrev) / span) : 0
        headX = sx(mini.x[i - 1]! + (mini.x[i]! - mini.x[i - 1]!) * f)
        headY = sy(mini.y[i - 1]! + (mini.y[i]! - mini.y[i - 1]!) * f)
        ctx.lineTo(headX, headY)
        break
      }
    }
    ctx.stroke()
  }
  ctx.shadowBlur = 0

  // Pulsing live dot on mini-route
  const pulse = 0.5 + 0.5 * Math.sin(state.t * Math.PI * 2.2)
  ctx.beginPath()
  ctx.arc(headX, headY, (11 + 3 * pulse) * u, 0, Math.PI * 2)
  ctx.fillStyle = `${content.accent}38`
  ctx.fill()
  ctx.beginPath()
  ctx.arc(headX, headY, 5.5 * u, 0, Math.PI * 2)
  ctx.fillStyle = '#ffffff'
  ctx.fill()
  ctx.lineWidth = 2.4 * u
  ctx.strokeStyle = content.accent
  ctx.stroke()
  ctx.restore()
}

function drawClipLayer(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  clip: NonNullable<FilmHudState['clip']>,
  W: number,
  H: number,
  u: number,
): void {
  if (clip.alpha <= 0) return
  const eased = easeInOutCubic(clip.alpha)
  // Subtle settling momentum as the action-camera cut enters full screen.
  const entryScale = 1 + (1 - eased) * 0.045
  ctx.save()
  ctx.globalAlpha = eased
  if (clip.frame && clip.frameSize) {
    drawCoverImage(ctx, clip.frame, clip.frameSize, W, H, entryScale)
  } else {
    ctx.fillStyle = '#050811'
    ctx.fillRect(0, 0, W, H)
  }

  const insetMode = content.clipInset ?? 'route'
  if (insetMode === 'route' && content.miniRoute) {
    drawMiniRouteInset(ctx, content, state, W, H, u)
  } else if (insetMode === 'map' && state.map) {
    const r = clipInsetRect(W, H)
    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,0.52)'
    ctx.shadowBlur = 28 * u
    ctx.shadowOffsetY = 8 * u
    roundRect(ctx, r.x - 3 * u, r.y - 3 * u, r.w + 6 * u, r.h + 6 * u, 20 * u)
    ctx.fillStyle = 'rgba(10,14,24,0.82)'
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.shadowOffsetY = 0
    ctx.save()
    roundRect(ctx, r.x, r.y, r.w, r.h, 17 * u)
    ctx.clip()
    ctx.drawImage(state.map, r.x, r.y, r.w, r.h)
    ctx.restore()
    roundRect(ctx, r.x, r.y, r.w, r.h, 17 * u)
    ctx.lineWidth = 1.5 * u
    ctx.strokeStyle = 'rgba(255,255,255,0.28)'
    ctx.stroke()

    const cx = r.x + (clip.mapCursor ? clip.mapCursor.x : 0.5) * r.w
    const cy = r.y + (clip.mapCursor ? clip.mapCursor.y : 0.5) * r.h
    ctx.beginPath()
    ctx.arc(cx, cy, 12 * u, 0, Math.PI * 2)
    ctx.fillStyle = `${content.accent}44`
    ctx.fill()
    ctx.beginPath()
    ctx.arc(cx, cy, 6.5 * u, 0, Math.PI * 2)
    ctx.fillStyle = content.accent
    ctx.fill()
    ctx.lineWidth = 2.5 * u
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()
    ctx.restore()
  }
  ctx.restore()
}

function drawCinemaVignette(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  strength: number,
): void {
  if (strength <= 0.01) return
  ctx.save()
  const grad = ctx.createRadialGradient(
    W * 0.5,
    H * 0.46,
    Math.min(W, H) * 0.34,
    W * 0.5,
    H * 0.5,
    Math.hypot(W, H) * 0.58,
  )
  grad.addColorStop(0, 'rgba(0,0,0,0)')
  grad.addColorStop(0.7, `rgba(4,8,16,${(0.1 * strength).toFixed(3)})`)
  grad.addColorStop(1, `rgba(4,8,16,${(0.32 * strength).toFixed(3)})`)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, W, H)
  ctx.restore()
}

function drawIntroCard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  W: number,
  H: number,
  u: number,
  alpha: number,
  localT: number,
): void {
  const fade = easeInOutCubic(alpha)
  if (fade <= 0) return
  ctx.save()
  ctx.globalAlpha = fade
  const shade = ctx.createRadialGradient(W / 2, H * 0.46, 0, W / 2, H * 0.46, Math.max(W, H) * 0.62)
  shade.addColorStop(0, 'rgba(6,10,18,0.56)')
  shade.addColorStop(0.65, 'rgba(6,10,18,0.28)')
  shade.addColorStop(1, 'rgba(6,10,18,0.12)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, W, H)

  const titleEase = easeOutQuint(localT / 0.85)
  const metaEase = easeOutQuint((localT - 0.14) / 0.85)
  const rise = (1 - titleEase) * 28 * u
  const centerY = H * 0.45
  const cx = W * (H > W ? 0.45 : 0.5)
  const lineWidth = W * (H > W ? 0.76 : 0.86)
  const hookFirst = (content.highlight || !content.title) && !!content.hook
  const lead = hookFirst ? content.hook : content.title
  const eyebrow = hookFirst ? content.title : content.hook

  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.shadowColor = 'rgba(0,0,0,0.55)'
  ctx.shadowBlur = 22 * u
  ctx.shadowOffsetY = 4 * u

  if (eyebrow) {
    ctx.save()
    ctx.globalAlpha = fade * easeOutQuint(localT / 0.65)
    ctx.font = font(content, 28 * u, 700)
    const hookW = Math.min(lineWidth, ctx.measureText(eyebrow).width + 44 * u)
    const pillH = 52 * u
    const pillY = centerY - 126 * u + rise * 0.7
    ctx.shadowBlur = 0
    roundRect(ctx, cx - hookW / 2, pillY, hookW, pillH, pillH / 2)
    ctx.fillStyle = `${content.accent}24`
    ctx.fill()
    ctx.lineWidth = 1.5 * u
    ctx.strokeStyle = `${content.accent}88`
    ctx.stroke()
    ctx.fillStyle = content.accent
    ctx.fillText(eyebrow, cx, pillY + 36 * u, hookW - 28 * u)
    ctx.restore()
  }

  ctx.fillStyle = '#ffffff'
  ctx.font = font(content, (H > W ? 64 : 76) * u, 800)
  ctx.fillText(lead, cx, centerY + rise, lineWidth)

  // Refined accent hairline rule expanding smoothly under the title
  const ruleW = 96 * u * titleEase
  if (lead && ruleW > 2) {
    ctx.save()
    ctx.shadowBlur = 12 * u
    ctx.shadowColor = content.accent
    const ruleGrad = ctx.createLinearGradient(cx - ruleW / 2, 0, cx + ruleW / 2, 0)
    ruleGrad.addColorStop(0, `${content.accent}00`)
    ruleGrad.addColorStop(0.5, content.accent)
    ruleGrad.addColorStop(1, `${content.accent}00`)
    ctx.fillStyle = ruleGrad
    ctx.fillRect(cx - ruleW / 2, centerY + 22 * u + rise * 0.7, ruleW, 3.5 * u)
    ctx.restore()
  }

  const metaRise = (1 - metaEase) * 16 * u
  ctx.globalAlpha = fade * metaEase * 0.82
  ctx.font = font(content, 26 * u, 500)
  ctx.fillText(content.subtitle, cx, centerY + 66 * u + metaRise, lineWidth)

  ctx.globalAlpha = fade * metaEase
  ctx.font = font(content, 34 * u, 700)
  ctx.fillStyle = content.accent
  ctx.fillText(content.introLine, cx, centerY + 118 * u + metaRise, lineWidth)
  ctx.restore()
}

function highlightText(
  event: FilmEvent,
  content: FilmHudContent,
): { label: string; value: Formatted; detail: string } {
  switch (event.kind) {
    case 'climb': {
      const c = event.climb!
      const len = formatFilmDistance(c.lengthM, content, 1)
      const gain = formatFilmElevation(c.gainM, content)
      return {
        label: content.label('climb'),
        value: { value: `+${gain.value}`, unit: gain.unit },
        detail: `${len.value} ${len.unit} · ${c.avgGradePct.toFixed(1)}%`,
      }
    }
    case 'summit':
      return {
        label: content.label('summit'),
        value: formatFilmElevation(event.value ?? 0, content),
        detail: '',
      }
    case 'maxSpeed':
      return {
        label: content.label('maxSpeed'),
        value: formatFilmSpeed(event.value ?? 0, content),
        detail: '',
      }
    case 'maxPower':
      return {
        label: content.label('maxPower'),
        value: { value: Math.round(event.value ?? 0).toString(), unit: content.unit('w') },
        detail: '',
      }
    case 'maxHr':
      return {
        label: content.label('maxHr'),
        value: { value: Math.round(event.value ?? 0).toString(), unit: content.unit('bpm') },
        detail: '',
      }
    default:
      return { label: '', value: { value: '', unit: '' }, detail: '' }
  }
}

const KIND_COLORS: Record<string, string> = {
  climb: '#fb923c',
  summit: '#c084fc',
  maxSpeed: '#38bdf8',
  maxPower: '#fbbf24',
  maxHr: '#f43f5e',
}

/** Draws a crisp minimalist vector badge icon for highlight callouts. */
function drawKindIcon(
  ctx: CanvasRenderingContext2D,
  kind: FilmEventKind,
  cx: number,
  cy: number,
  s: number,
  color: string,
): void {
  ctx.save()
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = 2.2 * (s / 14)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (kind === 'climb' || kind === 'summit') {
    ctx.beginPath()
    ctx.moveTo(cx - s * 0.72, cy + s * 0.45)
    ctx.lineTo(cx - s * 0.1, cy - s * 0.55)
    ctx.lineTo(cx + s * 0.22, cy + s * 0.02)
    ctx.lineTo(cx + s * 0.42, cy - s * 0.26)
    ctx.lineTo(cx + s * 0.75, cy + s * 0.45)
    ctx.stroke()
  } else if (kind === 'maxSpeed') {
    ctx.beginPath()
    ctx.arc(cx, cy + s * 0.15, s * 0.62, Math.PI * 0.9, Math.PI * 2.1)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(cx, cy + s * 0.15)
    ctx.lineTo(cx + s * 0.42, cy - s * 0.32)
    ctx.stroke()
  } else if (kind === 'maxPower') {
    ctx.beginPath()
    ctx.moveTo(cx + s * 0.12, cy - s * 0.65)
    ctx.lineTo(cx - s * 0.42, cy + s * 0.08)
    ctx.lineTo(cx + s * 0.02, cy + s * 0.08)
    ctx.lineTo(cx - s * 0.14, cy + s * 0.65)
    ctx.lineTo(cx + s * 0.44, cy - s * 0.08)
    ctx.lineTo(cx - s * 0.02, cy - s * 0.08)
    ctx.closePath()
    ctx.fill()
  } else if (kind === 'maxHr') {
    ctx.beginPath()
    ctx.moveTo(cx - s * 0.7, cy + s * 0.05)
    ctx.lineTo(cx - s * 0.3, cy + s * 0.05)
    ctx.lineTo(cx - s * 0.1, cy - s * 0.5)
    ctx.lineTo(cx + s * 0.15, cy + s * 0.45)
    ctx.lineTo(cx + s * 0.36, cy + s * 0.05)
    ctx.lineTo(cx + s * 0.7, cy + s * 0.05)
    ctx.stroke()
  }
  ctx.restore()
}

function drawHighlightCard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  event: FilmEvent,
  W: number,
  H: number,
  u: number,
  alpha: number,
  localT: number,
): void {
  const fade = easeInOutCubic(alpha)
  if (fade <= 0) return
  const { label: kind, value, detail } = highlightText(event, content)
  const label =
    event.kind === 'climb'
      ? kind
      : `${content.label(content.segment ? 'segment' : 'ride')} · ${kind}`
  const color = KIND_COLORS[event.kind] ?? content.accent
  const enter = easeOutQuint(localT / 0.48)
  const rise = (1 - enter) * 18 * u
  const scale = 0.94 + 0.06 * enter

  // Fit card tightly to content rather than spanning an oversized modal box.
  ctx.font = font(content, 58 * u, 800)
  const valW = measureTabular(ctx, value.value, 0.92)
  ctx.font = font(content, 21 * u, 600)
  const unitW = value.unit ? ctx.measureText(value.unit).width + 10 * u : 0
  ctx.font = font(content, 22 * u, 500)
  const detailW = detail ? ctx.measureText(detail).width : 0
  ctx.font = font(content, 26 * u, 700)
  const labelW = Math.min(W * 0.66, ctx.measureText(label).width)
  const cardW = Math.min(
    W * 0.78,
    Math.max(300 * u, Math.max(valW + unitW, detailW, labelW) + 96 * u),
  )
  const cardH = detail ? 148 * u : 118 * u
  const cx = W * (H > W ? 0.45 : 0.5)
  const top = (H > W ? H * 0.17 : H * 0.14) + rise

  ctx.save()
  ctx.globalAlpha = fade
  ctx.translate(cx, top + cardH / 2)
  ctx.scale(scale, scale)
  ctx.translate(-cx, -(top + cardH / 2))

  drawPanel(ctx, cx - cardW / 2, top, cardW, cardH, 22 * u, u)

  // Icon + category micro-label
  ctx.font = font(content, 26 * u, 700)
  const iconGap = 24 * u
  const headLeft = cx - (labelW + iconGap) / 2
  drawKindIcon(ctx, event.kind, headLeft + 8 * u, top + 30 * u, 11 * u, color)
  ctx.fillStyle = color
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(label, headLeft + iconGap, top + 38 * u, labelW)

  // Hero condensed peak value
  ctx.fillStyle = '#ffffff'
  drawValue(ctx, content, cx, top + 96 * u, value, 58 * u, 'center', {
    condense: 0.9,
    weight: 800,
  })
  if (detail) {
    ctx.globalAlpha = fade * 0.78
    ctx.textAlign = 'center'
    ctx.font = font(content, 21 * u, 500)
    ctx.fillText(detail, cx, top + 130 * u)
  }
  ctx.restore()
}

function drawPhotoCard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  event: FilmEvent,
  W: number,
  H: number,
  u: number,
  alpha: number,
  localT: number,
  holdS: number,
): void {
  const img = event.photo ? content.images.get(event.photo.id) : undefined
  if (!img || !img.width || !img.height) return
  const fade = easeInOutCubic(alpha)
  if (fade <= 0) return
  const portrait = H > W
  const maxW = W * (portrait ? 0.73 : 0.56)
  const centerY = H * (portrait ? 0.41 : 0.45)
  const bottom = H - hudFootprintHeight(content, W, H, u, 48 * u) - 64 * u
  const maxH = Math.min(H * (portrait ? 0.44 : 0.56), 2 * (bottom - centerY))
  const ratio = img.width / img.height
  const w = Math.min(maxW, maxH * ratio)
  const h = w / ratio
  const targetX = (W - w) / 2
  const targetY = centerY - h / 2
  const padSide = 12 * u
  const footerH = 44 * u

  // Fly smoothly out from the photo's pin on the 3D route when visible.
  const pin = state.pins.find((p) => p.id === event.id)
  const fly = easeOutCubic(localT / 0.48)
  const originX = pin ? pin.x : W / 2
  const originY = pin ? pin.y : targetY + h / 2 + 28 * u
  const curCenterX = originX + (W * (portrait ? 0.45 : 0.5) - originX) * fly
  const curCenterY = originY + (targetY + h / 2 - originY) * fly
  const scale = (pin ? 0.32 : 0.92) + (pin ? 0.68 : 0.08) * fly

  // Slow push-in across the hold (Ken Burns).
  const zoom = 1 + 0.07 * easeInOutCubic(localT / Math.max(0.1, holdS))

  const frameW = w + padSide * 2
  const frameH = h + padSide + footerH
  const frameX = targetX - padSide
  const frameY = targetY - padSide

  ctx.save()
  ctx.globalAlpha = fade
  ctx.translate(curCenterX, curCenterY)
  ctx.scale(scale, scale)
  ctx.translate(-W / 2, -(targetY + h / 2))

  // Elevated dark gallery frame
  ctx.shadowColor = 'rgba(0,0,0,0.58)'
  ctx.shadowBlur = 52 * u
  ctx.shadowOffsetY = 18 * u
  roundRect(ctx, frameX, frameY, frameW, frameH, 22 * u)
  ctx.fillStyle = 'rgba(10,14,22,0.9)'
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0
  ctx.lineWidth = 1.5 * u
  ctx.strokeStyle = 'rgba(255,255,255,0.22)'
  ctx.stroke()

  // Clipped photo with subtle Ken Burns motion
  ctx.save()
  roundRect(ctx, targetX, targetY, w, h, 14 * u)
  ctx.clip()
  const zw = w * zoom
  const zh = h * zoom
  ctx.drawImage(img, targetX - (zw - w) / 2, targetY - (zh - h) / 2, zw, zh)
  ctx.restore()

  // Refined metadata caption inside bottom gallery bezel
  const parts: string[] = []
  const clock = content.clockAt(state.sample.timeS)
  if (clock) parts.push(clock)
  const dist = formatFilmDistance(event.distanceM, content, 1)
  parts.push(`${dist.value} ${dist.unit}`)
  if (state.sample.elevationM !== null) {
    const ele = formatFilmElevation(state.sample.elevationM, content)
    parts.push(`${ele.value} ${ele.unit}`)
  }
  const place = content.placeAt(event.distanceM)
  if (place) parts.push(place)

  const footY = targetY + h + footerH * 0.65
  ctx.beginPath()
  ctx.arc(targetX + 6 * u, footY - 5 * u, 3.5 * u, 0, Math.PI * 2)
  ctx.fillStyle = content.accent
  ctx.fill()

  ctx.fillStyle = 'rgba(255,255,255,0.82)'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(content, 19 * u, 500)
  ctx.fillText(parts.join('  ·  '), targetX + 18 * u, footY, w - 22 * u)
  ctx.restore()
}

function drawPlaceCard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  label: string,
  W: number,
  H: number,
  u: number,
  alpha: number,
  localT: number,
): void {
  const fade = easeInOutCubic(alpha)
  if (fade <= 0) return
  const pad = 48 * u
  const slide = (1 - easeOutCubic(localT / 0.45)) * 28 * u
  const hudH = hudFootprintHeight(content, W, H, u, pad)
  const pillH = 54 * u
  const y = H - hudH - pillH - 22 * u

  ctx.save()
  ctx.globalAlpha = fade
  ctx.font = font(content, 26 * u, 700)
  const w = Math.min(
    W * (H > W ? 1 - PORTRAIT_INSETS.right : 1) - pad * 2,
    ctx.measureText(label).width + 64 * u,
  )
  const x = pad - slide
  drawPanel(ctx, x, y, w, pillH, 16 * u, u)

  // Minimalist glowing geo-dot + place name
  ctx.beginPath()
  ctx.arc(x + 24 * u, y + pillH / 2, 5 * u, 0, Math.PI * 2)
  ctx.fillStyle = content.accent
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x + 24 * u, y + pillH / 2, 9 * u, 0, Math.PI * 2)
  ctx.fillStyle = `${content.accent}35`
  ctx.fill()

  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(content, 26 * u, 700)
  ctx.fillText(label, x + 42 * u, y + 36 * u, w - 56 * u)
  ctx.restore()
}

function drawOutroCard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  W: number,
  H: number,
  u: number,
  alpha: number,
  localT: number,
): void {
  const fade = easeInOutCubic(alpha)
  if (fade <= 0) return
  const portrait = H > W
  const pad = 56 * u
  const items = content.summary.slice(0, 6)
  const curtainTop = H * (portrait ? 0.32 : 0.42)
  const usableW = W * (portrait ? 1 - PORTRAIT_INSETS.right : 1)
  const bottom = H * (portrait ? 1 - PORTRAIT_INSETS.bottom : 1)

  ctx.save()
  ctx.globalAlpha = fade
  // Split-composition curtain: upper ~56% stays clean so the entire glowing 3D route shines freely.
  const curtain = ctx.createLinearGradient(0, curtainTop, 0, H)
  curtain.addColorStop(0, 'rgba(5,9,16,0)')
  curtain.addColorStop(0.26, 'rgba(5,9,16,0.72)')
  curtain.addColorStop(0.55, 'rgba(5,9,16,0.92)')
  curtain.addColorStop(1, 'rgba(5,9,16,0.97)')
  ctx.fillStyle = curtain
  ctx.fillRect(0, curtainTop, W, H - curtainTop)

  const headEase = easeOutQuint(localT / 0.65)
  const headRise = (1 - headEase) * 20 * u
  const headerY = H * (portrait ? 0.492 : 0.66) + headRise

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = portrait ? 'center' : 'left'
  ctx.font = font(content, (portrait ? 46 : 48) * u, 800)
  ctx.fillText(content.title, portrait ? usableW / 2 : pad, headerY, usableW - pad * 2)

  ctx.globalAlpha = fade * headEase * 0.72
  ctx.font = font(content, 22 * u, 500)
  ctx.fillText(content.subtitle, portrait ? usableW / 2 : pad, headerY + 34 * u, usableW - pad * 2)

  // Hairline architectural divider across the summary band
  const ruleY = headerY + 54 * u
  ctx.globalAlpha = fade * headEase
  const rule = ctx.createLinearGradient(pad, 0, W - pad, 0)
  rule.addColorStop(0, content.accent)
  rule.addColorStop(0.3, 'rgba(255,255,255,0.22)')
  rule.addColorStop(1, 'rgba(255,255,255,0.04)')
  ctx.fillStyle = rule
  ctx.fillRect(pad, ruleY, (usableW - pad * 2) * headEase, 2 * u)

  // Keep long durations and imperial units clear of the action rail.
  const cols = portrait ? Math.min(2, Math.max(1, items.length)) : Math.max(1, items.length)
  const gridW = usableW - pad * 2
  const cellW = gridW / cols
  const cellH = portrait ? 128 * u : 112 * u
  const gridTop = ruleY + (portrait ? 26 : 22) * u

  items.forEach((item, i) => {
    const appear = easeOutQuint((localT - 0.08 * i) / 0.5)
    const col = i % cols
    const row = Math.floor(i / cols)
    const left = pad + col * cellW
    const cx = portrait ? left + cellW / 2 : left
    const top = gridTop + row * cellH + (1 - appear) * 16 * u

    if (!portrait && col > 0) {
      ctx.save()
      ctx.globalAlpha = fade * appear * 0.24
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(left - 14 * u, top + 14 * u, 1.2 * u, 72 * u)
      ctx.restore()
    }

    ctx.globalAlpha = fade * appear * 0.78
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = portrait ? 'center' : 'left'
    ctx.font = font(content, (portrait ? 27 : 23) * u, 600)
    ctx.fillText(item.label, cx, top + 28 * u, cellW - 18 * u)

    ctx.globalAlpha = fade * appear
    ctx.fillStyle = i === 0 ? content.accent : '#ffffff'
    drawValue(
      ctx,
      content,
      cx,
      top + 86 * u,
      item,
      portrait ? 54 * u : 48 * u,
      portrait ? 'center' : 'left',
      { condense: 0.9, weight: 800, unitAlpha: 0.82, unitRatio: 0.42, maxWidth: cellW - 24 * u },
    )
  })

  if (content.brand) {
    ctx.globalAlpha = fade * 0.58
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'left'
    ctx.font = font(content, 20 * u, 700)
    ctx.fillText(content.brand, pad, bottom - 36 * u, usableW * 0.32)
  }
  ctx.restore()
}

function drawMarkers(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  u: number,
): void {
  ctx.save()
  // Photo pins: miniature circular thumbnail bubbles anchored to the 3D route.
  for (const pin of state.pins) {
    const r = (pin.active ? 18 : 14) * u
    const py = pin.y - r - 6 * u
    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,0.52)'
    ctx.shadowBlur = 12 * u
    ctx.shadowOffsetY = 4 * u
    // Pointer tail
    ctx.beginPath()
    ctx.moveTo(pin.x - 5 * u, py + r * 0.72)
    ctx.lineTo(pin.x, pin.y)
    ctx.lineTo(pin.x + 5 * u, py + r * 0.72)
    ctx.closePath()
    ctx.fillStyle = pin.active ? content.accent : '#ffffff'
    ctx.fill()

    // Outer bubble
    ctx.beginPath()
    ctx.arc(pin.x, py, r + 2.5 * u, 0, Math.PI * 2)
    ctx.fillStyle = pin.active ? content.accent : '#ffffff'
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.shadowOffsetY = 0

    const img = pin.id ? content.images.get(pin.id.replace(/^photo-/, '')) : undefined
    if (img && img.width && img.height) {
      ctx.save()
      ctx.beginPath()
      ctx.arc(pin.x, py, r, 0, Math.PI * 2)
      ctx.clip()
      const s = Math.max((r * 2) / img.width, (r * 2) / img.height)
      const dw = img.width * s
      const dh = img.height * s
      ctx.drawImage(img, pin.x - dw / 2, py - dh / 2, dw, dh)
      ctx.restore()
    } else {
      ctx.beginPath()
      ctx.arc(pin.x, py, r, 0, Math.PI * 2)
      ctx.fillStyle = '#0f172a'
      ctx.fill()
      // Minimal camera lens dot
      ctx.beginPath()
      ctx.arc(pin.x, py, r * 0.36, 0, Math.PI * 2)
      ctx.fillStyle = content.accent
      ctx.fill()
    }
    ctx.restore()
  }

  // Directional rider puck with ground contact shadow & beat-modulated aura.
  const c = state.cursor
  if (c) {
    const beatBoost = clamp01(state.beatEnergy ?? 0)
    const haloR = (20 + 9 * beatBoost) * u

    // Ground shadow ellipse (anchors the puck to the 3D terrain)
    ctx.save()
    ctx.beginPath()
    ctx.ellipse(c.x, c.y + 6 * u, 15 * u, 7 * u, 0, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(0,0,0,0.42)'
    ctx.fill()

    // Soft radial aura
    const aura = ctx.createRadialGradient(c.x, c.y, 6 * u, c.x, c.y, haloR)
    aura.addColorStop(0, `${content.accent}44`)
    aura.addColorStop(1, `${content.accent}00`)
    ctx.beginPath()
    ctx.arc(c.x, c.y, haloR, 0, Math.PI * 2)
    ctx.fillStyle = aura
    ctx.fill()

    // Directional nose cone pointing along the projected road heading
    if (state.cursorHeadingRad !== null && state.cursorHeadingRad !== undefined) {
      ctx.save()
      ctx.translate(c.x, c.y)
      ctx.rotate(state.cursorHeadingRad)
      ctx.beginPath()
      ctx.moveTo(26 * u, 0)
      ctx.lineTo(10.5 * u, -8 * u)
      ctx.lineTo(13.5 * u, 0)
      ctx.lineTo(10.5 * u, 8 * u)
      ctx.closePath()
      ctx.fillStyle = '#ffffff'
      ctx.shadowColor = content.accent
      ctx.shadowBlur = 10 * u
      ctx.fill()
      ctx.shadowBlur = 0
      ctx.lineWidth = 1.4 * u
      ctx.strokeStyle = 'rgba(6,10,18,0.48)'
      ctx.stroke()
      ctx.restore()
    }

    // Core rider badge
    ctx.beginPath()
    ctx.arc(c.x, c.y, 11.5 * u, 0, Math.PI * 2)
    ctx.fillStyle = content.accent
    ctx.fill()
    ctx.lineWidth = 3.5 * u
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()

    // Bright specular center dot
    ctx.beginPath()
    ctx.arc(c.x, c.y, 3.6 * u, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}

function drawEndpoints(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  endpoints: NonNullable<FilmHudState['endpoints']>,
  u: number,
): void {
  const alpha = easeInOutCubic(endpoints.alpha)
  if (alpha <= 0.01) return
  const { start, finish } = endpoints
  ctx.save()
  ctx.globalAlpha = alpha
  const isLoop = start && finish && Math.hypot(start.x - finish.x, start.y - finish.y) < 16 * u
  const drawAnchor = (
    pt: { x: number; y: number },
    fill: string,
    ring: string,
    doubleRing: boolean,
  ) => {
    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,0.5)'
    ctx.shadowBlur = 10 * u
    if (doubleRing) {
      ctx.beginPath()
      ctx.arc(pt.x, pt.y, 14 * u, 0, Math.PI * 2)
      ctx.strokeStyle = `${ring}88`
      ctx.lineWidth = 2.2 * u
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(pt.x, pt.y, 7.5 * u, 0, Math.PI * 2)
    ctx.fillStyle = fill
    ctx.fill()
    ctx.lineWidth = 3 * u
    ctx.strokeStyle = ring
    ctx.stroke()
    ctx.restore()
  }
  if (isLoop && start) {
    drawAnchor(start, content.accent, '#ffffff', true)
  } else {
    if (start) drawAnchor(start, '#ffffff', content.accent, false)
    if (finish) drawAnchor(finish, content.accent, '#ffffff', true)
  }
  ctx.restore()
}

/** Composite the same map markers, dashboard and active cards for preview and export. */
export function drawFilmHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: FilmHudContent,
  state: FilmHudState,
): void {
  const u = Math.min(width, height) / 1080
  const pad = 48 * u
  const clipAlpha = state.clip ? easeInOutCubic(state.clip.alpha) : 0

  // Subtle cinema vignette over the 3D terrain (eases off over full-screen action-camera footage).
  drawCinemaVignette(ctx, width, height, 1 - clipAlpha)
  // Keep the moving markers on the map layer so they fade with it throughout a video cut.
  if (state.endpoints) drawEndpoints(ctx, content, state.endpoints, u)
  if (clipAlpha < 1) drawMarkers(ctx, content, state, u)
  if (state.mapFade) {
    ctx.save()
    ctx.globalAlpha = state.mapFade
    ctx.fillStyle = '#0b121c'
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
  }
  if (state.clip) drawClipLayer(ctx, content, state, state.clip, width, height, u)

  const hudMode = resolveHudStyle(content)
  if (hudMode !== 'off' && state.dashboardAlpha > 0) {
    const portrait = height > width
    const usableW = width * (portrait ? 1 - PORTRAIT_INSETS.right : 1)
    drawTopBar(
      ctx,
      content,
      state,
      usableW,
      u,
      pad,
      pad + (portrait ? height * PORTRAIT_INSETS.top : 0),
      width,
    )
    const floating = content.clipFloating ? clipAlpha : 0
    if (floating < 1) {
      const dockState = floating
        ? { ...state, dashboardAlpha: state.dashboardAlpha * (1 - floating) }
        : state
      if (hudMode === 'telemetry') {
        drawTelemetryDock(ctx, content, dockState, width, height, u, pad)
      } else {
        drawMinimalDashboard(ctx, content, dockState, width, height, u, pad)
      }
    }
    if (floating > 0)
      drawFloatingClipData(
        ctx,
        content,
        { ...state, dashboardAlpha: state.dashboardAlpha * floating },
        width,
        height,
        u,
        pad,
      )
  }

  for (const { card, alpha, localT } of state.cards) {
    if (alpha <= 0) continue
    if (card.kind === 'intro') drawIntroCard(ctx, content, width, height, u, alpha, localT)
    else if (card.kind === 'outro') drawOutroCard(ctx, content, width, height, u, alpha, localT)
    else if (card.kind === 'place')
      drawPlaceCard(ctx, content, card.label ?? '', width, height, u, alpha, localT)
    else {
      const event = content.events.get(card.id)
      if (!event) continue
      if (event.kind === 'clip') continue
      if (event.kind === 'photo')
        drawPhotoCard(
          ctx,
          content,
          state,
          event,
          width,
          height,
          u,
          alpha,
          localT,
          card.t1 - card.t0,
        )
      else drawHighlightCard(ctx, content, event, width, height, u, alpha, localT)
    }
  }

  const hasDarkBottom =
    (hudMode === 'minimal' && state.dashboardAlpha > 0.2) ||
    state.cards.some((c) => c.card.kind === 'outro' && c.alpha > 0.2)
  const lightCorner = Boolean(content.isLightBasemap && !hasDarkBottom && clipAlpha < 0.3)

  ctx.save()
  ctx.globalAlpha = lightCorner ? 0.82 : 0.56
  ctx.fillStyle = lightCorner ? 'rgba(15,23,42,0.88)' : '#ffffff'
  ctx.shadowColor = lightCorner ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 3.5 * u
  ctx.textAlign = 'right'
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(content, 14 * u, 500)
  ctx.fillText(
    content.attribution,
    width * (height > width ? 1 - PORTRAIT_INSETS.right : 1) - 18 * u,
    height * (height > width ? 1 - PORTRAIT_INSETS.bottom : 1) - 14 * u,
    width * 0.55,
  )
  ctx.restore()
}
