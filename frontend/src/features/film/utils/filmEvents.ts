import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { haversineMeters } from '@/features/activities/utils/map3d'

import { routeLength, sampleAtRideTime } from './filmTrack'

/** A geotagged photo that can appear in the film. */
export interface FilmPhoto {
  id: string
  lat: number
  lng: number
  url: string
  thumbUrl: string
  /** Capture instant (ISO, UTC) when known. */
  takenAt: string | null
}

export type FilmEventKind =
  'photo' | 'clip' | 'climb' | 'summit' | 'maxSpeed' | 'maxPower' | 'maxHr'

/** A moment worth showing: where it happens on the route, and what to say about it. */
export interface FilmEvent {
  id: string
  kind: FilmEventKind
  /** Distance from the start where the moment is shown, in metres. */
  distanceM: number
  /** Headline value: km/h, W, bpm, metres of elevation, or climb gain in metres. */
  value: number | null
  /** Climbs only: where the climb starts and its length, gain and average gradient. */
  climb?: { startM: number; lengthM: number; gainM: number; avgGradePct: number }
  photo?: FilmPhoto
  /** Clips only: which file, where the excerpt starts in it, and the ride time there. */
  clip?: { clipId: string; inS: number; rideTimeS: number }
}

/**
 * The activity's own recorded maxima. When given, a peak card shows this value (so it matches the
 * activity summary and the film's outro) and the track only says where the peak happened.
 */
export interface PeakMaxima {
  maxSpeedKmh?: number | null
  maxPower?: number | null
  maxHr?: number | null
}

/** Climbs smaller than these are not worth a card. */
const MIN_CLIMB_GAIN_M = 40
const MIN_CLIMB_LENGTH_M = 400
const MIN_CLIMB_GRADE_PCT = 3
/** A summit card needs the route to span at least this much elevation. */
const MIN_SUMMIT_RELIEF_M = 50
/** Speeds above this are GPS glitches on a bike. */
const MAX_PLAUSIBLE_SPEED_KMH = 110
/** A photo farther than this from its time-matched position is placed by position instead. */
const PHOTO_TIME_MATCH_M = 300

/**
 * Finds the climbs along a route from its elevation: a climb starts where the road begins to rise
 * and ends at its high point, once the road has dropped back by 10 m (or a fifth of the gain) or
 * stayed below that high point for 1.5 km.
 *
 * @param points - Prepared track with non-decreasing distance.
 * @returns Climbs in route order.
 */
export function detectClimbs(
  points: readonly AlignedTrackPoint[],
): { startIdx: number; topIdx: number; gainM: number; lengthM: number; avgGradePct: number }[] {
  const ele = points.map((p) => p.elevationM)
  if (ele.filter((e) => e !== null).length < 3) return []
  const result: ReturnType<typeof detectClimbs> = []
  let lowIdx = -1
  let highIdx = -1
  let climbing = false

  const close = () => {
    const low = ele[lowIdx]!
    // Start where the road actually leaves the low point, not at the far end of the flat before it.
    let start = lowIdx
    for (let j = lowIdx; j <= highIdx; j += 1) {
      if ((ele[j] ?? Infinity) <= low + 1.5) start = j
    }
    const gainM = ele[highIdx]! - ele[start]!
    const lengthM = points[highIdx]!.distanceM - points[start]!.distanceM
    const avgGradePct = lengthM > 0 ? (gainM / lengthM) * 100 : 0
    if (
      gainM >= MIN_CLIMB_GAIN_M &&
      lengthM >= MIN_CLIMB_LENGTH_M &&
      avgGradePct >= MIN_CLIMB_GRADE_PCT
    ) {
      result.push({ startIdx: start, topIdx: highIdx, gainM, lengthM, avgGradePct })
    }
  }

  for (let i = 0; i < points.length; i += 1) {
    if (points[i]!.breakBefore) {
      if (climbing) close()
      climbing = false
      lowIdx = -1
    }
    const e = ele[i]
    if (e === null || e === undefined) continue
    if (lowIdx < 0) {
      lowIdx = i
      continue
    }
    if (!climbing) {
      if (e < ele[lowIdx]!) lowIdx = i
      else if (e - ele[lowIdx]! >= 15) {
        climbing = true
        highIdx = i
      }
      continue
    }
    if (e > ele[highIdx]!) {
      highIdx = i
      continue
    }
    const gain = ele[highIdx]! - ele[lowIdx]!
    const drop = ele[highIdx]! - e
    if (
      drop > Math.max(10, gain * 0.2) ||
      points[i]!.distanceM - points[highIdx]!.distanceM > 1500
    ) {
      close()
      climbing = false
      lowIdx = i
    }
  }
  if (climbing) close()
  return result
}

function argMax(
  points: readonly AlignedTrackPoint[],
  pick: (p: AlignedTrackPoint) => number | null,
  from: number,
  to: number,
): number | null {
  let best: number | null = null
  let bestVal = -Infinity
  for (let i = from; i <= to; i += 1) {
    const v = pick(points[i]!)
    if (v !== null && v > bestVal) {
      bestVal = v
      best = i
    }
  }
  return best
}

