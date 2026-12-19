import type { FilmSummaryItem } from './filmHud'
import type { RecapState } from './recapScript'

export interface RecapHudContent {
  /** Big title, e.g. `2026`. */
  title: string
  /** Line under the title, e.g. `年度骑行回顾`. */
  subtitle: string
  /** One-line totals for the intro, e.g. `86 次骑行 · 3,210 公里`. */
  introLine: string
  /** Chart and chapter-card labels: months, or trip days. */
  chapterNames: string[]
  /** Running counters: label and formatter from the totals. */
  counters: { label: string; value: (s: RecapState) => { value: string; unit: string } }[]
  summary: FilmSummaryItem[]
  /** Short highlight lines for the outro. */
  highlights: string[]
  photos: (CanvasImageSource & { width: number; height: number })[]
  fontFamily: string
  accent: string
  attribution: string
  brand: string | null
}

export interface RecapHudState {
  t: number
  recap: RecapState
  /** 0 during intro and outro, 1 in between. */
  dashboardAlpha: number
  introAlpha: number
  outro: { alpha: number; localT: number } | null
  chapterCard: { label: string; sublabel?: string; alpha: number } | null
  /** Name and date of the ride being drawn. */
  activeLabel: string | null
  /** Where the ride being drawn has reached, on the frame. */
  head: { x: number; y: number } | null
}

function font(c: RecapHudContent, size: number, weight = 600): string {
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

function drawDashboard(
  ctx: CanvasRenderingContext2D,
  c: RecapHudContent,
  s: RecapHudState,
  W: number,
  H: number,
  u: number,
): void {
  const pad = 48 * u
  const portrait = H > W
  const panelW = W - pad * 2
  const counterH = 92 * u
  const chartH = c.chapterNames.length ? 110 * u : 0
  const rows = portrait ? 2 : 1
  const cols = portrait ? 2 : c.counters.length
  const panelH = 28 * u * 2 + rows * counterH + chartH + 16 * u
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
  const innerW = panelW - 56 * u
  c.counters.forEach((counter, i) => {
    const cx = x + 28 * u + (i % cols) * (innerW / cols)
    const top = y + 28 * u + Math.floor(i / cols) * counterH
    const v = counter.value(s.recap)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'left'
    ctx.globalAlpha = s.dashboardAlpha * 0.7
    ctx.font = font(c, 20 * u, 600)
    ctx.fillText(counter.label, cx, top + 20 * u)
    ctx.globalAlpha = s.dashboardAlpha
    ctx.font = font(c, 52 * u, 800)
    ctx.fillText(v.value, cx, top + 76 * u)
    const vw = ctx.measureText(v.value).width
    ctx.font = font(c, 22 * u, 600)
    ctx.globalAlpha = s.dashboardAlpha * 0.75
    ctx.fillText(v.unit, cx + vw + 8 * u, top + 76 * u)
  })
  // Chapter chart: distance per month (or trip day), the current one highlighted.
  const chartTop = y + 28 * u + rows * counterH + 8 * u
  const barW = innerW / Math.max(1, s.recap.chapterDistance.length)
  const max = Math.max(1, ...s.recap.chapterDistance)
  c.chapterNames.forEach((name, m) => {
    const d = s.recap.chapterDistance[m] ?? 0
    const bx = x + 28 * u + m * barW
    const bh = (d / max) * (chartH - 30 * u)
    ctx.globalAlpha = s.dashboardAlpha * (m === s.recap.chapter ? 1 : 0.55)
    ctx.fillStyle = m === s.recap.chapter ? c.accent : 'rgba(255,255,255,0.8)'
    roundRect(
      ctx,
      bx + barW * 0.18,
      chartTop + chartH - 26 * u - bh,
      barW * 0.64,
      Math.max(2 * u, bh),
      4 * u,
    )
    ctx.fill()
    ctx.globalAlpha = s.dashboardAlpha * 0.6
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.font = font(c, 16 * u, 600)
    ctx.fillText(name, bx + barW / 2, chartTop + chartH - 4 * u, barW)
  })
  ctx.restore()

  // Title and current ride, top-left.
  ctx.save()
  ctx.globalAlpha = s.dashboardAlpha
  const shade = ctx.createLinearGradient(0, 0, 0, 200 * u)
  shade.addColorStop(0, 'rgba(0,0,0,0.55)')
  shade.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, W, 200 * u)
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'left'
  ctx.font = font(c, 44 * u, 800)
  ctx.fillText(c.title, pad, pad + 40 * u)
  if (s.recap.chapter !== null) {
    ctx.fillStyle = c.accent
    ctx.font = font(c, 44 * u, 800)
    const tw = ctx.measureText(c.title).width
    ctx.fillText(c.chapterNames[s.recap.chapter] ?? '', pad + tw + 18 * u, pad + 40 * u)
  }
  if (s.activeLabel) {
    ctx.fillStyle = '#ffffff'
    ctx.globalAlpha = s.dashboardAlpha * 0.8
    ctx.font = font(c, 24 * u, 500)
    ctx.fillText(s.activeLabel, pad, pad + 78 * u, W * 0.7)
  }
  ctx.restore()
}

