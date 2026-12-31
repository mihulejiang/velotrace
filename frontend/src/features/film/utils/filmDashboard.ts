import { easeInOutCubic } from './filmCamera'
import type { FilmChannel, FilmHudContent, FilmHudState } from './filmHud'
import type { FilmSample } from './filmTrack'
import type { FilmHudStyle } from './filmStyle'
import {
  PORTRAIT_INSETS,
  clamp01,
  drawTabularText,
  drawValue,
  easeOutCubic,
  font,
  formatFilmDistance,
  formatFilmElevation,
  formatFilmSpeed,
  hudGradeColor,
  measureTabular,
  roundRect,
  type Formatted,
} from './filmHudDrawing'

function channelValue(channel: FilmChannel, s: FilmSample, content: FilmHudContent): Formatted {
  const dash = { value: '–', unit: '' }
  switch (channel) {
    case 'ascent':
      return content.ascentAt ? formatFilmElevation(content.ascentAt(s.distanceM), content) : dash
    case 'distance':
      return formatFilmDistance(s.distanceM, content, 1)
    case 'elevation':
      return s.elevationM === null ? dash : formatFilmElevation(s.elevationM, content)
    case 'grade':
      return s.gradePct === null
        ? dash
        : { value: `${s.gradePct > 0.05 ? '+' : ''}${s.gradePct.toFixed(1)}`, unit: '%' }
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
  const rawSpan = maxE - minE
  // Keep gentle/flat rides gracefully scaled instead of collapsing into an invisible hairline.
  const spanE = Math.max(35, rawSpan)
  const total = profile.d[profile.d.length - 1]! || 1
  const px = (d: number) => x + (d / total) * w
  const py = (e: number) => y + h - 4 * u - ((e - minE) / spanE) * (h - 10 * u)

  const segments: [number, number][] = []
  let segStart = 0
  for (const end of [...profile.breaks, profile.d.length]) {
    if (end - segStart >= 2) segments.push([segStart, end])
    segStart = end
  }

  const areaPath = new Path2D()
  const ridgePath = new Path2D()
  for (const [s, e] of segments) {
    areaPath.moveTo(px(profile.d[s]!), y + h)
    ridgePath.moveTo(px(profile.d[s]!), py(profile.e[s]!))
    for (let i = s; i < e; i += 1) {
      const lx = px(profile.d[i]!)
      const ly = py(profile.e[i]!)
      areaPath.lineTo(lx, ly)
      if (i > s) ridgePath.lineTo(lx, ly)
    }
    areaPath.lineTo(px(profile.d[e - 1]!), y + h)
    areaPath.closePath()
  }

  ctx.save()
  // Subtle baseline track
  ctx.strokeStyle = 'rgba(255,255,255,0.14)'
  ctx.lineWidth = 1 * u
  ctx.beginPath()
  ctx.moveTo(x, y + h)
  ctx.lineTo(x + w, y + h)
  ctx.stroke()

  const silhouette = ctx.createLinearGradient(0, y, 0, y + h)
  silhouette.addColorStop(0, 'rgba(255,255,255,0.16)')
  silhouette.addColorStop(1, 'rgba(255,255,255,0.035)')
  ctx.fillStyle = silhouette
  ctx.fill(areaPath)
  ctx.strokeStyle = 'rgba(255,255,255,0.36)'
  ctx.lineWidth = 1.6 * u
  ctx.lineJoin = 'round'
  ctx.stroke(ridgePath)

  // Ridden illuminated area + glowing ridge stroke
  const cx = px(Math.min(total, state.sample.distanceM))
  ctx.save()
  ctx.beginPath()
  ctx.rect(x - 2 * u, y - 6 * u, cx - x + 2 * u, h + 10 * u)
  ctx.clip()
  const fillGrad = ctx.createLinearGradient(0, y, 0, y + h)
  fillGrad.addColorStop(0, `${content.accent}66`)
  fillGrad.addColorStop(0.65, `${content.accent}1f`)
  fillGrad.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = fillGrad
  ctx.fill(areaPath)

  if (content.emphasizeProfile && profile.g) {
    // Grade-coloured ridge stroke for climb-focused cuts
    ctx.lineWidth = 2.8 * u
    ctx.lineCap = 'round'
    for (const [s, e] of segments) {
      for (let i = s + 1; i < e; i += 1) {
        if (profile.d[i - 1]! > state.sample.distanceM) break
        ctx.strokeStyle = hudGradeColor(profile.g[i] ?? null, content.accent)
        ctx.beginPath()
        ctx.moveTo(px(profile.d[i - 1]!), py(profile.e[i - 1]!))
        ctx.lineTo(px(profile.d[i]!), py(profile.e[i]!))
        ctx.stroke()
      }
    }
  } else {
    ctx.shadowColor = content.accent
    ctx.shadowBlur = 8 * u
    ctx.strokeStyle = content.accent
    ctx.lineWidth = 2.4 * u
    ctx.stroke(ridgePath)
    ctx.shadowBlur = 0
  }
  ctx.restore()

  // Rider marker on elevation profile
  if (state.sample.elevationM !== null) {
    const cy = py(state.sample.elevationM)
    const drop = ctx.createLinearGradient(0, cy, 0, y + h)
    drop.addColorStop(0, 'rgba(255,255,255,0.65)')
    drop.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.strokeStyle = drop
    ctx.lineWidth = 1.5 * u
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx, y + h)
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(cx, cy, 9 * u, 0, Math.PI * 2)
    ctx.fillStyle = `${content.accent}44`
    ctx.fill()
    ctx.beginPath()
    ctx.arc(cx, cy, 4.8 * u, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.lineWidth = 2.2 * u
    ctx.strokeStyle = content.accent
    ctx.stroke()
  }
  ctx.restore()
}

export function drawTopBar(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  W: number,
  u: number,
  pad: number,
  top: number,
  frameWidth: number,
): void {
  const alpha = easeOutCubic(state.dashboardAlpha)
  if (alpha <= 0) return
  ctx.save()
  ctx.globalAlpha = alpha
  // Backlit video and light maps need contrast all the way down to the subtitle baseline.
  const bright = content.isLightBasemap ? 1 : easeInOutCubic(state.clip?.alpha ?? 0)
  const shade = ctx.createLinearGradient(0, 0, 0, top + 156 * u)
  shade.addColorStop(0, `rgba(4,10,18,${0.6 + 0.19 * bright})`)
  shade.addColorStop(0.54, `rgba(4,10,18,${0.32 + 0.22 * bright})`)
  shade.addColorStop(1, 'rgba(4,10,18,0)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, frameWidth, top + 156 * u)

  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 12 * u
  ctx.shadowOffsetY = 2 * u
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.font = font(content, 32 * u, 700)
  ctx.fillText(content.title, pad, top + 30 * u, W * 0.58)

  ctx.globalAlpha = alpha * 0.93
  ctx.font = font(content, 23 * u, 500)
  const place = content.placeAt(state.sample.distanceM)
  ctx.fillText([content.subtitle, place].filter(Boolean).join(' · '), pad, top + 60 * u, W * 0.58)

  // Right: live clock + sleek route progress pill (no duplicate distance readout)
  ctx.globalAlpha = alpha
  const clock = content.clockAt(state.sample.timeS)
  if (clock) {
    ctx.font = font(content, 32 * u, 700)
    drawTabularText(ctx, clock, W - pad, top + 30 * u, 'right', 0.94)
  }
  const share = state.totalM > 0 ? clamp01(state.sample.distanceM / state.totalM) : 0
  const pctText = `${Math.round(share * 100)}%`
  const barW = 104 * u
  const barH = 4.5 * u
  const barY = top + 51 * u
  ctx.font = font(content, 21 * u, 600)
  ctx.globalAlpha = alpha * 0.93
  const pctW = measureTabular(ctx, pctText, 0.95)
  drawTabularText(ctx, pctText, W - pad, top + 58 * u, 'right', 0.95)
  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0
  const barX = W - pad - pctW - 12 * u - barW
  ctx.globalAlpha = alpha
  roundRect(ctx, barX, barY, barW, barH, barH / 2)
  ctx.fillStyle = 'rgba(255,255,255,0.22)'
  ctx.fill()
  if (share > 0.005) {
    roundRect(ctx, barX, barY, Math.max(barH, barW * share), barH, barH / 2)
    ctx.fillStyle = content.accent
    ctx.fill()
  }
  ctx.restore()
}

export function resolveHudStyle(content: FilmHudContent): FilmHudStyle {
  return content.showDashboard ? (content.hudStyle ?? 'minimal') : 'off'
}

/** Both cards and the dock use this same geometry so a tall photo cannot cover telemetry. */
function layout(content: FilmHudContent, W: number, H: number, u: number, pad: number) {
  const mode = resolveHudStyle(content)
  const portrait = H > W
  const count = content.channels.length
  const rows = portrait && count > 3 ? 2 : 1
  const cols = Math.ceil(count / rows)
  const radius = (portrait ? 84 : 74) * u
  const dialW = content.hasSpeed ? (portrait ? 248 : 254) * u : 0
  const rowH = (rows === 2 ? 82 : 94) * u
  const dataH = Math.max(content.hasSpeed ? radius * 2 : 0, count ? rows * rowH : 0)
  const profileH = content.profile ? (content.emphasizeProfile ? 66 : 46) * u : 0
  const dockH = dataH + (profileH ? profileH + 12 * u : 0) + 48 * u
  const footprint =
    (portrait ? H * PORTRAIT_INSETS.bottom : 0) +
    (mode === 'off' || (!dataH && !profileH)
      ? pad
      : pad + (mode === 'minimal' ? 118 * u : dockH + 8 * u))
  return { portrait, cols, rows, radius, dialW, rowH, dataH, profileH, dockH, footprint }
}

export function hudFootprintHeight(
  content: FilmHudContent,
  W: number,
  H: number,
  u: number,
  pad: number,
): number {
  return layout(content, W, H, u, pad).footprint
}

function drawSpeedDial(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  speedKmh: number | null,
  cx: number,
  cy: number,
  r: number,
  u: number,
): void {
  const start = Math.PI * 0.76
  const sweep = Math.PI * 1.48
  const unitKmh = content.units === 'imperial' ? 1.609344 : 1
  const ceiling = Math.ceil(Math.max(60, content.maxSpeedKmh ?? 0) / unitKmh / 10) * 10
  const frac = clamp01((speedKmh ?? 0) / (ceiling * unitKmh))
  ctx.save()
  ctx.lineCap = 'round'
  // Use ten-unit graduations up to 100 km/h or mph, then cap the number of marks for legibility.
  const divisions = Math.min(40, ceiling / 2.5)
  for (let i = 0; i <= divisions; i++) {
    const major = i % 4 === 0
    const angle = start + sweep * (i / divisions)
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    const inner = r + 6 * u
    const outer = inner + (major ? 7 : 3) * u
    ctx.beginPath()
    ctx.moveTo(cx + dx * inner, cy + dy * inner)
    ctx.lineTo(cx + dx * outer, cy + dy * outer)
    ctx.lineWidth = (major ? 2.2 : 1.5) * u
    ctx.strokeStyle = major ? 'rgba(255,255,255,0.68)' : 'rgba(255,255,255,0.32)'
    ctx.stroke()
  }
  ctx.lineWidth = 3.5 * u
  ctx.strokeStyle = 'rgba(255,255,255,0.19)'
  ctx.beginPath()
  ctx.arc(cx, cy, r, start, start + sweep)
  ctx.stroke()
  if (frac > 0) {
    const tip = start + sweep * frac
    ctx.strokeStyle = content.accent
    ctx.lineWidth = 4.5 * u
    ctx.beginPath()
    ctx.arc(cx, cy, r, start, tip)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(cx + r * Math.cos(tip), cy + r * Math.sin(tip), 4 * u, 0, 2 * Math.PI)
    ctx.fillStyle = '#ffffff'
    ctx.lineWidth = 2 * u
    ctx.stroke()
    ctx.fill()
  }
  const speed = formatFilmSpeed(speedKmh ?? 0, content)
  const value = speedKmh === null ? '–' : speed.value
  ctx.fillStyle = '#ffffff'
  ctx.font = font(content, r * 0.77, 700)
  const compression = Math.min(0.94, (r * 1.64) / measureTabular(ctx, value))
  drawTabularText(ctx, value, cx, cy + r * 0.16, 'center', compression)
  ctx.font = font(content, 22 * u, 500)
  ctx.textAlign = 'center'
  ctx.fillStyle = 'rgba(255,255,255,0.86)'
  ctx.fillText(speed.unit, cx, cy + r * 0.59)
  ctx.restore()
}

function drawMetric(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  sample: FilmSample,
  channel: FilmChannel,
  cx: number,
  cy: number,
  width: number,
  size: number,
  u: number,
): void {
  ctx.save()
  ctx.textAlign = 'center'
  ctx.font = font(content, 22 * u, 600)
  ctx.fillStyle = 'rgba(255,255,255,0.84)'
  ctx.fillText(
    content.label(channel === 'ascent' ? 'summary.elevationGain' : channel),
    cx,
    cy - 19 * u,
    width - 16 * u,
  )

  ctx.fillStyle =
    channel === 'grade' && (sample.gradePct ?? 0) >= 4
      ? hudGradeColor(sample.gradePct, content.accent)
      : '#ffffff'
  if (
    (channel === 'power' && sample.power === 0) ||
    (channel === 'cadence' && sample.cadence === 0)
  )
    ctx.globalAlpha *= 0.68
  drawValue(
    ctx,
    content,
    cx,
    cy + size * 0.68,
    channelValue(channel, sample, content),
    size,
    'center',
    { maxWidth: width - 12 * u },
  )
  ctx.restore()
}

/** Keep the map visible behind a single row of speed, distance and climbing. */
export function drawMinimalDashboard(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  W: number,
  H: number,
  u: number,
  pad: number,
): void {
  const { hasSpeed, channels } = content
  if (!hasSpeed && !channels.length) return
  ctx.save()
  ctx.globalAlpha = easeOutCubic(state.dashboardAlpha)
  const base = H > W ? H * (1 - PORTRAIT_INSETS.bottom) : H
  const top = base - pad - 235 * u
  const shade = ctx.createLinearGradient(0, top, 0, H)
  shade.addColorStop(0, 'rgba(5,9,16,0)')
  shade.addColorStop(0.53, 'rgba(5,9,16,0.68)')
  shade.addColorStop(1, 'rgba(5,9,16,0.88)')
  ctx.fillStyle = shade
  ctx.fillRect(0, top, W, H - top)
  ctx.textBaseline = 'alphabetic'
  const speedW = hasSpeed ? 346 * u : 0
  const y = base - pad - 52 * u
  if (hasSpeed) {
    ctx.fillStyle = '#ffffff'
    const speed = state.sample.speedKmh
    drawValue(
      ctx,
      content,
      pad,
      y + 28 * u,
      speed === null ? { value: '–', unit: '' } : formatFilmSpeed(speed, content),
      82 * u,
      'left',
      { weight: 800, unitRatio: 0.34, maxWidth: speedW - 30 * u },
    )
  }
  const usableW = W * (H > W ? 1 - PORTRAIT_INSETS.right : 1)
  const step = Math.min(310 * u, (usableW - 2 * pad - speedW) / Math.max(1, channels.length))
  channels.forEach((ch, i) => {
    const x = pad + speedW + i * step
    if (hasSpeed || i > 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.28)'
      ctx.fillRect(x, y - 34 * u, 1.5 * u, 65 * u)
    }
    drawMetric(ctx, content, state.sample, ch, x + step / 2, y, step, 49 * u, u)
  })
  ctx.restore()
}

// Reuse a quarter-size crop of the dial area. The map and the HUD share export pixel coordinates.
let dockBuffer: HTMLCanvasElement | undefined

function drawDockGlass(
  ctx: CanvasRenderingContext2D,
  state: FilmHudState,
  light: boolean,
  x: number,
  y: number,
  w: number,
  h: number,
  u: number,
): void {
  ctx.save()
  roundRect(ctx, x, y, w, h, 32 * u)
  ctx.shadowColor = 'rgba(0,0,0,0.46)'
  ctx.shadowBlur = 32 * u
  ctx.shadowOffsetY = 10 * u
  ctx.fillStyle = 'rgba(8,12,22,0.06)'
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0

  ctx.save()
  ctx.clip()
  if (state.map) {
    const buffer = (dockBuffer ??= document.createElement('canvas'))
    // Overscan within the frame margins to prevent a sharp fringe around the glass.
    const bleed = 48 * u
    const sx = x - bleed
    const sy = y - bleed
    const sw = w + 2 * bleed
    const sh = h + 2 * bleed
    const bw = Math.round(sw / 4)
    const bh = Math.round(sh / 4)
    if (buffer.width !== bw) buffer.width = bw
    if (buffer.height !== bh) buffer.height = bh
    const blur = buffer.getContext('2d')
    if (blur) {
      blur.clearRect(0, 0, bw, bh)
      blur.filter = `blur(${Math.max(4, Math.round(7 * u))}px) saturate(1.3) brightness(1.06)`
      const clipAlpha = state.clip?.alpha ?? 0
      if (clipAlpha < 1) blur.drawImage(state.map, sx, sy, sw, sh, 0, 0, bw, bh)
      // The video is already cropped, scaled and faded onto the overlay in both preview and export.
      if (clipAlpha > 0) blur.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, bw, bh)
      ctx.drawImage(buffer, sx, sy, sw, sh)
    }
  }
  ctx.fillStyle = light ? 'rgba(8,12,22,0.68)' : 'rgba(8,12,22,0.45)'
  ctx.fillRect(x, y, w, h)
  const sheen = ctx.createLinearGradient(x, y, x + w * 0.12, y + h)
  sheen.addColorStop(0, 'rgba(255,255,255,0.12)')
  sheen.addColorStop(0.56, 'rgba(255,255,255,0)')
  sheen.addColorStop(1, 'rgba(4,10,18,0.15)')
  ctx.fillStyle = sheen
  ctx.fillRect(x, y, w, h)
  ctx.restore()

  const rim = ctx.createLinearGradient(0, y, 0, y + h)
  rim.addColorStop(0, 'rgba(255,255,255,0.34)')
  rim.addColorStop(0.5, 'rgba(255,255,255,0.13)')
  rim.addColorStop(1, 'rgba(255,255,255,0.12)')
  ctx.lineWidth = 1.5 * u
  ctx.strokeStyle = rim
  ctx.stroke()
  ctx.restore()
}

