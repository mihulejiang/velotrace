/**
 * Racing two rides of the same route against each other: a shared race clock, the other ride's
 * position measured along this ride's route, and who leads by how much.
 */
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { haversineMeters } from '@/features/activities/utils/map3d'

import { indexAtDistance, prepareFilmTrack, sampleAtDistance, type FilmSample } from './filmTrack'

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
  if (!points.length || points.some((p) => !Number.isFinite(p.timeS))) return null
  const clock = new Float64Array(points.length)
  for (let i = 1; i < points.length; i += 1) {
    const dt = points[i]!.timeS! - points[i - 1]!.timeS!
    if (dt < 0) return null
    if (mode === 'elapsed') {
      clock[i] = clock[i - 1]! + Math.max(0, dt)
      continue
    }
    const dd = points[i]!.distanceM - points[i - 1]!.distanceM
    const kmh = dt > 0 ? (dd / dt) * 3.6 : 0
    clock[i] =
      clock[i - 1]! +
      (!points[i]!.breakBefore && dt > 0 && dt <= PAUSE_S && kmh >= STOPPED_KMH ? dt : 0)
  }
  return clock
}

/**
 * Project each rider position along the course without jumping to a later lap.
 * Expand the search by metres travelled since the last fix, not by GPS point count.
 */
export function projectOnto(
  base: readonly AlignedTrackPoint[],
  other: readonly AlignedTrackPoint[],
): Float64Array {
  const out = new Float64Array(other.length)
  let last = 0
  let lastFix = 0
  for (let i = 1; i < other.length; i++) {
    const p = other[i]!
    if (!p.breakBefore) {
      const ahead = (p.distanceM - lastFix) * 1.5 + OFF_ROUTE_M
      const from = indexAtDistance(base, last)
      const to = indexAtDistance(base, last + ahead) + 1
      const position = nearestAlong(
        base,
        other[i - 1]!,
        p,
        1,
        OFF_ROUTE_M,
        [last, last + ahead],
        from,
        to,
      )
      if (position !== null) {
        last = position
        lastFix = p.distanceM
      }
    }
    out[i] = last
  }
  return out
}

type RoutePoint = Pick<AlignedTrackPoint, 'lng' | 'lat' | 'distanceM' | 'breakBefore'>
type Route = readonly RoutePoint[]
type Interval = [number, number]

interface RouteMatch {
  score: number
  partial: boolean
  ranges: [Interval, Interval]
}

const MATCH_M = 80
const ENDPOINT_M = 150
const MATCH_SAMPLES = 120
const MIN_PARTIAL = 0.3
const lengthOf = (route: Route) => route.at(-1)?.distanceM ?? 0
const separation = (a: RoutePoint, b: RoutePoint) => haversineMeters(a.lat, a.lng, b.lat, b.lng)

/** Restore cumulative distance on ordered candidate samples, excluding GPS breaks. */
export function comparisonTrack(
  points: readonly [number, number][],
  distance?: number,
  breaks: readonly number[] = [],
): Route {
  const starts = new Set(breaks)
  let distanceM = 0
  const route = points.map(([lng, lat], i) => {
    const breakBefore = starts.has(i)
    if (i > 0 && !breakBefore) {
      const [x, y] = points[i - 1]!
      distanceM += haversineMeters(y, x, lat, lng)
    }
    return { lng, lat, distanceM, breakBefore }
  })
  if (distance && distanceM > 0) {
    for (const point of route) point.distanceM *= distance / distanceM
  }
  return route
}

/**
 * Project a point onto the nearest same-direction segment. Measuring to the segment
 * (not just its vertices) keeps long rides comparable even after downsampling.
 */
