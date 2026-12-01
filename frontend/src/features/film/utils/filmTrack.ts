import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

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
 * Prepares a track for the film: drops samples that do not move forward (so distance is strictly
 * increasing and can be searched), and smooths speed, heart rate, power and cadence with a
 * centred moving average over `window` samples on each side.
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
    if (!last || p.distanceM > last.distanceM) kept.push({ ...p })
  }
  for (const field of SMOOTHED_FIELDS) {
    const raw = kept.map((p) => p[field])
    for (let i = 0; i < kept.length; i += 1) {
      if (raw[i] === null) continue
      let sum = 0
      let n = 0
      for (let j = Math.max(0, i - window); j <= Math.min(kept.length - 1, i + window); j += 1) {
        const v = raw[j]
        if (v !== null && v !== undefined) {
          sum += v
          n += 1
        }
      }
      kept[i]![field] = n > 0 ? sum / n : null
    }
  }
  return kept
}

/** Index of the last sample at or before `distanceM` (binary search on strictly increasing distance). */
export function indexAtDistance(points: readonly AlignedTrackPoint[], distanceM: number): number {
  let lo = 0
  let hi = points.length - 1
  if (hi <= 0 || distanceM <= points[0]!.distanceM) return 0
  if (distanceM >= points[hi]!.distanceM) return hi
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid]!.distanceM <= distanceM) lo = mid
    else hi = mid
  }
  return lo
}

function lerpNullable(a: number | null, b: number | null, f: number): number | null {
  if (a === null) return b === null ? null : b
  if (b === null) return a
  return a + (b - a) * f
}

/**
 * Reads position and telemetry at a distance along the route.
 *
 * @param points - Prepared track (strictly increasing distance), at least one point.
 * @param distanceM - Distance from the start, clamped to the route.
 * @returns The interpolated sample.
 */
export function sampleAtDistance(
  points: readonly AlignedTrackPoint[],
  distanceM: number,
): FilmSample {
  const i = indexAtDistance(points, distanceM)
  const a = points[i]!
  const b = points[Math.min(points.length - 1, i + 1)]!
  const span = b.distanceM - a.distanceM
  const f = span > 0 ? Math.min(1, Math.max(0, (distanceM - a.distanceM) / span)) : 0
  return {
    lng: a.lng + (b.lng - a.lng) * f,
    lat: a.lat + (b.lat - a.lat) * f,
    distanceM: a.distanceM + span * f,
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
  if (!a || !b) return i
  const span = b.distanceM - a.distanceM
  return span > 0 ? i + Math.min(1, Math.max(0, (distanceM - a.distanceM) / span)) : i
}