export function drawTelemetryDock(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  W: number,
  H: number,
  u: number,
  pad: number,
): void {
  const { portrait, cols, rows, radius, dialW, rowH, dataH, profileH, dockH, footprint } = layout(
    content,
    W,
    H,
    u,
    pad,
  )
  if (!dataH && !profileH) return
  const gutter = 24 * u
  const usableW = portrait ? W * (1 - PORTRAIT_INSETS.right) : W
  const width = Math.min(
    usableW - pad * 2,
    Math.max(profileH ? (portrait ? 900 : 1260) * u : 0, dialW + cols * 316 * u + gutter * 2),
  )
  const x = (usableW - width) / 2
  const y = H - footprint
  const cy = y + 24 * u + dataH / 2
  ctx.save()
  ctx.globalAlpha = easeOutCubic(state.dashboardAlpha)
  drawDockGlass(ctx, state, !!content.isLightBasemap, x, y, width, dockH, u)
  ctx.textBaseline = 'alphabetic'
  if (content.hasSpeed) {
    drawSpeedDial(
      ctx,
      content,
      state.sample.speedKmh,
      cols ? x + gutter + dialW / 2 : x + width / 2,
      cy,
      radius,
      u,
    )
    if (cols) {
      const top = cy - dataH * 0.4
      const divider = ctx.createLinearGradient(0, top, 0, cy + dataH * 0.4)
      divider.addColorStop(0, 'rgba(255,255,255,0)')
      divider.addColorStop(0.5, 'rgba(255,255,255,0.4)')
      divider.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = divider
      ctx.fillRect(x + gutter + dialW, top, 1.5 * u, dataH * 0.8)
    }
  }
  const step = (width - 2 * gutter - dialW) / Math.max(1, cols)
  content.channels.forEach((ch, i) => {
    const row = Math.floor(i / cols)
    const rowCount = Math.min(cols, content.channels.length - row * cols)
    const cx = x + gutter + dialW + ((i % cols) + (cols - rowCount + 1) / 2) * step
    const size = (rows === 2 ? 39 : cols > 4 ? 42 : 48) * u
    drawMetric(
      ctx,
      content,
      state.sample,
      ch,
      cx,
      cy + (row - (rows - 1) / 2) * rowH,
      step,
      size,
      u,
    )
  })
  if (profileH)
    drawProfile(
      ctx,
      content,
      state,
      x + gutter,
      y + dockH - 24 * u - profileH,
      width - 2 * gutter,
      profileH,
      u,
    )
  ctx.restore()
}