function drawHead(
  ctx: CanvasRenderingContext2D,
  c: RecapHudContent,
  s: RecapHudState,
  u: number,
): void {
  if (!s.head) return
  ctx.save()
  ctx.globalAlpha = s.dashboardAlpha
  ctx.beginPath()
  ctx.arc(s.head.x, s.head.y, 20 * u, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(255,255,255,0.25)'
  ctx.fill()
  ctx.beginPath()
  ctx.arc(s.head.x, s.head.y, 9 * u, 0, Math.PI * 2)
  ctx.fillStyle = c.accent
  ctx.fill()
  ctx.lineWidth = 3 * u
  ctx.strokeStyle = '#fff'
  ctx.stroke()
  ctx.restore()
}

function drawChapterCard(
  ctx: CanvasRenderingContext2D,
  c: RecapHudContent,
  card: NonNullable<RecapHudState['chapterCard']>,
  W: number,
  H: number,
  u: number,
): void {
  ctx.save()
  ctx.globalAlpha = card.alpha
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.shadowColor = 'rgba(0,0,0,0.6)'
  ctx.shadowBlur = 30 * u
  const y = H * (H > W ? 0.34 : 0.4)
  ctx.font = font(c, 120 * u, 900)
  ctx.fillText(card.label, W / 2, y, W * 0.9)
  if (card.sublabel) {
    ctx.font = font(c, 34 * u, 700)
    ctx.fillText(card.sublabel, W / 2, y + 62 * u, W * 0.9)
  }
  ctx.restore()
}

function drawIntro(
  ctx: CanvasRenderingContext2D,
  c: RecapHudContent,
  alpha: number,
  W: number,
  H: number,
  u: number,
): void {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = 'rgba(0,0,0,0.4)'
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.font = font(c, 150 * u, 900)
  ctx.fillText(c.title, W / 2, H * 0.44)
  if (c.subtitle) {
    ctx.font = font(c, 40 * u, 600)
    ctx.globalAlpha = alpha * 0.85
    ctx.fillText(c.subtitle, W / 2, H * 0.44 + 70 * u)
  }
  ctx.fillStyle = c.accent
  ctx.globalAlpha = alpha
  ctx.font = font(c, 40 * u, 700)
  ctx.fillText(c.introLine, W / 2, H * 0.44 + (c.subtitle ? 130 : 70) * u, W * 0.9)
  ctx.restore()
}

function drawOutro(
  ctx: CanvasRenderingContext2D,
  c: RecapHudContent,
  o: NonNullable<RecapHudState['outro']>,
  W: number,
  H: number,
  u: number,
): void {
  ctx.save()
  ctx.globalAlpha = o.alpha
  ctx.fillStyle = 'rgba(5,8,14,0.62)'
  ctx.fillRect(0, 0, W, H)
  const portrait = H > W
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.font = font(c, 72 * u, 900)
  ctx.fillText(
    [c.title, c.subtitle].filter(Boolean).join(' · '),
    W / 2,
    H * (portrait ? 0.16 : 0.18),
    W * 0.9,
  )
  const cols = portrait ? 2 : 4
  const items = c.summary.slice(0, portrait ? 6 : 8)
  const cellW = Math.min(W * 0.86, 1500 * u) / cols
  const gridTop = H * (portrait ? 0.22 : 0.26)
  items.forEach((item, i) => {
    const appear = Math.min(1, Math.max(0, (o.localT - 0.12 * i) / 0.4))
    const cx = W / 2 - (cellW * cols) / 2 + (i % cols) * cellW + cellW / 2
    const top = gridTop + Math.floor(i / cols) * 130 * u + (1 - appear) * 16 * u
    ctx.globalAlpha = o.alpha * appear * 0.7
    ctx.font = font(c, 22 * u, 600)
    ctx.fillText(item.label, cx, top + 30 * u, cellW - 10 * u)
    ctx.globalAlpha = o.alpha * appear
    ctx.font = font(c, 54 * u, 800)
    ctx.fillText(
      item.unit ? `${item.value} ${item.unit}` : item.value,
      cx,
      top + 92 * u,
      cellW - 10 * u,
    )
  })
  const rowsUsed = Math.ceil(items.length / cols)
  let y = gridTop + rowsUsed * 130 * u + 50 * u
  ctx.font = font(c, 28 * u, 600)
  c.highlights.forEach((line, i) => {
    const appear = Math.min(1, Math.max(0, (o.localT - 0.8 - 0.2 * i) / 0.4))
    ctx.globalAlpha = o.alpha * appear * 0.9
    ctx.fillText(line, W / 2, y, W * 0.9)
    y += 46 * u
  })
  // Photo strip.
  const photos = c.photos.slice(0, portrait ? 4 : 6)
  if (photos.length > 0) {
    const size = Math.min(180 * u, (W * 0.86) / photos.length - 16 * u)
    const total = photos.length * (size + 16 * u) - 16 * u
    photos.forEach((img, i) => {
      const appear = Math.min(1, Math.max(0, (o.localT - 1.4 - 0.12 * i) / 0.4))
      const px = W / 2 - total / 2 + i * (size + 16 * u)
      const py = y + 10 * u
      ctx.save()
      ctx.globalAlpha = o.alpha * appear
      roundRect(ctx, px, py, size, size, 14 * u)
      ctx.clip()
      const scale = Math.max(size / img.width, size / img.height)
      ctx.drawImage(
        img,
        px + (size - img.width * scale) / 2,
        py + (size - img.height * scale) / 2,
        img.width * scale,
        img.height * scale,
      )
      ctx.restore()
    })
  }
  if (c.brand) {
    ctx.globalAlpha = o.alpha * 0.7
    ctx.font = font(c, 24 * u, 700)
    ctx.fillText(c.brand, W / 2, H - 50 * u)
  }
  ctx.restore()
}

/** Draws one frame of the recap's overlay on top of the map frame. */
export function drawRecapHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  content: RecapHudContent,
  state: RecapHudState,
): void {
  const u = Math.min(width, height) / 1080
  drawHead(ctx, content, state, u)
  if (state.dashboardAlpha > 0) drawDashboard(ctx, content, state, width, height, u)
  if (state.chapterCard && state.chapterCard.alpha > 0)
    drawChapterCard(ctx, content, state.chapterCard, width, height, u)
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
