import { indexAtTime } from '@/features/activities/utils/playback'
import { trackSegments, type AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

/** Telemetry read at an arbitrary distance along the route, interpolated between samples. */
export interface FilmSample {
  lng: number
  lat: number
  distanceM: number
  elevationM: number | null
  gradePct: number | null
  speedKmh: number | null
  hr: number | null
  power: number | null
  cadence: number | null
  /** Seconds since the start of the ride, or `null` without timestamps. */
  timeS: number | null
}

/** Numeric fields smoothed for display, so the HUD does not flicker sample to sample. */
const SMOOTHED_FIELDS = ['speedKmh', 'hr', 'power', 'cadence'] as const

/**
 * Drops stationary samples within each segment and smooths the HUD channels there.
 * A recording break keeps both fixes at their shared distance.
 *
 * @param points - Aligned track points.
 * @param window - Half-width of the moving average, in samples.
 * @returns A new array; the input is not modified.
 */
export function prepareFilmTrack(
  points: readonly AlignedTrackPoint[],
  window = 3,
): AlignedTrackPoint[] {
  const kept: AlignedTrackPoint[] = []
  for (const p of points) {
    const last = kept[kept.length - 1]
    if (
      !last ||
      p.distanceM > last.distanceM ||
      (p.breakBefore && p.distanceM === last.distanceM)
    ) {
      kept.push({ ...p })
    }
  }
  if (window <= 0) return kept
  const runs = trackSegments(kept.length, (i) => !!kept[i]!.breakBefore)
  for (const field of SMOOTHED_FIELDS) {
    const raw = kept.map((p) => p[field])
    for (const { start, end } of runs) {
      for (let i = start; i < end; i += 1) {
        if (raw[i] === null) continue
        let sum = 0
        let n = 0
        for (let j = Math.max(start, i - window); j <= Math.min(end - 1, i + window); j += 1) {
          const v = raw[j]
          if (v !== null && v !== undefined) {
            sum += v
            n += 1
          }
        }
        kept[i]![field] = n > 0 ? sum / n : null
      }
    }
  }
  return kept
}

/** Index of the last sample at or before `distanceM`. At a break choose the new segment. */
export function indexAtDistance(
  points: readonly Pick<AlignedTrackPoint, 'distanceM'>[],
  distanceM: number,
): number {
  let lo = 0
  let hi = points.length - 1
  if (hi <= 0 || distanceM < points[0]!.distanceM) return 0
  if (distanceM >= points[hi]!.distanceM) return hi
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid]!.distanceM <= distanceM) lo = mid
    else hi = mid
  }
  return lo
}

/** Screen tangent of the current leg, using its incoming direction at the end of a GPS segment. */
export function projectedTrackHeading(
  points: readonly AlignedTrackPoint[],
  distanceM: number,
  project: (lng: number, lat: number) => { x: number; y: number } | null,
): number | null {
  const i = indexAtDistance(points, distanceM)
  const next = points[i + 1]
  const end = next && !next.breakBefore ? i + 1 : i
  const a = points[end - 1]
  const b = points[end]
  if (!a || !b || b.breakBefore) return null
  const from = project(a.lng, a.lat)
  const to = project(b.lng, b.lat)
  if (!from || !to || (from.x === to.x && from.y === to.y)) return null
  return Math.atan2(to.y - from.y, to.x - from.x)
}

function lerpNullable(a: number | null, b: number | null, f: number): number | null {
  if (f === 0) return a
  if (f === 1) return b
  if (a === null || b === null) return null
  return a + (b - a) * f
}

/**
 * Reads position and telemetry at a distance along the route.
 *
 * @param points - Prepared track (non-decreasing distance), at least one point.
 * @param distanceM - Distance from the start, clamped to the route.
 * @returns The interpolated sample.
 */
export function sampleAtDistance(
  points: readonly AlignedTrackPoint[],
  distanceM: number,
): FilmSample {
  const i = indexAtDistance(points, distanceM)
  const a = points[i]!
  const next = points[i + 1]
  const b = !next || next.breakBefore ? a : next
  const span = b.distanceM - a.distanceM
  const f = span > 0 ? Math.min(1, Math.max(0, (distanceM - a.distanceM) / span)) : 0
  return interpolateSample(a, b, f)
}

/** Real-time camera footage uses unsmoothed source timestamps, including stationary samples. */
export function sampleAtRideTime(
  points: readonly AlignedTrackPoint[],
  timeS: number,
): FilmSample | null {
  const index = indexAtTime(points, timeS)
  if (index === null) return null
  // Capture timestamps have millisecond precision. Use the actual fix when
  // converting a fractional second back from ISO would introduce a tiny offset.
  const nearest = points[Math.round(index)]!
  if (nearest.timeS !== null && Math.abs(nearest.timeS - timeS) < 0.0005)
    return interpolateSample(nearest, nearest, 0)
  const left = Math.floor(index)
  const a = points[left]!
  return interpolateSample(a, index === left ? a : points[left + 1]!, index - left)
}

function interpolateSample(a: AlignedTrackPoint, b: AlignedTrackPoint, f: number): FilmSample {
  return {
    lng: a.lng + (b.lng - a.lng) * f,
    lat: a.lat + (b.lat - a.lat) * f,
    distanceM: a.distanceM + (b.distanceM - a.distanceM) * f,
    elevationM: lerpNullable(a.elevationM, b.elevationM, f),
    gradePct: lerpNullable(a.gradePct, b.gradePct, f),
    speedKmh: lerpNullable(a.speedKmh, b.speedKmh, f),
    hr: lerpNullable(a.hr, b.hr, f),
    power: lerpNullable(a.power, b.power, f),
    cadence: lerpNullable(a.cadence, b.cadence, f),
    timeS: lerpNullable(a.timeS, b.timeS, f),
  }
}

/** Total route length in metres. */
export function routeLength(points: readonly AlignedTrackPoint[]): number {
  return points[points.length - 1]?.distanceM ?? 0
}

/** Fractional sample index at `distanceM` (between the samples around it), clamped to the track. */
export function fractionalIndexAtDistance(
  points: readonly AlignedTrackPoint[],
  distanceM: number,
): number {
  const i = indexAtDistance(points, distanceM)
  const a = points[i]
  const b = points[i + 1]
  if (!a || !b || b.breakBefore) return i
  const span = b.distanceM - a.distanceM
  return span > 0 ? i + Math.min(1, Math.max(0, (distanceM - a.distanceM) / span)) : i
}