/** Readouts hug the two edges so the sightline in action-camera footage stays clear. */
export function drawFloatingClipData(
  ctx: CanvasRenderingContext2D,
  content: FilmHudContent,
  state: FilmHudState,
  W: number,
  H: number,
  u: number,
  pad: number,
): void {
  const portrait = H > W
  const width = (portrait ? 260 : 292) * u
  const row = 102 * u
  const channels: ('speed' | FilmChannel)[] = [...content.channels]
  if (content.hasSpeed) channels.unshift('speed')
  const split = Math.ceil(channels.length / 2)
  const bottom = H * (portrait ? 1 - PORTRAIT_INSETS.bottom : 1) - pad
  ctx.save()
  ctx.globalAlpha = state.dashboardAlpha
  ctx.textBaseline = 'alphabetic'
  for (const [side, group] of [channels.slice(0, split), channels.slice(split)].entries()) {
    if (!group.length) continue
    const x = side ? W * (portrait ? 1 - PORTRAIT_INSETS.right : 1) - pad - width : pad
    const height = group.length * row + 20 * u
    const y = bottom - height
    drawDockGlass(ctx, state, true, x, y, width, height, u)
    group.forEach((ch, i) => {
      const cy = y + 10 * u + (i + 0.5) * row
      const cx = x + width / 2
      if (ch === 'speed') {
        ctx.textAlign = 'center'
        ctx.font = font(content, 22 * u, 600)
        ctx.fillStyle = content.accent
        ctx.fillText(content.label('speed'), cx, cy - 19 * u, width - 16 * u)
        ctx.fillStyle = 'white'
        const speed = state.sample.speedKmh
        drawValue(
          ctx,
          content,
          cx,
          cy + 37 * u,
          speed === null ? { value: '–', unit: '' } : formatFilmSpeed(speed, content),
          56 * u,
          'center',
          { maxWidth: width - 20 * u, unitRatio: 0.4 },
        )
      } else drawMetric(ctx, content, state.sample, ch, cx, cy, width - 8 * u, 43 * u, u)
    })
  }
  ctx.restore()
}
