import type { FitBoundsOptions, PaddingOptions } from 'maplibre-gl'
import { MercatorCoordinate } from 'maplibre-gl'
import { formatZonedDateTime } from '@/utils/datetime'
import type { HeatmapTrack } from '../types'
import type { HeatmapRenderMode } from './heatmapQuery'

/** Preserve a pick during a filter request. Elevation needs a single visible ride. */
export function reconcileRide(
  id: string | null,
  tracks: readonly Pick<HeatmapTrack, 'id'>[] | undefined,
  mode: HeatmapRenderMode,
) {
  if (!tracks || tracks.some((track) => track.id === id)) return id
  return mode === 'elevation' ? (tracks[0]?.id ?? null) : null
}

/** Use the activity's own calendar day, as on the detail page. */
export function rideDate(ride: Pick<HeatmapTrack, 'startTime' | 'timezone'>, locale: string) {
  return formatZonedDateTime(ride.startTime, ride.timezone, locale, { dateStyle: 'medium' })
}

/** Epoch time used by the 2D filter and the 3D subset. */
export function trackTime(tr: Pick<HeatmapTrack, 'startTime'>): number {
  const ms = tr.startTime ? Date.parse(tr.startTime) : NaN
  return Number.isFinite(ms) ? ms : 0
}

/** Keep the original list identity for the unfiltered heat layer. */
export function tracksUntil<T extends Pick<HeatmapTrack, 'id'>>(
  tracks: T[],
  index: number | null,
  order: ReadonlyMap<string, number>,
) {
  return index === null ? tracks : tracks.filter((t) => (order.get(t.id) ?? -1) <= index)
}

/** Locate the head of the 2D line in the same Mercator distance units as MapLibre line-progress. */
export function replayCursor(points: HeatmapTrack['points']) {
  if (points.length < 2) return null
  const path = points.map((point) => MercatorCoordinate.fromLngLat(point))
  const lengths = [0]
  let total = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!,
      b = path[i]!
    total += Math.hypot(b.x - a.x, b.y - a.y)
    lengths.push(total)
  }
  if (!total) return null
  const at = (fraction: number) => {
    const distance = fraction * total
    let lo = 0,
      hi = path.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1
      if (lengths[mid]! < distance) lo = mid
      else hi = mid
    }
    const t = (distance - lengths[lo]!) / (lengths[hi]! - lengths[lo]! || 1)
    const a = path[lo]!,
      b = path[hi]!
    return new MercatorCoordinate(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t).toLngLat()
  }
  return Object.assign(at, { worldLength: total })
}

/** Project the user's release velocity briefly before snapping to a sheet height. */
export function sheetStop(height: number, velocity: number, stops: readonly number[]) {
  const projected = height + Math.min(1, Math.max(-1, velocity)) * 170
  return stops.reduce(
    (best, value, index) =>
      Math.abs(value - projected) < Math.abs(stops[best]! - projected) ? index : best,
    0,
  )
}

/** MapLibre otherwise adds the stored map padding to the fit padding on every subsequent fit. */
export function frameRides(padding: PaddingOptions, pitch: number): FitBoundsOptions {
  return {
    padding,
    absolutePadding: true,
    maxZoom: 16,
    pitch,
    bearing: 0,
    linear: true,
    duration: 500,
  }
}

/**
 * Locate the closest measured sample on ordered, nonempty profile paths.
 * @param paths - Continuous stretches, in accumulated distance order.
 * @param distance - Requested distance along the ride, in metres.
 * @returns A measured point, preferring the earlier sample at a tie.
 */
export function nearestSample<T extends { distanceM: number }>(
  paths: readonly (readonly T[])[],
  distance: number,
): T | null {
  if (!paths.length) return null
  let lo = 0,
    hi = paths.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const path = paths[mid]!
    if (path[path.length - 1]!.distanceM < distance) lo = mid + 1
    else hi = mid
  }
  const path = paths[lo]!
  const previous = paths[lo - 1]
  lo = 0
  hi = path.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (path[mid]!.distanceM < distance) lo = mid + 1
    else hi = mid
  }
  const left = path[lo - 1] ?? previous?.[previous.length - 1]
  const right = path[lo]!
  return left && distance - left.distanceM <= right.distanceM - distance ? left : right
}
