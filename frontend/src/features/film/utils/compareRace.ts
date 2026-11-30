/**
 * Racing two rides of the same route against each other: a shared race clock, the other ride's
 * position measured along this ride's route, and who leads by how much.
 */
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { haversineMeters } from '@/features/activities/utils/map3d'

import { sampleAtDistance, type FilmSample } from './filmTrack'

export type RaceClockMode = 'moving' | 'elapsed'

/** Below this speed a stretch counts as stopped for the moving clock. */
const STOPPED_KMH = 3
/** A gap between samples longer than this is a pause, whatever the speed. */
const PAUSE_S = 30
/** Points of the other ride farther than this from the route are off it (a detour). */
const OFF_ROUTE_M = 150
/** Hysteresis for a change of leader, in metres. */
const LEAD_CHANGE_M = 25

/**
 * Race seconds at each sample: elapsed time since the start, or moving time (stretches slower than
 * 3 km/h and pauses over 30 s do not count).
 *
 * @returns One value per point, starting at 0; `null` when the track has no timestamps.
 */
export function raceClock(
  points: readonly AlignedTrackPoint[],
  mode: RaceClockMode,
): Float64Array | null {
  if (points.length === 0 || points.some((p) => p.timeS === null)) return null
  const clock = new Float64Array(points.length)
  for (let i = 1; i < points.length; i += 1) {
    const dt = points[i]!.timeS! - points[i - 1]!.timeS!
    if (mode === 'elapsed') {
      clock[i] = clock[i - 1]! + Math.max(0, dt)
      continue
    }
    const dd = points[i]!.distanceM - points[i - 1]!.distanceM
    const kmh = dt > 0 ? (dd / dt) * 3.6 : 0
    clock[i] = clock[i - 1]! + (dt > 0 && dt <= PAUSE_S && kmh >= STOPPED_KMH ? dt : 0)
  }
  return clock
}

/**
 * Where each point of `other` lies along `base`'s route, in metres from its start. The search runs
 * from just behind the last match to well ahead of it, and going backwards costs extra, so a route
 * that passes the same spot twice (an out-and-back) is matched in order. Points off the route keep
 * the last position.
 */
export function projectOnto(
  base: readonly AlignedTrackPoint[],
  other: readonly AlignedTrackPoint[],
): Float64Array {
  const out = new Float64Array(other.length)
  let last = 0
  let lastD = 0
  for (let j = 0; j < other.length; j += 1) {
    const o = other[j]!
    let best = -1
    let bestM = Infinity
    const from = Math.max(0, last - 20)
    const to = Math.min(base.length - 1, last + 400)
    let bestCost = Infinity
    for (let i = from; i <= to; i += 1) {
      const m = haversineMeters(o.lat, o.lng, base[i]!.lat, base[i]!.lng)
      // Going back along the route costs extra, so where the route passes a spot twice the match
      // that keeps moving forward wins.
      const cost = m + Math.max(0, last - i) * 5
      if (cost < bestCost) {
        bestCost = cost
        bestM = m
        best = i
      }
    }
    if (best >= 0 && bestM <= OFF_ROUTE_M) {
      last = best
      lastD = Math.max(lastD, base[best]!.distanceM)
    }
    out[j] = lastD
  }
  return out
}

/** Share of `other`'s points within `withinM` of `base`'s route (a cheap same-route test). */
export function routeOverlap(
  base: readonly [number, number][],
  other: readonly [number, number][],
  withinM = 80,
  samples = 120,
): number {
  if (base.length === 0 || other.length === 0) return 0
  const step = Math.max(1, Math.floor(other.length / samples))
  const baseStep = Math.max(1, Math.floor(base.length / 600))
  let near = 0
  let total = 0
  for (let j = 0; j < other.length; j += step) {
    const [lng, lat] = other[j]!
    total += 1
    for (let i = 0; i < base.length; i += baseStep) {
      if (haversineMeters(lat, lng, base[i]![1], base[i]![0]) <= withinM) {
        near += 1
        break
      }
    }
  }
  return total > 0 ? near / total : 0
}

export interface RaceRider {
  points: readonly AlignedTrackPoint[]
  clock: Float64Array
  /** Distance along the base (first) rider's route at each point. */
  along: Float64Array
  /** Race seconds to the finish. */
  finishS: number
}

