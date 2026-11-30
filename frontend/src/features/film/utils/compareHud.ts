import type { FilmSample } from './filmTrack'

export interface CompareRiderInfo {
  /** Short label, e.g. `本次 · 11月23日`. */
  label: string
  color: string
}

export interface CompareHudContent {
  title: string
  introLine: string
  riders: readonly [CompareRiderInfo, CompareRiderInfo]
  /** Formats one rider's dashboard values. */
  metrics: (s: FilmSample) => { label: string; value: string; unit: string }[]
  /** Formats the speed big number. */
  speed: (s: FilmSample) => { value: string; unit: string }
  labels: { gapAhead: string; level: string; overtake: string; vs: string; raceClock: string }
  /** Outro table: metric, value of each rider, and which is better (or `null`). */
  results: { label: string; values: [string, string]; better: 0 | 1 | null }[]
  winnerLine: string
  fontFamily: string
  attribution: string
  brand: string | null
}

export interface CompareHudState {
  t: number
  dashboardAlpha: number
  raceClock: string
  riders: [
    { sample: FilmSample; marker: { x: number; y: number } | null },
    { sample: FilmSample; marker: { x: number; y: number } | null },
  ]
  /** Leader and gap text, e.g. `0:23 · 120 m`; leader `null` when level. */
  gap: { leader: 0 | 1 | null; text: string }
  /** Time gap so far (seconds, positive when rider 0 leads), for the sparkline. */
  gapHistory: number[]
  leadCard: { leader: 0 | 1; alpha: number } | null
  introAlpha: number
  outro: { alpha: number; localT: number } | null
}

function font(c: CompareHudContent, size: number, weight = 600): string {
  return `${weight} ${Math.round(size)}px ${c.fontFamily}`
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

function drawMarkers(
  ctx: CanvasRenderingContext2D,
  c: CompareHudContent,
  s: CompareHudState,
  u: number,
): void {
  s.riders.forEach((r, k) => {
    if (!r.marker) return
    const { x, y } = r.marker
    const color = c.riders[k]!.color
    ctx.save()
    ctx.globalAlpha = Math.max(0.4, s.dashboardAlpha)
    ctx.beginPath()
    ctx.arc(x, y, 20 * u, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255,255,255,0.25)'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(x, y, 10 * u, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
    ctx.lineWidth = 3.5 * u
    ctx.strokeStyle = '#fff'
    ctx.stroke()
    // Label pill above the dot; the second rider's sits a little higher so they do not overlap.
    ctx.font = font(c, 20 * u, 700)
    const text = c.riders[k]!.label
    const w = ctx.measureText(text).width + 22 * u
    const py = y - (k === 0 ? 56 : 92) * u
    roundRect(ctx, x - w / 2, py, w, 32 * u, 16 * u)
    ctx.fillStyle = color
    ctx.fill()
    ctx.fillStyle = '#0b0f17'
    ctx.textAlign = 'center'
    ctx.fillText(text, x, py + 23 * u)
    ctx.restore()
  })
}

function drawTop(
  ctx: CanvasRenderingContext2D,
  c: CompareHudContent,
  s: CompareHudState,
  W: number,
  u: number,
): void {
  const pad = 48 * u
  ctx.save()
  ctx.globalAlpha = s.dashboardAlpha
  const shade = ctx.createLinearGradient(0, 0, 0, 200 * u)
  shade.addColorStop(0, 'rgba(0,0,0,0.55)')
  shade.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, W, 200 * u)
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'left'
  ctx.font = font(c, 36 * u, 800)
  ctx.fillText(c.title, pad, pad + 32 * u, W * 0.4)
  ctx.textAlign = 'right'
  ctx.globalAlpha = s.dashboardAlpha * 0.7
  ctx.font = font(c, 20 * u, 600)
  ctx.fillText(c.labels.raceClock, W - pad, pad + 8 * u)
  ctx.globalAlpha = s.dashboardAlpha
  ctx.font = font(c, 44 * u, 800)
  ctx.fillText(s.raceClock, W - pad, pad + 50 * u)
  // Gap pill, centred.
  const leader = s.gap.leader
  const text =
    leader === null
      ? c.labels.level
      : `${c.riders[leader].label} ${c.labels.gapAhead} ${s.gap.text}`
  ctx.font = font(c, 28 * u, 800)
  const w = ctx.measureText(text).width + 48 * u
  roundRect(ctx, W / 2 - w / 2, pad, w, 52 * u, 26 * u)
  ctx.fillStyle = leader === null ? 'rgba(255,255,255,0.85)' : c.riders[leader].color
  ctx.fill()
  ctx.fillStyle = '#0b0f17'
  ctx.textAlign = 'center'
  ctx.fillText(text, W / 2, pad + 36 * u)
  ctx.restore()
}

