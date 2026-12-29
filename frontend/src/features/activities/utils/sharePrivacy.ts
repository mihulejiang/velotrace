import type { HeatmapTrack } from '@/features/heatmap/types'
import type { Activity, ActivityStream } from '../types'
import { haversineMeters } from './map3d'
import { streamMetricVisibility } from './privacy'
import { withVisibleMetrics } from './trackSegment'
import { buildAlignedTrack, type AlignedTrackPoint } from './trackTelemetry'

export const SHARE_RADIUS_KEY = 'velotrace.shareRadius'
export const SHARE_RADII = [0, 200, 500, 1000] as const

/** Reads the device's minimum mask, retaining endpoint protection when storage is blocked. */
export function shareRadiusPreference() {
  try {
    const value = Number(localStorage.getItem(SHARE_RADIUS_KEY))
    return { radius: SHARE_RADII.find((r) => r === value) ?? 0, radiusUnavailable: false }
  } catch {
    return { radius: Math.max(...SHARE_RADII), radiusUnavailable: true }
  }
}

/** Sharing is local to this browser or phone. Never apply this preference to the source ride. */
export function shareRadius(): number {
  return shareRadiusPreference().radius
}

/** Use a separate copy for templates, automatic titles and filenames. */
export function shareActivity(ride: Activity, radius = shareRadius()): Activity {
  const p = ride.privacy
  const hiddenPlace = p.hideLocation || radius > 0
  return {
    ...ride,
    privateNotes: null,
    description: null,
    mapThumbnailUrl: null,
    media: [],
    ...(p.hideStartTime || hiddenPlace ? { name: '' } : {}),
    ...(p.hideStartTime ? { startTime: null } : {}),
    ...(hiddenPlace ? { city: null, town: null, country: null } : {}),
    ...(p.hideHr ? { averageHr: null, maxHr: null } : {}),
    ...(p.hidePower ? { averagePower: null, maxPower: null, normalizedPower: null } : {}),
    ...(p.hideElevation ? { elevationGain: null, elevationLoss: null } : {}),
    ...(p.hideCadence ? { averageCadence: null, maxCadence: null } : {}),
    ...(p.hideSpeed ? { averageSpeed: null, maxSpeed: null } : {}),
    ...(p.hidePace ? { pace: null } : {}),
  }
}

type Point = [number, number]
type Route = { points: Point[]; breaks?: number[] }

/** Includes return visits to either end of a ride, even in the middle of a loop. */
export function insideProtectedArea(
  points: Point[],
  lng: number,
  lat: number,
  radius: number,
): boolean {
  if (!radius || !points.length) return false
  const first = points[0]!,
    last = points[points.length - 1]!
  return (
    haversineMeters(lat, lng, first[1], first[0]) <= radius ||
    haversineMeters(lat, lng, last[1], last[0]) <= radius
  )
}

/** A sparse or simplified line can enter a protected circle without a sample inside it. */
function crossesCircle(a: Point, b: Point, center: Point, radius: number): boolean {
  const length = haversineMeters(a[1], a[0], b[1], b[0])
  if (!length) return false
  const start = haversineMeters(a[1], a[0], center[1], center[0])
  if (start > length + radius) return false
  const end = haversineMeters(b[1], b[0], center[1], center[0])
  const along = (start * start + length * length - end * end) / (2 * length)
  return along > 0 && along < length && start * start - along * along <= radius * radius
}

function visibleIndices(route: Route, radius: number, anchors = route.points) {
  const points = route.points
  const gaps = new Set(route.breaks)
  const keep: number[] = []
  const breaks: number[] = []
  for (const [i, [lng, lat]] of route.points.entries()) {
    if (insideProtectedArea(anchors, lng, lat, radius)) continue
    if (
      keep.length &&
      (gaps.has(i) ||
        keep.at(-1)! !== i - 1 ||
        crossesCircle(points[i - 1]!, points[i]!, anchors[0]!, radius) ||
        crossesCircle(points[i - 1]!, points[i]!, anchors.at(-1)!, radius))
    )
      breaks.push(keep.length)
    keep.push(i)
  }
  return { keep, breaks }
}

/** Mask a history track without connecting the two sides of a hidden area. */
export function maskRoute(route: Route, radius: number) {
  if (!radius) return route
  const { keep, breaks } = visibleIndices(route, radius)
  return { points: keep.map((i) => route.points[i]!), breaks }
}

/** Keep the private date only for grouping. The recap omits all calendar labels if any selected date is hidden. */
export function shareHistoryTrack(track: HeatmapTrack, radius: number): HeatmapTrack | null {
  const hidden = track.hiddenFields ?? []
  if (hidden.includes('hide_map')) return null
  const route = maskRoute(track, radius)
  if (route.points.length < 2) return null
  return {
    ...track,
    ...route,
    name:
      radius || hidden.includes('hide_location') || hidden.includes('hide_start_time')
        ? ''
        : track.name,
    elevationGain: hidden.includes('hide_elevation') ? null : track.elevationGain,
    averageSpeed: hidden.includes('hide_speed') ? null : track.averageSpeed,
    averageHr: hidden.includes('hide_hr') ? null : track.averageHr,
    averagePower: hidden.includes('hide_power') ? null : track.averagePower,
  }
}

/** One public track for both the preview and every output format. */
export function shareTrack(
  ride: Activity,
  streams: readonly ActivityStream[],
): AlignedTrackPoint[] {
  if (ride.privacy.hideMap) return []
  const track = withVisibleMetrics(
    buildAlignedTrack(streams, ride),
    streamMetricVisibility(ride, null),
  )
  return maskSharedPoints(track, shareRadius())
}

/** Mask the original endpoints even when the user shares only part of a loop. */
export function maskSharedPoints(track: AlignedTrackPoint[], radius: number, full = track) {
  if (!radius || !track.length) return track
  const { keep, breaks } = visibleIndices(
    {
      points: track.map((p) => [p.lng, p.lat]),
      breaks: track.flatMap((p, i) => (p.breakBefore ? [i] : [])),
    },
    radius,
    [full[0]!, full.at(-1)!].map((p): Point => [p.lng, p.lat]),
  )
  const gaps = new Set(breaks)
  let distanceM = 0
  return keep.map((i, index) => {
    const p = track[i]!
    const breakBefore = gaps.has(index)
    if (index && !breakBefore) distanceM += Math.max(0, p.distanceM - track[i - 1]!.distanceM)
    return { ...p, index, originalIndex: p.originalIndex ?? i, distanceM, breakBefore }
  })
}