function searchClock(clock: Float64Array, t: number): number {
  let lo = 0
  let hi = clock.length - 1
  if (hi <= 0 || t <= clock[0]!) return 0
  if (t >= clock[hi]!) return hi
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (clock[mid]! <= t) lo = mid
    else hi = mid
  }
  return lo
}

/** The rider at race time `t`: own distance, distance along the base route, and telemetry. */
export function riderAt(rider: RaceRider, t: number): { sample: FilmSample; along: number } {
  const i = searchClock(rider.clock, t)
  const j = Math.min(rider.points.length - 1, i + 1)
  const span = rider.clock[j]! - rider.clock[i]!
  const f = span > 0 ? Math.min(1, Math.max(0, (t - rider.clock[i]!) / span)) : 0
  const own =
    rider.points[i]!.distanceM + (rider.points[j]!.distanceM - rider.points[i]!.distanceM) * f
  const along = rider.along[i]! + (rider.along[j]! - rider.along[i]!) * f
  return { sample: sampleAtDistance(rider.points, own), along }
}

/** Race seconds at which the rider first reaches `alongM` on the base route. */
export function clockAtAlong(rider: RaceRider, alongM: number): number {
  const a = rider.along
  if (alongM <= a[0]!) return rider.clock[0]!
  for (let i = 1; i < a.length; i += 1) {
    if (a[i]! >= alongM) {
      const span = a[i]! - a[i - 1]!
      const f = span > 0 ? (alongM - a[i - 1]!) / span : 0
      return rider.clock[i - 1]! + (rider.clock[i]! - rider.clock[i - 1]!) * f
    }
  }
  return rider.finishS
}

export interface RaceGap {
  /** 0 or 1: who is ahead along the route; `null` when level. */
  leader: 0 | 1 | null
  /** Metres between the riders along the route (≥ 0). */
  distanceM: number
  /** Seconds behind the trailing rider is: how much later it reaches where the leader is now. */
  timeS: number
}

/** Who leads at race time `t`, and by how far and how long. */
export function gapAt(riders: readonly [RaceRider, RaceRider], t: number): RaceGap {
  const a = riderAt(riders[0], t).along
  const b = riderAt(riders[1], t).along
  const diff = a - b
  if (Math.abs(diff) < 1) return { leader: null, distanceM: 0, timeS: 0 }
  const leader: 0 | 1 = diff > 0 ? 0 : 1
  const trailing = riders[leader === 0 ? 1 : 0]
  const leadAlong = Math.max(a, b)
  return {
    leader,
    distanceM: Math.abs(diff),
    timeS: Math.max(0, clockAtAlong(trailing, leadAlong) - t),
  }
}

/** Race times at which the lead changes hands (with a 25 m hysteresis so jitter does not count). */
export function leadChanges(
  riders: readonly [RaceRider, RaceRider],
  stepS = 1,
): { t: number; leader: 0 | 1 }[] {
  const end = Math.min(riders[0].finishS, riders[1].finishS)
  const out: { t: number; leader: 0 | 1 }[] = []
  let current: 0 | 1 | null = null
  for (let t = 0; t <= end; t += stepS) {
    const diff = riderAt(riders[0], t).along - riderAt(riders[1], t).along
    if (Math.abs(diff) < LEAD_CHANGE_M) continue
    const leader: 0 | 1 = diff > 0 ? 0 : 1
    if (current !== null && leader !== current) out.push({ t, leader })
    current = leader
  }
  return out
}

/**
 * Sets up the race: both clocks, and the second ride measured along the first one's route.
 *
 * @returns The riders, or `null` when either ride has no timestamps.
 */
export function buildRace(
  base: readonly AlignedTrackPoint[],
  other: readonly AlignedTrackPoint[],
  mode: RaceClockMode,
): [RaceRider, RaceRider] | null {
  const ca = raceClock(base, mode)
  const cb = raceClock(other, mode)
  if (!ca || !cb) return null
  const alongA = Float64Array.from(base.map((p) => p.distanceM))
  const alongB = projectOnto(base, other)
  return [
    { points: base, clock: ca, along: alongA, finishS: ca[ca.length - 1]! },
    { points: other, clock: cb, along: alongB, finishS: cb[cb.length - 1]! },
  ]
}