function drawDashboard(
  ctx: CanvasRenderingContext2D,
  c: CompareHudContent,
  s: CompareHudState,
  W: number,
  H: number,
  u: number,
): void {
  const pad = 48 * u
  const portrait = H > W
  const panelW = W - pad * 2
  const colW = portrait ? panelW - 56 * u : panelW * 0.34
  const sparkW = portrait ? panelW - 56 * u : panelW - 56 * u - colW * 2 - 40 * u
  const colH = 150 * u
  const sparkH = 110 * u
  const panelH = portrait ? 28 * u * 2 + colH * 2 + sparkH + 20 * u : 28 * u * 2 + colH
  const x = pad
  const y = H - pad - panelH
  ctx.save()
  ctx.globalAlpha = s.dashboardAlpha
  roundRect(ctx, x, y, panelW, panelH, 26 * u)
  ctx.fillStyle = 'rgba(9,13,22,0.66)'
  ctx.fill()
  ctx.lineWidth = 1.5 * u
  ctx.strokeStyle = 'rgba(255,255,255,0.14)'
  ctx.stroke()
  s.riders.forEach((r, k) => {
    const cy = portrait ? y + 28 * u + k * colH : y + 28 * u
    const left = portrait || k === 0 ? x + 28 * u : x + panelW - 28 * u - colW
    ctx.fillStyle = c.riders[k]!.color
    roundRect(ctx, left, cy, 8 * u, colH - 20 * u, 4 * u)
    ctx.fill()
    ctx.fillStyle = '#fff'
    ctx.textAlign = 'left'
    ctx.globalAlpha = s.dashboardAlpha * 0.8
    ctx.font = font(c, 22 * u, 700)
    ctx.fillText(c.riders[k]!.label, left + 22 * u, cy + 22 * u)
    ctx.globalAlpha = s.dashboardAlpha
    const sp = c.speed(r.sample)
    ctx.font = font(c, 54 * u, 800)
    ctx.fillText(sp.value, left + 22 * u, cy + 80 * u)
    const spw = ctx.measureText(sp.value).width
    ctx.font = font(c, 20 * u, 600)
    ctx.globalAlpha = s.dashboardAlpha * 0.75
    ctx.fillText(sp.unit, left + 30 * u + spw, cy + 80 * u)
    const metrics = c.metrics(r.sample)
    metrics.slice(0, 3).forEach((m, i) => {
      const mx = left + 22 * u + i * ((colW - 40 * u) / 3)
      ctx.globalAlpha = s.dashboardAlpha * 0.65
      ctx.font = font(c, 17 * u, 600)
      ctx.fillText(m.label, mx, cy + 108 * u)
      ctx.globalAlpha = s.dashboardAlpha
      ctx.font = font(c, 24 * u, 700)
      ctx.fillText(
        m.unit ? `${m.value} ${m.unit}` : m.value,
        mx,
        cy + 136 * u,
        (colW - 40 * u) / 3 - 6 * u,
      )
    })
  })
  // Gap sparkline: above the line rider 0 leads, below rider 1.
  const sx = portrait ? x + 28 * u : x + 28 * u + colW + 20 * u
  const sy = portrait ? y + 28 * u + colH * 2 + 10 * u : y + 28 * u + 10 * u
  const sh = portrait ? sparkH : colH - 30 * u
  const hist = s.gapHistory
  const maxAbs = Math.max(5, ...hist.map((v) => Math.abs(v)))
  ctx.globalAlpha = s.dashboardAlpha * 0.35
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 1.5 * u
  ctx.beginPath()
  ctx.moveTo(sx, sy + sh / 2)
  ctx.lineTo(sx + sparkW, sy + sh / 2)
  ctx.stroke()
  if (hist.length > 1) {
    ctx.globalAlpha = s.dashboardAlpha
    for (let i = 1; i < hist.length; i += 1) {
      const x0 = sx + ((i - 1) / Math.max(1, hist.length - 1)) * sparkW
      const x1 = sx + (i / Math.max(1, hist.length - 1)) * sparkW
      const y0 = sy + sh / 2 - (hist[i - 1]! / maxAbs) * (sh / 2)
      const y1 = sy + sh / 2 - (hist[i]! / maxAbs) * (sh / 2)
      ctx.strokeStyle = hist[i]! >= 0 ? c.riders[0].color : c.riders[1].color
      ctx.lineWidth = 3 * u
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()
    }
  }
  ctx.restore()
}

function drawLeadCard(
  ctx: CanvasRenderingContext2D,
  c: CompareHudContent,
  card: NonNullable<CompareHudState['leadCard']>,
  W: number,
  H: number,
  u: number,
): void {
  ctx.save()
  ctx.globalAlpha = card.alpha
  const rider = c.riders[card.leader]
  const text = `${rider.label} ${c.labels.overtake}`
  ctx.font = font(c, 64 * u, 900)
  const w = ctx.measureText(text).width + 80 * u
  const y = H * (H > W ? 0.2 : 0.22)
  roundRect(ctx, W / 2 - w / 2, y, w, 100 * u, 24 * u)
  ctx.fillStyle = rider.color
  ctx.fill()
  ctx.fillStyle = '#0b0f17'
  ctx.textAlign = 'center'
  ctx.fillText(text, W / 2, y + 72 * u)
  ctx.restore()
}

