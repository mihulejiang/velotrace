import { haversineMeters } from '@/features/activities/utils/map3d'
import { placeLabel, type RoutePlace } from '@/features/activities/utils/routePlaces'

import type { FootprintPhoto } from '../types'

/** How the photo gallery groups photos. */
export type PhotoGrouping = 'place' | 'ride' | 'month'

/** One gallery card: photos that share a place, a ride or a month. */
export interface PhotoGroup {
  /** `place:<first photo id>`, `ride:<activity id>` or `month:<YYYY-MM>`; empty key for none. */
  id: string
  kind: PhotoGrouping
  /** In the order given (newest first from the API). */
  photos: FootprintPhoto[]
  /** Mean position, `[lng, lat]`. */
  center: [number, number]
  /** Rides the photos were taken on, the one with the most photos first. */
  activityIds: string[]
  /** Earliest and latest capture time (ISO), when any photo has one. */
  firstTaken: string | null
  lastTaken: string | null
}

/** Photos within this distance of a place's centre belong to it. */
export const PLACE_RADIUS_M = 1500

function takenOf(p: FootprintPhoto): string | null {
  return p.takenLocal ?? p.takenAt
}

function buildGroup(id: string, kind: PhotoGrouping, photos: FootprintPhoto[]): PhotoGroup {
  let lat = 0
  let lng = 0
  let first: string | null = null
  let last: string | null = null
  const rideCounts = new Map<string, number>()
  for (const p of photos) {
    lat += p.latitude
    lng += p.longitude
    const taken = takenOf(p)
    if (taken) {
      if (first === null || taken < first) first = taken
      if (last === null || taken > last) last = taken
    }
    if (p.activityId) rideCounts.set(p.activityId, (rideCounts.get(p.activityId) ?? 0) + 1)
  }
  return {
    id,
    kind,
    photos,
    center: [lng / photos.length, lat / photos.length],
    activityIds: [...rideCounts].sort((a, b) => b[1] - a[1]).map(([rid]) => rid),
    firstTaken: first,
    lastTaken: last,
  }
}

/**
 * Places: each photo joins the first place whose centre is within {@link PLACE_RADIUS_M}, else
 * starts one. Photos are visited oldest first, so a place keeps its id as newer photos arrive.
 */
function groupByPlace(photos: readonly FootprintPhoto[]): PhotoGroup[] {
  const order = new Map(photos.map((p, i) => [p.id, i]))
  const clusters: { seed: string; lat: number; lng: number; photos: FootprintPhoto[] }[] = []
  for (const p of [...photos].reverse()) {
    const near = clusters.find(
      (c) => haversineMeters(c.lat, c.lng, p.latitude, p.longitude) <= PLACE_RADIUS_M,
    )
    if (near) {
      const n = near.photos.length
      near.lat = (near.lat * n + p.latitude) / (n + 1)
      near.lng = (near.lng * n + p.longitude) / (n + 1)
      near.photos.push(p)
    } else {
      clusters.push({ seed: p.id, lat: p.latitude, lng: p.longitude, photos: [p] })
    }
  }
  return clusters
    .map((c) =>
      buildGroup(
        `place:${c.seed}`,
        'place',
        c.photos.sort((a, b) => order.get(a.id)! - order.get(b.id)!),
      ),
    )
    .sort(
      (a, b) =>
        b.photos.length - a.photos.length || (b.lastTaken ?? '').localeCompare(a.lastTaken ?? ''),
    )
}

/** Groups by a key; the empty key (no ride, no time) goes last, the rest latest photo first. */
function groupByKey(
  photos: readonly FootprintPhoto[],
  kind: PhotoGrouping,
  keyOf: (p: FootprintPhoto) => string,
): PhotoGroup[] {
  const buckets = new Map<string, FootprintPhoto[]>()
  for (const p of photos) {
    const key = keyOf(p)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(p)
    else buckets.set(key, [p])
  }
  return [...buckets]
    .map(([key, list]) => buildGroup(`${kind}:${key}`, kind, list))
    .sort((a, b) => {
      const aNone = a.id.endsWith(':')
      const bNone = b.id.endsWith(':')
      if (aNone !== bNone) return aNone ? 1 : -1
      return (b.lastTaken ?? '').localeCompare(a.lastTaken ?? '')
    })
}

/**
 * Groups the gallery's photos into cards.
 *
 * @param photos - Photos, newest first.
 * @param grouping - By place (photos taken close together), by ride, or by month.
 * @returns Cards in display order.
 */
export function groupPhotos(
  photos: readonly FootprintPhoto[],
  grouping: PhotoGrouping,
): PhotoGroup[] {
  if (photos.length === 0) return []
  if (grouping === 'place') return groupByPlace(photos)
  if (grouping === 'ride') return groupByKey(photos, 'ride', (p) => p.activityId ?? '')
  return groupByKey(photos, 'month', (p) => takenOf(p)?.slice(0, 7) ?? '')
}

/**
 * The name of a spot: the nearest point along the ride's route that resolved to a place.
 *
 * @param places - Route points with their place names.
 * @param lat - Latitude of the spot.
 * @param lng - Longitude of the spot.
 * @returns Its label, e.g. `北京市 · 海淀区`, or `null` when no point has a name.
 */
export function nearestPlaceLabel(
  places: readonly RoutePlace[],
  lat: number,
  lng: number,
): string | null {
  let best: string | null = null
  let bestM = Infinity
  for (const p of places) {
    const label = placeLabel(p)
    if (!label) continue
    const m = haversineMeters(lat, lng, p.latitude, p.longitude)
    if (m < bestM) {
      bestM = m
      best = label
    }
  }
  return best
}