function nearestAlong(
  target: Route,
  from: RoutePoint,
  to: RoutePoint,
  fraction: number,
  withinM: number,
  progress: Interval | undefined,
  start = 0,
  end = target.length - 1,
): number | null {
  const lng = from.lng + (to.lng - from.lng) * fraction
  const lat = from.lat + (to.lat - from.lat) * fraction
  const yScale = 111195
  const xScale = yScale * Math.cos((lat * Math.PI) / 180)
  const ux = (to.lng - from.lng) * xScale
  const uy = (to.lat - from.lat) * yScale
  let closest = withinM ** 2
  let opposing = Infinity
  let along = null
  for (let i = start + 1; i <= end && i < target.length; i++) {
    const a = target[i - 1]!
    const b = target[i]!
    if (b.breakBefore) continue
    const dx = (b.lng - a.lng) * xScale
    const dy = (b.lat - a.lat) * yScale
    const heading = dx * ux + dy * uy
    if (heading === 0) continue
    const x = (lng - a.lng) * xScale
    const y = (lat - a.lat) * yScale
    if (Math.abs(x) > Math.abs(dx) + withinM || Math.abs(y) > Math.abs(dy) + withinM) continue
    const t = Math.max(0, Math.min(1, (dx * x + dy * y) / (dx * dx + dy * dy)))
    const error = (x - dx * t) ** 2 + (y - dy * t) ** 2
    if (heading < 0) {
      opposing = Math.min(opposing, error)
      continue
    }
    if (error >= closest) continue
    const projected = a.distanceM + (b.distanceM - a.distanceM) * t
    if (progress && (projected < progress[0] || projected > progress[1])) continue
    closest = error
    along = projected
  }
  // On a narrow loop the parallel return leg can also lie within the search
  // radius. Prefer a clearly closer opposing leg over that false match.
  return Math.sqrt(opposing) + 3 < Math.sqrt(closest) ? null : along
}

/** Count equal lengths, in order, and retain the longest continuous matched interval. */
function overlap(target: Route, source: Route) {
  const step = lengthOf(source) / MATCH_SAMPLES
  const nearStart = separation(target[0]!, source[0]!) <= ENDPOINT_M
  let lastFix = 0
  let matched = 0
  let previous = -Infinity
  let run = 0
  let longest = 0
  let start = 0
  let interval: Interval = [0, 0]
  let sourceInterval: Interval = [0, 0]
  let j = 1
  for (let i = 0; i <= MATCH_SAMPLES; i++) {
    const distance = step * i
    while (
      j < source.length - 1 &&
      (source[j]!.distanceM < distance || source[j]!.distanceM === source[j - 1]!.distanceM)
    )
      j++
    const a = source[j - 1]!
    const b = source[j]!
    const span = b.distanceM - a.distanceM
    // A later lap may be physically closer to the first lap than to its own GPS samples.
    // Gate same-direction fixes by actual travel, retaining opposing legs for the direction check.
    const progress: Interval | undefined =
      Number.isFinite(previous) || nearStart
        ? [previous - MATCH_M, Math.max(0, previous) + (distance - lastFix) * 1.5 + ENDPOINT_M]
        : undefined
    const along =
      span > 0 && !b.breakBefore
        ? nearestAlong(target, a, b, (distance - a.distanceM) / span, MATCH_M, progress)
        : null
    if (along === null) {
      run = 0
      continue
    }
    if (!run) start = along
    if (along > previous) {
      matched++
      previous = along
      lastFix = distance
    }
    run++
    if (run > longest) {
      longest = run
      interval = [start, along]
      sourceInterval = [step * (i - run + 1), distance]
    }
  }
  return { score: matched / (MATCH_SAMPLES + 1), interval, sourceInterval }
}

function comparableLengths(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.min(a, b) * 0.05
}

