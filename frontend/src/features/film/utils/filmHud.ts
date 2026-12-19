import type { FilmEvent } from './filmEvents'
import type { FilmCard } from './filmScript'
import type { FilmSample } from './filmTrack'

export type FilmUnits = 'metric' | 'imperial'

/** Unit symbols the HUD needs, resolved by the view in the active locale. */
export type FilmUnitKey = 'km' | 'mi' | 'm' | 'ft' | 'kmh' | 'mph' | 'bpm' | 'w' | 'rpm'

/** Telemetry channels the HUD can show. */
export type FilmChannel = 'distance' | 'elevation' | 'grade' | 'hr' | 'power' | 'cadence'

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
  /** Downsampled elevation profile, or `null` without elevation. */
  profile: { d: number[]; e: number[]; breaks: number[] } | null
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
}

/** What changes every frame. */
export interface FilmHudState {
  t: number
  sample: FilmSample
  totalM: number
  /** 0 during the intro, rising to 1 as the ride starts; fades the dashboard in and out. */
  dashboardAlpha: number
  cards: { card: FilmCard; alpha: number; localT: number }[]
  /** Rider position on the frame (export pixels), or `null` when off screen or hidden. */
  cursor: { x: number; y: number } | null
  /** Photo locations on the frame. */
  pins: { x: number; y: number }[]
  /** A video clip playing: its frame, the map to show as an inset, and how far it has faded in. */
  clip?: {
    frame: CanvasImageSource | null
    frameSize: { width: number; height: number } | null
    map: CanvasImageSource | null
    alpha: number
  } | null
}

/** Draws `img` (of the given size) to cover the whole frame, cropping the overflow. */
export function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  size: { width: number; height: number },
  W: number,
  H: number,
): void {
  const scale = Math.max(W / size.width, H / size.height)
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
  const w = (H > W ? 0.44 : 0.28) * W
  const h = (w * H) / W
  return { x: W - pad - w, y: pad + 110 * u, w, h }
}

function drawClipLayer(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  clip: NonNullable<FilmHudState['clip']>,
  W: number,
  H: number,
  u: number,
): void {
  if (clip.alpha <= 0) return
  ctx.save()
  ctx.globalAlpha = clip.alpha
  if (clip.frame && clip.frameSize) drawCoverImage(ctx, clip.frame, clip.frameSize, W, H)
  else {
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, W, H)
  }
  if (clip.map) {
    const r = clipInsetRect(W, H)
    ctx.shadowColor = 'rgba(0,0,0,0.5)'
    ctx.shadowBlur = 24 * u
    roundRect(ctx, r.x - 4 * u, r.y - 4 * u, r.w + 8 * u, r.h + 8 * u, 20 * u)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.save()
    roundRect(ctx, r.x, r.y, r.w, r.h, 16 * u)
    ctx.clip()
    ctx.drawImage(clip.map, r.x, r.y, r.w, r.h)
    ctx.restore()
    // The follow camera keeps the rider at the centre of the map.
    ctx.beginPath()
    ctx.arc(r.x + r.w / 2, r.y + r.h / 2, 8 * u, 0, Math.PI * 2)
    ctx.fillStyle = content.accent
    ctx.fill()
    ctx.lineWidth = 3 * u
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()
  }
  ctx.restore()
}

interface Formatted {
  value: string
  unit: string
}

