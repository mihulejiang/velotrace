import type { FitBoundsOptions, PaddingOptions } from 'maplibre-gl'
import { MercatorCoordinate } from 'maplibre-gl'
import { haversineMeters } from '@/features/activities/utils/map3d'
import { splitTrackLines } from '@/features/activities/utils/trackTelemetry'
import { toLocalDateString } from '@/local/compute/metrics'
import { formatMediumDate } from '@/utils/datetime'
import type { HeatmapTrack } from '../types'
import type { HeatmapRenderMode } from './heatmapQuery'

/** Preserve a pick during a filter request. Elevation needs a single visible ride. */
export function reconcileRide(
  id: string | null,
  tracks: readonly Pick<HeatmapTrack, 'id'>[] | undefined,
  mode: HeatmapRenderMode,
) {
  if (!tracks || tracks.some((track) => track.id === id)) return id
  return mode === 'elevation' && tracks.length === 1 ? tracks[0]!.id : null
}

/** Use the activity's own calendar day, as on the detail page. */
export function rideDay(ride: Pick<HeatmapTrack, 'startTime' | 'timezone'>) {
  return ride.startTime && Number.isFinite(Date.parse(ride.startTime))
    ? toLocalDateString(ride.startTime, ride.timezone ?? 'UTC')
    : null
}

/** Use the same day for the label and the training destination. */
export function rideDate(ride: Pick<HeatmapTrack, 'startTime' | 'timezone'>, locale: string) {
  const day = rideDay(ride)
  return day ? formatMediumDate(day, locale, 'UTC') : ''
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

/** MapLibre measures line-progress in Mercator units and restarts it for each continuous line. */
export function replayCursor(points: HeatmapTrack['points'], breaks: readonly number[] = []) {
  let total = 0
  const runs = splitTrackLines(points, breaks)
    .map((coordinates, segment) => {
      const path = coordinates.map((point) => MercatorCoordinate.fromLngLat(point))
      const start = total
      const lengths = [start]
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1]!,
          b = path[i]!
        total += Math.hypot(b.x - a.x, b.y - a.y)
        lengths.push(total)
      }
      return { start, end: total, segment, coordinates, path, lengths }
    })
    .filter((run) => run.end > run.start)
  if (!total) return null

  return (fraction: number) => {
    const distance = fraction * total
    let first = 0,
      last = runs.length - 1
    while (first < last) {
      const mid = (first + last) >>> 1
      if (runs[mid]!.end < distance) first = mid + 1
      else last = mid
    }
    const { start, end, segment, coordinates, path, lengths } = runs[first]!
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
    const point = new MercatorCoordinate(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t).toLngLat()
    return {
      point,
      segment,
      coordinates,
      worldLength: end - start,
      progress: (distance - start) / (end - start),
    }
  }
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

/**
 * Find a geographically isolated majority for the initial camera fit.
 * @param tracks - All rides, in display order.
 * @returns The local rides in display order, or the original list when uncertain.
 */
export function primaryRegion<T extends Pick<HeatmapTrack, 'points'>>(
  tracks: readonly T[],
): readonly T[] {
  if (tracks.length < 6) return tracks
  // One sample per ride keeps the centre independent of GPS density and route length.
  const samples: [number, number][] = []
  for (const { points } of tracks) {
    const point = points[points.length >> 1]
    if (!point) return tracks
    samples.push(point)
  }
  const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!
  const lng = median(samples.map((p) => p[0]))
  const lat = median(samples.map((p) => p[1]))
  const distances = samples.map(([x, y]) => haversineMeters(lat, lng, y, x))
  const radii = [...distances].sort((a, b) => a - b)
  // A regional gap must be large both in metres and relative to the area already in view.
  for (let i = Math.ceil(tracks.length * 0.6); i < tracks.length; i++) {
    const inner = radii[i - 1]!
    const outer = radii[i]!
    if (outer - inner >= 100_000 && outer >= 2.5 * inner) {
      return tracks.filter((_, index) => distances[index]! <= inner)
    }
  }
  return tracks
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
