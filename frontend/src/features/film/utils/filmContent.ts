import type { Activity } from '@/features/activities/types'
import { activityDuration, type MetricVisibility } from '@/features/activities/utils/metrics'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { formatHmsDuration } from '@/features/activities/utils/format'

import {
  formatFilmDistance,
  formatFilmElevation,
  formatFilmSpeed,
  type FilmChannel,
  type FilmHudContent,
  type FilmSummaryItem,
} from './filmHud'
import type { FilmHudStyle, FilmTemplateId } from './filmStyle'
import { indexAtDistance } from './filmTrack'

type Formatting = Pick<FilmHudContent, 'units' | 'unit' | 'label'>

/** Dashboard channels this ride has data for, in display order. */
export function filmChannels(points: readonly AlignedTrackPoint[]): FilmChannel[] {
  const has = (pick: (p: AlignedTrackPoint) => number | null) =>
    points.some((p) => pick(p) !== null)
  const channels: FilmChannel[] = ['distance']
  if (has((p) => p.elevationM)) channels.push('elevation')
  if (has((p) => p.gradePct)) channels.push('grade')
  if (has((p) => p.hr)) channels.push('hr')
  if (has((p) => p.power)) channels.push('power')
  if (has((p) => p.cadence)) channels.push('cadence')
  return channels
}

/**
 * Select available metrics in reading order. An explicit telemetry layout already carries the
 * rider's own selection. Automatic cuts favour a few metrics that distinguish the story.
 */
export function dashboardChannels(
  available: readonly FilmChannel[],
  template: FilmTemplateId,
  override: FilmHudStyle | null,
): FilmChannel[] {
  if (override === 'off') return []
  if (override === 'telemetry') return [...available]
  if (override === 'minimal' || template === 'documentary') {
    const minimal: FilmChannel[] = []
    if (available.includes('distance')) minimal.push('distance')
    if (available.includes('elevation')) minimal.push('ascent')
    return minimal
  }
  const order: FilmChannel[] =
    template === 'climb'
      ? ['grade', 'elevation', 'power', 'hr', 'cadence', 'distance']
      : ['power', 'hr', 'cadence', 'distance']
  return order.filter((ch) => available.includes(ch)).slice(0, template === 'climb' ? 3 : 2)
}

/** Prefix sums over the visible track only. Neither a recording gap nor a missing altitude is a climb. */
export function filmAscentAt(
  points: readonly Pick<AlignedTrackPoint, 'distanceM' | 'breakBefore' | 'elevationM'>[],
): (distanceM: number) => number {
  const gains = new Float64Array(points.length)
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!.elevationM
    const { elevationM, breakBefore } = points[i]!
    gains[i] =
      gains[i - 1]! +
      (!breakBefore && prev !== null && elevationM !== null ? Math.max(0, elevationM - prev) : 0)
  }
  return (distanceM) => {
    const i = indexAtDistance(points, distanceM)
    const a = points[i],
      b = points[i + 1]
    if (!a || !b || b.breakBefore || b.distanceM <= a.distanceM) return gains[i] ?? 0
    const f = Math.min(1, Math.max(0, (distanceM - a.distanceM) / (b.distanceM - a.distanceM)))
    return gains[i]! + f * (gains[i + 1]! - gains[i]!)
  }
}

/** Reduced elevation profile retaining both sides of recording gaps and road gradient. */
export function downsampleProfile(
  points: readonly AlignedTrackPoint[],
  max = 240,
): FilmHudContent['profile'] {
  const step = Math.max(1, Math.ceil(points.length / max))
  const d: number[] = []
  const e: number[] = []
  const g: (number | null)[] = []
  const breaks: number[] = []
  let start = true
  points.forEach((p, i) => {
    if (p.breakBefore || p.elevationM === null) start = true
    const next = points[i + 1]
    if (
      p.elevationM !== null &&
      (start || !next || next.breakBefore || next.elevationM === null || i % step === 0)
    ) {
      if (start && d.length) breaks.push(d.length)
      start = false
      d.push(p.distanceM)
      e.push(p.elevationM)
      g.push(p.gradePct)
    }
  })
  return d.length > breaks.length + 1 ? { d, e, g, breaks } : null
}

/**
 * Downsampled 2D silhouette of the entire route normalized into `[0, 1] × [0, 1]` (preserving
 * geographic aspect ratio), used for the crisp vector mini-route inset during action-camera clips.
 */