function drawIntro(
  ctx: CanvasRenderingContext2D,
  c: CompareHudContent,
  alpha: number,
  W: number,
  H: number,
  u: number,
): void {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = 'rgba(0,0,0,0.4)'
  ctx.fillRect(0, 0, W, H)
  ctx.textAlign = 'center'
  ctx.fillStyle = '#fff'
  ctx.font = font(c, 72 * u, 900)
  ctx.fillText(c.title, W / 2, H * 0.36, W * 0.9)
  ctx.font = font(c, 46 * u, 800)
  const a = c.riders[0].label
  const b = c.riders[1].label
  const vs = `  ${c.labels.vs}  `
  const wa = ctx.measureText(a).width
  const wv = ctx.measureText(vs).width
  const wb = ctx.measureText(b).width
  let x = W / 2 - (wa + wv + wb) / 2
  ctx.textAlign = 'left'
  ctx.fillStyle = c.riders[0].color
  ctx.fillText(a, x, H * 0.36 + 90 * u)
  x += wa
  ctx.fillStyle = '#fff'
  ctx.fillText(vs, x, H * 0.36 + 90 * u)
  x += wv
  ctx.fillStyle = c.riders[1].color
  ctx.fillText(b, x, H * 0.36 + 90 * u)
  ctx.textAlign = 'center'
  ctx.fillStyle = '#fff'
  ctx.globalAlpha = alpha * 0.85
  ctx.font = font(c, 32 * u, 600)
  ctx.fillText(c.introLine, W / 2, H * 0.36 + 150 * u, W * 0.9)
  ctx.restore()
}

function drawOutro(
  ctx: CanvasRenderingContext2D,
  c: CompareHudContent,
  o: NonNullable<CompareHudState['outro']>,
  W: number,
  H: number,
  u: number,
): void {
  ctx.save()
  ctx.globalAlpha = o.alpha
  ctx.fillStyle = 'rgba(5,8,14,0.66)'
  ctx.fillRect(0, 0, W, H)
  ctx.textAlign = 'center'
  ctx.fillStyle = '#fff'
  ctx.font = font(c, 60 * u, 900)
  ctx.fillText(c.winnerLine, W / 2, H * 0.2, W * 0.9)
  const tableW = Math.min(W * 0.86, 1100 * u)
  const left = W / 2 - tableW / 2
  const colW = tableW / 3
  const top = H * 0.27
  ctx.font = font(c, 26 * u, 800)
  c.riders.forEach((r, k) => {
    ctx.fillStyle = r.color
    ctx.fillText(r.label, left + colW * (k + 1.5), top, colW - 10 * u)
  })
  c.results.forEach((row, i) => {
    const appear = Math.min(1, Math.max(0, (o.localT - 0.1 * i) / 0.35))
    const y = top + 70 * u + i * 64 * u + (1 - appear) * 12 * u
    ctx.globalAlpha = o.alpha * appear * 0.7
    ctx.fillStyle = '#fff'
    ctx.font = font(c, 24 * u, 600)
    ctx.fillText(row.label, left + colW * 0.5, y, colW - 10 * u)
    row.values.forEach((v, k) => {
      ctx.globalAlpha = o.alpha * appear
      ctx.fillStyle = row.better === k ? c.riders[k as 0 | 1].color : '#fff'
      ctx.font = font(c, 34 * u, row.better === k ? 900 : 700)
      ctx.fillText(v, left + colW * (k + 1.5), y, colW - 10 * u)
    })
  })
  if (c.brand) {
    ctx.globalAlpha = o.alpha * 0.7
    ctx.fillStyle = '#fff'
    ctx.font = font(c, 24 * u, 700)
    ctx.fillText(c.brand, W / 2, H - 50 * u)
  }
  ctx.restore()
}

/** Draws one frame of the comparison film's overlay on top of the map frame. */
export function drawCompareHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: CompareHudContent,
  state: CompareHudState,
): void {
  const u = Math.min(width, height) / 1080
  drawMarkers(ctx, content, state, u)
  if (state.dashboardAlpha > 0) {
    drawTop(ctx, content, state, width, u)
    drawDashboard(ctx, content, state, width, height, u)
  }
  if (state.leadCard && state.leadCard.alpha > 0)
    drawLeadCard(ctx, content, state.leadCard, width, height, u)
  if (state.introAlpha > 0) drawIntro(ctx, content, state.introAlpha, width, height, u)
  if (state.outro && state.outro.alpha > 0) drawOutro(ctx, content, state.outro, width, height, u)
  ctx.save()
  ctx.globalAlpha = 0.65
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'right'
  ctx.font = font(content, 15 * u, 500)
  ctx.fillText(content.attribution, width - 18 * u, height - 14 * u)
  ctx.restore()
}