export function formatFilmDistance(
  m: number,
  content: Pick<FilmHudContent, 'units' | 'unit'>,
  digits = 1,
): Formatted {
  return content.units === 'imperial'
    ? { value: (m / 1609.344).toFixed(digits), unit: content.unit('mi') }
    : { value: (m / 1000).toFixed(digits), unit: content.unit('km') }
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

function roundRect(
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

function font(content: FilmHudContent, size: number, weight = 600): string {
  return `${weight} ${Math.round(size)}px ${content.fontFamily}`
}

/** Draws `value` large and `unit` small after it on one baseline; returns the total width. */
function drawValue(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  x: number,
  y: number,
  v: Formatted,
  size: number,
  align: 'left' | 'center' = 'left',
): number {
  ctx.font = font(content, size, 700)
  const vw = ctx.measureText(v.value).width
  ctx.font = font(content, size * 0.42, 600)
  const uw = v.unit ? ctx.measureText(v.unit).width + size * 0.14 : 0
  const left = align === 'center' ? x - (vw + uw) / 2 : x
  ctx.textAlign = 'left'
  ctx.font = font(content, size, 700)
  ctx.fillText(v.value, left, y)
  if (v.unit) {
    ctx.font = font(content, size * 0.42, 600)
    ctx.globalAlpha *= 0.75
    ctx.fillText(v.unit, left + vw + size * 0.14, y)
    ctx.globalAlpha /= 0.75
  }
  return vw + uw
}

function channelValue(channel: FilmChannel, s: FilmSample, content: FilmHudContent): Formatted {
  const dash = { value: '–', unit: '' }
  switch (channel) {
    case 'distance':
      return formatFilmDistance(s.distanceM, content, 1)
    case 'elevation':
      return s.elevationM === null ? dash : formatFilmElevation(s.elevationM, content)
    case 'grade':
      return s.gradePct === null ? dash : { value: s.gradePct.toFixed(1), unit: '%' }
    case 'hr':
      return s.hr === null
        ? dash
        : { value: Math.round(s.hr).toString(), unit: content.unit('bpm') }
    case 'power':
      return s.power === null
        ? dash
        : { value: Math.round(s.power).toString(), unit: content.unit('w') }
    case 'cadence':
      return s.cadence === null
        ? dash
        : { value: Math.round(s.cadence).toString(), unit: content.unit('rpm') }
  }
}

function drawProfile(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  x: number,
  y: number,
  w: number,
  h: number,
  u: number,
): void {
  const profile = content.profile
  if (!profile || profile.d.length < 2) return
  const minE = Math.min(...profile.e)
  const maxE = Math.max(...profile.e)
  const spanE = Math.max(20, maxE - minE)
  const total = profile.d[profile.d.length - 1]! || 1
  const px = (d: number) => x + (d / total) * w
  const py = (e: number) => y + h - ((e - minE) / spanE) * h * 0.92
  const path = new Path2D()
  let start = 0
  for (const end of [...profile.breaks, profile.d.length]) {
    path.moveTo(px(profile.d[start]!), y + h)
    for (let i = start; i < end; i++) path.lineTo(px(profile.d[i]!), py(profile.e[i]!))
    path.lineTo(px(profile.d[end - 1]!), y + h)
    path.closePath()
    start = end
  }

  ctx.save()
  ctx.fillStyle = 'rgba(255,255,255,0.16)'
  ctx.fill(path)
  const cx = px(Math.min(total, state.sample.distanceM))
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y - 2 * u, cx - x, h + 4 * u)
  ctx.clip()
  const grad = ctx.createLinearGradient(0, y, 0, y + h)
  grad.addColorStop(0, content.accent)
  grad.addColorStop(1, 'rgba(255,255,255,0.05)')
  ctx.fillStyle = grad
  ctx.fill(path)
  ctx.restore()
  if (state.sample.elevationM !== null) {
    ctx.beginPath()
    ctx.arc(cx, py(state.sample.elevationM), 6 * u, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.lineWidth = 3 * u
    ctx.strokeStyle = content.accent
    ctx.stroke()
  }
  ctx.restore()
}

function drawTopBar(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  W: number,
  u: number,
  pad: number,
): void {
  ctx.save()
  ctx.globalAlpha = state.dashboardAlpha
  const shade = ctx.createLinearGradient(0, 0, 0, 200 * u)
  shade.addColorStop(0, 'rgba(0,0,0,0.55)')
  shade.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, W, 200 * u)
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.font = font(content, 38 * u, 700)
  ctx.fillText(content.title, pad, pad + 34 * u, W * 0.62)
  ctx.globalAlpha *= 0.78
  ctx.font = font(content, 23 * u, 500)
  const place = content.placeAt(state.sample.distanceM)
  ctx.fillText(
    place ? `${content.subtitle} · ${place}` : content.subtitle,
    pad,
    pad + 70 * u,
    W * 0.62,
  )
  ctx.globalAlpha /= 0.78
  const clock = content.clockAt(state.sample.timeS)
  ctx.textAlign = 'right'
  if (clock) {
    ctx.font = font(content, 38 * u, 700)
    ctx.fillText(clock, W - pad, pad + 34 * u)
  }
  const done = formatFilmDistance(state.sample.distanceM, content, 1)
  const total = formatFilmDistance(state.totalM, content, 1)
  ctx.globalAlpha *= 0.78
  ctx.font = font(content, 23 * u, 500)
  ctx.fillText(`${done.value} / ${total.value} ${total.unit}`, W - pad, pad + 70 * u)
  ctx.restore()
}

function drawDashboard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  W: number,
  H: number,
  u: number,
  pad: number,
): void {
  const portrait = H > W
  const panelW = W - pad * 2
  const columns = portrait ? 3 : Math.max(1, content.channels.length)
  const chipRows = content.channels.length === 0 ? 0 : Math.ceil(content.channels.length / columns)
  const profileH = content.profile ? 64 * u : 0
  const speedRowH = portrait && content.hasSpeed ? 112 * u : 0
  const chipH = 76 * u
  const innerPad = 26 * u
  const panelH = innerPad * 2 + speedRowH + chipRows * chipH + (profileH ? profileH + 14 * u : 0)
  const x = pad
  const y = H - pad - panelH - 18 * u

  ctx.save()
  ctx.globalAlpha = state.dashboardAlpha
  roundRect(ctx, x, y, panelW, panelH, 26 * u)
  ctx.fillStyle = 'rgba(9,13,22,0.62)'
  ctx.fill()
  ctx.lineWidth = 1.5 * u
  ctx.strokeStyle = 'rgba(255,255,255,0.14)'
  ctx.stroke()
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'alphabetic'

  let cy = y + innerPad
  let chipX = x + innerPad
  let chipW = (panelW - innerPad * 2) / columns
  if (content.hasSpeed) {
    const speed = formatFilmSpeed(state.sample.speedKmh ?? 0, content)
    if (portrait) {
      ctx.globalAlpha *= 0.7
      ctx.font = font(content, 20 * u, 600)
      ctx.fillText(content.label('speed'), chipX, cy + 22 * u)
      ctx.globalAlpha /= 0.7
      drawValue(ctx, content, chipX, cy + 98 * u, speed, 80 * u)
      cy += speedRowH
    } else {
      const speedW = 300 * u
      ctx.globalAlpha *= 0.7
      ctx.font = font(content, 20 * u, 600)
      ctx.fillText(content.label('speed'), chipX, cy + 20 * u)
      ctx.globalAlpha /= 0.7
      drawValue(ctx, content, chipX, cy + chipH - 2 * u, speed, 62 * u)
      chipX += speedW
      chipW = (panelW - innerPad * 2 - speedW) / columns
    }
  }
  content.channels.forEach((channel, i) => {
    const col = i % columns
    const row = Math.floor(i / columns)
    const cx = chipX + col * chipW
    const top = cy + row * chipH
    ctx.globalAlpha *= 0.7
    ctx.font = font(content, 20 * u, 600)
    ctx.fillText(content.label(channel), cx, top + 20 * u, chipW - 8 * u)
    ctx.globalAlpha /= 0.7
    drawValue(
      ctx,
      content,
      cx,
      top + chipH - 10 * u,
      channelValue(channel, state.sample, content),
      40 * u,
    )
  })
  cy += chipRows * chipH
  if (profileH) {
    drawProfile(ctx, content, state, x + innerPad, cy + 14 * u, panelW - innerPad * 2, profileH, u)
  }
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
  ctx.save()
  ctx.globalAlpha = alpha
  const shade = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.6)
  shade.addColorStop(0, 'rgba(0,0,0,0.5)')
  shade.addColorStop(1, 'rgba(0,0,0,0.15)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, W, H)
  const rise = (1 - Math.min(1, localT / 0.8)) * 24 * u
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  if (content.hook) {
    ctx.font = font(content, 30 * u, 700)
    ctx.fillStyle = content.accent
    ctx.fillText(content.hook, W / 2, H * 0.44 - 92 * u + rise, W * 0.86)
    ctx.fillStyle = '#ffffff'
  }
  ctx.font = font(content, 76 * u, 800)
  ctx.fillText(content.title, W / 2, H * 0.44 + rise, W * 0.86)
  ctx.globalAlpha = alpha * 0.82
  ctx.font = font(content, 30 * u, 500)
  ctx.fillText(content.subtitle, W / 2, H * 0.44 + 56 * u + rise, W * 0.86)
  ctx.globalAlpha = alpha
  ctx.font = font(content, 38 * u, 700)
  ctx.fillStyle = content.accent
  ctx.fillText(content.introLine, W / 2, H * 0.44 + 118 * u + rise, W * 0.86)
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
      return {
        label: content.label('climb'),
        value: {
          ...formatFilmElevation(c.gainM, content),
          value: `+${formatFilmElevation(c.gainM, content).value}`,
        },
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
  climb: '#f97316',
  summit: '#a855f7',
  maxSpeed: '#38bdf8',
  maxPower: '#facc15',
  maxHr: '#ef4444',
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
  const { label, value, detail } = highlightText(event, content)
  const scale = 0.92 + 0.08 * Math.min(1, localT / 0.35)
  const cardW = Math.min(W * 0.8, 560 * u)
  const cardH = detail ? 176 * u : 146 * u
  const cx = W / 2
  const top = H > W ? H * 0.16 : H * 0.17
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(cx, top + cardH / 2)
  ctx.scale(scale, scale)
  ctx.translate(-cx, -(top + cardH / 2))
  roundRect(ctx, cx - cardW / 2, top, cardW, cardH, 24 * u)
  ctx.fillStyle = 'rgba(9,13,22,0.72)'
  ctx.fill()
  ctx.fillStyle = KIND_COLORS[event.kind] ?? content.accent
  roundRect(ctx, cx - cardW / 2, top, 10 * u, cardH, 5 * u)
  ctx.fill()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(content, 24 * u, 700)
  ctx.fillText(label, cx, top + 42 * u)
  ctx.fillStyle = '#ffffff'
  drawValue(ctx, content, cx, top + 112 * u, value, 66 * u, 'center')
  if (detail) {
    ctx.globalAlpha = alpha * 0.8
    ctx.textAlign = 'center'
    ctx.font = font(content, 26 * u, 500)
    ctx.fillText(detail, cx, top + 152 * u)
  }
  ctx.restore()
}

function drawPhotoCard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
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
  const portrait = H > W
  const maxW = W * (portrait ? 0.86 : 0.6)
  const maxH = H * (portrait ? 0.46 : 0.62)
  const ratio = img.width / img.height
  const w = Math.min(maxW, maxH * ratio)
  const h = w / ratio
  const x = (W - w) / 2
  const y = (portrait ? H * 0.42 : H * 0.46) - h / 2
  const border = 10 * u
  const pop = 0.94 + 0.06 * Math.min(1, localT / 0.4)
  // Slow push-in across the hold (Ken Burns).
  const zoom = 1 + 0.08 * Math.min(1, localT / Math.max(0.1, holdS))
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(W / 2, y + h / 2)
  ctx.scale(pop, pop)
  ctx.translate(-W / 2, -(y + h / 2))
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 40 * u
  roundRect(ctx, x - border, y - border, w + border * 2, h + border * 2, 22 * u)
  ctx.fillStyle = '#ffffff'
  ctx.fill()
  ctx.shadowBlur = 0
  roundRect(ctx, x, y, w, h, 14 * u)
  ctx.clip()
  const zw = w * zoom
  const zh = h * zoom
  ctx.drawImage(img, x - (zw - w) / 2, y - (zh - h) / 2, zw, zh)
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
  const pad = 48 * u
  const slide = (1 - Math.min(1, localT / 0.4)) * 30 * u
  // Above the dashboard on the left; the dashboard is about a quarter of the frame tall.
  const y = H > W ? H * 0.68 : H * 0.6
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.font = font(content, 34 * u, 700)
  const w = Math.min(W - pad * 2, ctx.measureText(label).width + 56 * u)
  roundRect(ctx, pad - slide, y, w, 64 * u, 14 * u)
  ctx.fillStyle = 'rgba(9,13,22,0.66)'
  ctx.fill()
  ctx.fillStyle = content.accent
  roundRect(ctx, pad - slide, y, 8 * u, 64 * u, 4 * u)
  ctx.fill()
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(label, pad - slide + 28 * u, y + 44 * u, w - 40 * u)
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
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = 'rgba(5,8,14,0.58)'
  ctx.fillRect(0, 0, W, H)
  const portrait = H > W
  const cols = portrait ? 2 : 3
  const items = content.summary.slice(0, 6)
  const rows = Math.ceil(items.length / cols)
  const cellW = Math.min(W * 0.84, 1200 * u) / cols
  const cellH = 132 * u
  const gridW = cellW * cols
  const gridTop = H / 2 - (rows * cellH) / 2 + 40 * u
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(content, 58 * u, 800)
  ctx.fillText(content.title, W / 2, gridTop - 70 * u, W * 0.86)
  ctx.globalAlpha = alpha * 0.8
  ctx.font = font(content, 26 * u, 500)
  ctx.fillText(content.subtitle, W / 2, gridTop - 26 * u, W * 0.86)
  items.forEach((item, i) => {
    const appear = Math.min(1, Math.max(0, (localT - 0.15 * i) / 0.4))
    const cx = W / 2 - gridW / 2 + (i % cols) * cellW + cellW / 2
    const top = gridTop + Math.floor(i / cols) * cellH + (1 - appear) * 16 * u
    ctx.globalAlpha = alpha * appear * 0.7
    ctx.font = font(content, 22 * u, 600)
    ctx.fillText(item.label, cx, top + 34 * u, cellW - 12 * u)
    ctx.globalAlpha = alpha * appear
    drawValue(
      ctx,
      content,
      cx,
      top + 100 * u,
      { value: item.value, unit: item.unit },
      54 * u,
      'center',
    )
  })
  if (content.brand) {
    ctx.globalAlpha = alpha * 0.7
    ctx.textAlign = 'center'
    ctx.font = font(content, 24 * u, 700)
    ctx.fillText(content.brand, W / 2, H - 60 * u)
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
  for (const pin of state.pins) {
    ctx.beginPath()
    ctx.arc(pin.x, pin.y, 9 * u, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.lineWidth = 4 * u
    ctx.strokeStyle = content.accent
    ctx.stroke()
  }
  const c = state.cursor
  if (c) {
    const pulse = 0.5 + 0.5 * Math.sin(state.t * Math.PI * 2)
    ctx.beginPath()
    ctx.arc(c.x, c.y, (22 + 6 * pulse) * u, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255,255,255,0.22)'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(c.x, c.y, 11 * u, 0, Math.PI * 2)
    ctx.fillStyle = content.accent
    ctx.fill()
    ctx.lineWidth = 4 * u
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()
  }
  ctx.restore()
}

/**
 * Draws one frame of the film's overlay: the top bar and dashboard during the ride, and whichever
 * cards are up (intro title, photo, highlight, outro summary), on top of the map frame.
 *
 * @param ctx - Target context, sized `width` × `height` export pixels.
 * @param width - Frame width.
 * @param height - Frame height.
 * @param content - Static content.
 * @param state - This frame's state.
 */
export function drawFilmHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: FilmHudContent,
  state: FilmHudState,
): void {
  const u = Math.min(width, height) / 1080
  const pad = 48 * u
  if (state.clip) drawClipLayer(ctx, content, state.clip, width, height, u)
  if (!state.clip || state.clip.alpha < 0.5) drawMarkers(ctx, content, state, u)
  if (content.showDashboard && state.dashboardAlpha > 0) {
    drawTopBar(ctx, content, state, width, u, pad)
    drawDashboard(ctx, content, state, width, height, u, pad)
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
        drawPhotoCard(ctx, content, event, width, height, u, alpha, localT, card.t1 - card.t0)
      else drawHighlightCard(ctx, content, event, width, height, u, alpha, localT)
    }
  }
  ctx.save()
  ctx.globalAlpha = 0.65
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'alphabetic'
  ctx.font = font(content, 15 * u, 500)
  ctx.fillText(content.attribution, width - 18 * u, height - 14 * u)
  ctx.restore()
}