export function downsampleMiniRoute(
  points: readonly AlignedTrackPoint[],
  max = 180,
): FilmHudContent['miniRoute'] {
  if (points.length < 2) return null
  const step = Math.max(1, Math.ceil(points.length / max))
  const midLat = points[Math.floor(points.length / 2)]!.lat
  const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180))
  const sampled: { x: number; y: number; d: number; breakBefore: boolean }[] = []
  let start = true
  points.forEach((p, i) => {
    if (p.breakBefore) start = true
    const next = points[i + 1]
    if (start || !next || next.breakBefore || i % step === 0) {
      sampled.push({
        x: p.lng * cosLat,
        y: p.lat,
        d: p.distanceM,
        breakBefore: start && sampled.length > 0,
      })
      start = false
    }
  })
  if (sampled.length < 2) return null
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const pt of sampled) {
    if (pt.x < minX) minX = pt.x
    if (pt.x > maxX) maxX = pt.x
    if (pt.y < minY) minY = pt.y
    if (pt.y > maxY) maxY = pt.y
  }
  const spanX = maxX - minX
  const spanY = maxY - minY
  const span = Math.max(spanX, spanY, 1e-6)
  const offX = (span - spanX) / 2
  const offY = (span - spanY) / 2
  const x: number[] = []
  const y: number[] = []
  const d: number[] = []
  const breaks: number[] = []
  for (const pt of sampled) {
    if (pt.breakBefore) breaks.push(x.length)
    x.push((pt.x - minX + offX) / span)
    // Screen Y grows downward while latitude grows northward.
    y.push(1 - (pt.y - minY + offY) / span)
    d.push(pt.d)
  }
  return { x, y, d, breaks }
}

/**
 * The outro's summary grid: distance, moving time, climbing, average and top speed, and average
 * power or heart rate, each only when the activity has it and the viewer may see it.
 */
export function buildFilmSummary(
  activity: Pick<
    Activity,
    | 'distance'
    | 'totalTimerTime'
    | 'elevationGain'
    | 'averageSpeed'
    | 'maxSpeed'
    | 'averagePower'
    | 'averageHr'
  > &
    Partial<Pick<Activity, 'totalElapsedTime'>>,
  visibility: MetricVisibility,
  fmt: Formatting,
): FilmSummaryItem[] {
  const items: FilmSummaryItem[] = []
  const dist = formatFilmDistance(activity.distance, fmt, 1)
  items.push({ label: fmt.label('summary.distance'), ...dist })
  const duration = activityDuration(activity)
  if (duration !== null) {
    items.push({
      label: fmt.label(
        duration === activity.totalTimerTime ? 'summary.movingTime' : 'summary.elapsedTime',
      ),
      value: formatHmsDuration(duration),
      unit: '',
    })
  }
  if (visibility.elevation && activity.elevationGain !== null) {
    items.push({
      label: fmt.label('summary.elevationGain'),
      ...formatFilmElevation(activity.elevationGain, fmt),
    })
  }
  if (visibility.speed && activity.averageSpeed !== null) {
    items.push({
      label: fmt.label('summary.avgSpeed'),
      ...formatFilmSpeed(activity.averageSpeed * 3.6, fmt),
    })
  }
  if (visibility.speed && activity.maxSpeed !== null) {
    items.push({
      label: fmt.label('summary.maxSpeed'),
      ...formatFilmSpeed(activity.maxSpeed * 3.6, fmt),
    })
  }
  if (visibility.power && activity.averagePower !== null) {
    items.push({
      label: fmt.label('summary.avgPower'),
      value: Math.round(activity.averagePower).toString(),
      unit: fmt.unit('w'),
    })
  } else if (visibility.hr && activity.averageHr !== null) {
    items.push({
      label: fmt.label('summary.avgHr'),
      value: Math.round(activity.averageHr).toString(),
      unit: fmt.unit('bpm'),
    })
  }
  return items
}

/** One line under the intro title: distance · climbing · moving time. */
export function buildIntroLine(
  activity: Pick<Activity, 'distance' | 'totalTimerTime' | 'elevationGain'> &
    Partial<Pick<Activity, 'totalElapsedTime'>>,
  visibility: MetricVisibility,
  fmt: Formatting,
): string {
  const dist = formatFilmDistance(activity.distance, fmt, 1)
  const parts = [`${dist.value} ${dist.unit}`]
  if (visibility.elevation && activity.elevationGain !== null) {
    const gain = formatFilmElevation(activity.elevationGain, fmt)
    parts.push(`↑ ${gain.value} ${gain.unit}`)
  }
  const duration = activityDuration(activity)
  if (duration !== null) {
    const elapsed = duration !== activity.totalTimerTime
    parts.push(
      (elapsed ? fmt.label('summary.elapsedTime') + ' ' : '') + formatHmsDuration(duration),
    )
  }
  return parts.join(' · ')
}