/**
 * Where along the route a photo was taken: by capture time when the track has timestamps and the
 * time-matched position is near the photo, otherwise the closest point to the photo.
 *
 * @param points - Prepared track.
 * @param photo - The photo.
 * @param rideStartMs - Epoch ms of the first track sample, when known.
 * @returns Distance from the start in metres.
 */
export function photoDistance(
  points: readonly AlignedTrackPoint[],
  photo: FilmPhoto,
  rideStartMs: number | null,
): number {
  const takenMs = photo.takenAt ? Date.parse(photo.takenAt) : NaN
  if (rideStartMs !== null && Number.isFinite(takenMs) && points[0]?.timeS !== null) {
    const t = (takenMs - rideStartMs) / 1000
    const sample = sampleAtRideTime(points, t)
    if (
      sample &&
      sample.timeS !== null &&
      Math.abs(sample.timeS - t) <= 0.001 &&
      haversineMeters(sample.lat, sample.lng, photo.lat, photo.lng) <= PHOTO_TIME_MATCH_M
    ) {
      return sample.distanceM
    }
  }
  let nearest = points[0]!
  let nearestM = Infinity
  for (const p of points) {
    const d = haversineMeters(p.lat, p.lng, photo.lat, photo.lng)
    if (d < nearestM) {
      nearestM = d
      nearest = p
    }
  }
  return nearest.distanceM
}

/**
 * Detects the film's candidate moments: photos, the two biggest climbs, the summit, and the top
 * speed, power and heart rate. Peaks in the first and last 2 % of the route are ignored, since
 * they are usually GPS settling or stopping at the door. A peak's value is the activity's recorded
 * maximum when one is given; otherwise the track's.
 *
 * @param points - Prepared track with non-decreasing distance.
 * @param photos - Photos taken during the ride.
 * @param rideStartMs - Epoch ms of the first track sample, for matching photos by time.
 * @param maxima - The activity's recorded maxima, shown on the peak cards.
 * @returns Events sorted by distance.
 */
export function detectFilmEvents(
  points: readonly AlignedTrackPoint[],
  photos: readonly FilmPhoto[],
  rideStartMs: number | null,
  maxima: PeakMaxima = {},
): FilmEvent[] {
  if (points.length < 2) return []
  const total = routeLength(points)
  const events: FilmEvent[] = []

  for (const photo of photos) {
    events.push({
      id: `photo-${photo.id}`,
      kind: 'photo',
      distanceM: photoDistance(points, photo, rideStartMs),
      value: null,
      photo,
    })
  }

  const climbs = detectClimbs(points)
    .sort((a, b) => b.gainM - a.gainM)
    .slice(0, 2)
  for (const c of climbs) {
    const start = points[c.startIdx]!
    // Show the card a third of the way up, while the rider is on the climb.
    events.push({
      id: `climb-${c.startIdx}`,
      kind: 'climb',
      distanceM: start.distanceM + c.lengthM / 3,
      value: c.gainM,
      climb: {
        startM: start.distanceM,
        lengthM: c.lengthM,
        gainM: c.gainM,
        avgGradePct: c.avgGradePct,
      },
    })
  }

  let lowest = Infinity
  let highest = -Infinity
  let top = 0
  for (const [i, point] of points.entries()) {
    if (point.elevationM === null) continue
    lowest = Math.min(lowest, point.elevationM)
    if (point.elevationM > highest) {
      highest = point.elevationM
      top = i
    }
  }
  if (highest - lowest >= MIN_SUMMIT_RELIEF_M) {
    events.push({
      id: `summit-${top}`,
      kind: 'summit',
      distanceM: points[top]!.distanceM,
      value: highest,
    })
  }

  const edge = total * 0.02
  let from = 0
  while (from < points.length - 1 && points[from]!.distanceM < edge) from += 1
  let to = points.length - 1
  while (to >= from && points[to]!.distanceM > total - edge) to -= 1
  const peaks: Array<[FilmEventKind, (p: AlignedTrackPoint) => number | null]> = [
    [
      'maxSpeed',
      (p) => (p.speedKmh !== null && p.speedKmh <= MAX_PLAUSIBLE_SPEED_KMH ? p.speedKmh : null),
    ],
    ['maxPower', (p) => p.power],
    ['maxHr', (p) => p.hr],
  ]
  for (const [kind, pick] of peaks) {
    const idx = argMax(points, pick, from, to)
    if (idx === null) continue
    // A peak in the discarded margin has no valid interior location.
    const sampled = pick(points[idx]!)!
    if (points.some((p, i) => (i < from || i > to) && (pick(p) ?? 0) > sampled)) continue
    const recorded =
      kind === 'maxSpeed'
        ? maxima.maxSpeedKmh
        : kind === 'maxPower'
          ? maxima.maxPower
          : maxima.maxHr
    const value = recorded ?? sampled
    if (value <= 0 || (kind === 'maxSpeed' && value > MAX_PLAUSIBLE_SPEED_KMH)) continue
    events.push({ id: `${kind}-${idx}`, kind, distanceM: points[idx]!.distanceM, value })
  }

  return events.sort((a, b) => a.distanceM - b.distanceM)
}
