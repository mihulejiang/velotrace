import type { ExpressionSpecification } from 'maplibre-gl'

import type { AlignedTrackPoint } from './trackTelemetry'

/** Playback speeds as multiples of the ride's real time (60× plays an hour in a minute). */
export const PLAYBACK_SPEEDS = [30, 60, 120, 300, 600] as const

/** Share of the route the fading tail covers, and its cap in metres. */
const TAIL_SHARE = 0.25
const TAIL_MAX_M = 3000

/**
 * Fractional track index at a moment of the ride, interpolated between the samples around it.
 *
 * @param points - Aligned track points carrying `timeS`.
 * @param t - Seconds since the start of the ride.
 * @returns A fractional index, clamped to the track; `null` when the track has no timestamps.
 */
export function indexAtTime(points: readonly AlignedTrackPoint[], t: number): number | null {
  const last = points.length - 1
  if (last < 0 || points[0]!.timeS === null || points[last]!.timeS === null) return null
  if (t <= points[0]!.timeS!) return 0
  if (t >= points[last]!.timeS!) return last
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if ((points[mid]!.timeS ?? 0) <= t) lo = mid
    else hi = mid
  }
  if (points[hi]!.breakBefore) return lo
  const t0 = points[lo]!.timeS ?? 0
  const t1 = points[hi]!.timeS ?? t0
  return t1 > t0 ? lo + (t - t0) / (t1 - t0) : lo
}

/**
 * A `line-gradient` that draws a tail behind the playback position: transparent before it, rising
 * to full colour at the position, and nothing ahead. Stops stay strictly increasing at the ends.
 *
 * @param progress - Position along the route as a share of its length (0–1).
 * @param totalM - Route length in metres, to size the tail.
 * @param rgb - Tail colour as `r,g,b`.
 * @returns The gradient expression.
 */
export function trailGradient(
  progress: number,
  totalM: number,
  rgb: string,
): ExpressionSpecification {
  const p = Math.min(1, Math.max(0, progress))
  const tail = Math.min(TAIL_SHARE, totalM > 0 ? TAIL_MAX_M / totalM : TAIL_SHARE)
  const clear = `rgba(${rgb},0)`
  const eps = 1e-6
  if (p <= eps) {
    return ['interpolate', ['linear'], ['line-progress'], 0, clear, 1, clear]
  }
  const start = Math.max(0, p - tail)
  const stops: (number | string)[] = []
  if (start > 0) stops.push(0, clear)
  stops.push(start, start === 0 ? `rgba(${rgb},${(1 - p / tail).toFixed(3)})` : clear)
  stops.push(Math.max(start + eps, p), `rgba(${rgb},1)`)
  if (p < 1 - eps) stops.push(Math.min(1, p + eps), clear)
  if (p + eps < 1) stops.push(1, clear)
  return ['interpolate', ['linear'], ['line-progress'], ...stops] as ExpressionSpecification
}