/** Validate sampled candidates and, independently, the original tracks of a selected pair. */
export function compareRoutes(a: Route, b: Route): RouteMatch | null {
  const da = lengthOf(a)
  const db = lengthOf(b)
  const disconnected = (route: Route) =>
    route.some((p, i) => i > 0 && p.breakBefore && separation(p, route[i - 1]!) > ENDPOINT_M)
  if (!(da > 0 && db > 0) || disconnected(a) || disconnected(b)) return null
  const ab = overlap(a, b)
  if (ab.score < MIN_PARTIAL) return null
  const ba = overlap(b, a)
  const score = Math.min(ab.score, ba.score)
  if (score < MIN_PARTIAL) return null
  if (
    score >= 0.9 &&
    comparableLengths(da, db) &&
    separation(a[0]!, b[0]!) <= ENDPOINT_M &&
    separation(a.at(-1)!, b.at(-1)!) <= ENDPOINT_M
  ) {
    return {
      score,
      partial: false,
      ranges: [
        [0, da],
        [0, db],
      ],
    }
  }
  // A partial circuit can visit the same boundary twice. Without unique endpoints
  // we cannot tell which visit should start or stop either clock.
  if ([a, b].some((route) => separation(route[0]!, route.at(-1)!) <= ENDPOINT_M)) return null
  // Both projections must identify the same boundaries. Similar-length runs
  // at different places (e.g. before and after a detour) are not a shared clock.
  const agree = (region: Interval, reverse: Interval, total: number) =>
    region.every((edge, i) => Math.abs(edge - reverse[i]!) <= MATCH_M + total / MATCH_SAMPLES)
  if (!agree(ab.interval, ba.sourceInterval, da) || !agree(ba.interval, ab.sourceInterval, db))
    return null
  const commonA = ab.interval[1] - ab.interval[0]
  const commonB = ba.interval[1] - ba.interval[0]
  if (Math.min(commonA / da, commonB / db) < MIN_PARTIAL || !comparableLengths(commonA, commonB))
    return null
  return { score, partial: true, ranges: [ab.interval, ba.interval] }
}

/** Detect stops before clipping. A long pause can look like movement once sliced. */
function timedCourse(points: readonly AlignedTrackPoint[], mode: RaceClockMode, range?: Interval) {
  const clock = raceClock(points, mode)
  if (!clock) return null
  if (!range) return { points, clock }

  // Interpolate the selected clock at both boundaries before resetting time and distance.
  const [start, end] = range
  const offset = indexAtDistance(points, start)
  const timed = points.slice(offset, indexAtDistance(points, end) + 2).map((p, i) => ({
    ...p,
    timeS: clock[offset + i]!,
  }))
  const boundary = (distance: number) => ({
    ...timed[indexAtDistance(timed, distance)]!,
    ...sampleAtDistance(timed, distance),
    breakBefore: false,
  })
  const first = boundary(start)
  const middle = timed.filter((p) => p.distanceM > start && p.distanceM < end)
  const section = [first, ...middle, boundary(end)].map((p) => ({
    ...p,
    distanceM: p.distanceM - start,
    timeS: p.timeS! - first.timeS!,
  }))
  return { points: section, clock: Float64Array.from(section, (p) => p.timeS!) }
}

export interface RaceRider {
  /** Smoothed drawing samples, with stationary duplicates removed. */
  points: readonly AlignedTrackPoint[]
  /** Distance at each clock tick, retaining stops even when the map draws a single fix. */
  distance: Float64Array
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
  const j = Math.min(rider.clock.length - 1, i + 1)
  const span = rider.clock[j]! - rider.clock[i]!
  const f = span > 0 ? Math.min(1, Math.max(0, (t - rider.clock[i]!) / span)) : 0
  const own = rider.distance[i]! + (rider.distance[j]! - rider.distance[i]!) * f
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
 * @returns Matched riders, or `null` without a reliable shared course and both clocks.
 */
export function buildRace(
  base: readonly AlignedTrackPoint[],
  other: readonly AlignedTrackPoint[],
  mode: RaceClockMode,
  match = compareRoutes(base, other),
): [RaceRider, RaceRider] | null {
  if (!match) return null
  const a = timedCourse(base, mode, match.partial ? match.ranges[0] : undefined)
  const b = timedCourse(other, mode, match.partial ? match.ranges[1] : undefined)
  if (!a || !b || !(a.clock.at(-1)! > 0 && b.clock.at(-1)! > 0)) return null
  const alongA = Float64Array.from(a.points, (p) => p.distanceM)
  const alongB = projectOnto(a.points, b.points)
  alongB[alongB.length - 1] = lengthOf(a.points)
  return [
    {
      points: prepareFilmTrack(a.points),
      distance: alongA,
      clock: a.clock,
      along: alongA,
      finishS: a.clock.at(-1)!,
    },
    {
      points: prepareFilmTrack(b.points),
      distance: Float64Array.from(b.points, (p) => p.distanceM),
      clock: b.clock,
      along: alongB,
      finishS: b.clock.at(-1)!,
    },
  ]
}
