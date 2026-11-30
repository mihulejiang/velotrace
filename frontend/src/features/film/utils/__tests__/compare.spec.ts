import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { buildCompareFrames, buildCompareScript, raceTimeAt } from '../compareFilm'
import {
  buildRace,
  clockAtAlong,
  gapAt,
  leadChanges,
  projectOnto,
  raceClock,
  riderAt,
  routeOverlap,
} from '../compareRace'
import { prepareFilmTrack } from '../filmTrack'

const LAT_PER_M = 1 / 111_195

/** 10 km north at `speed` m/s, one sample per second, with an optional stop (seconds) at 5 km. */
function ride(speed: number, stopS = 0, lngOffset = 0): AlignedTrackPoint[] {
  const pts: AlignedTrackPoint[] = []
  let d = 0
  let t = 0
  let i = 0
  let stopped = 0
  while (d < 10_000) {
    pts.push({
      index: i++,
      lat: 40 + d * LAT_PER_M,
      lng: 116 + lngOffset,
      distanceM: d,
      elevationM: 100,
      gradePct: 0,
      speedKmh: speed * 3.6,
      hr: 140,
      power: 200,
      cadence: 85,
      bearing: 0,
      timeS: t,
    })
    t += 1
    if (d >= 5000 && stopped < stopS) {
      stopped += 1
      d += 0.0001 // creeping, so distance still increases
    } else d += speed
  }
  return prepareFilmTrack(pts, 0)
}

const A = ride(10, 60)
const B = ride(9, 0, 0.00005)

describe('race clock and projection', () => {
  it('moving time leaves out the stop, elapsed time keeps it', () => {
    const moving = raceClock(A, 'moving')!
    const elapsed = raceClock(A, 'elapsed')!
    expect(elapsed[elapsed.length - 1]! - moving[moving.length - 1]!).toBeCloseTo(60, 0)
    expect(raceClock([{ ...A[0]!, timeS: null }], 'moving')).toBeNull()
  })

  it('measures the other ride along this route, in order on an out-and-back', () => {
    const along = projectOnto(A, B)
    expect(along[0]).toBe(0)
    expect(along[100]!).toBeCloseTo(900, -1)
    const out = A.filter((p) => p.distanceM <= 3000)
    const back = [...out].reverse().map((p, k) => ({ ...p, distanceM: 3000 + k * 10 + 10 }))
    const outAndBack = prepareFilmTrack([...out, ...back], 0)
    const projected = projectOnto(outAndBack, outAndBack)
    for (let i = 1; i < projected.length; i += 1)
      expect(projected[i]!).toBeGreaterThanOrEqual(projected[i - 1]!)
    expect(projected[projected.length - 1]!).toBeGreaterThan(5000)
  })

  it('tells the same route from a different one', () => {
    const pa = A.map((p) => [p.lng, p.lat] as [number, number])
    const pb = B.map((p) => [p.lng, p.lat] as [number, number])
    expect(routeOverlap(pa, pb)).toBe(1)
    const east = pa.map(([lng, lat]) => [lng + 0.05, lat] as [number, number])
    expect(routeOverlap(pa, east)).toBe(0)
  })
})

describe('race', () => {
  it('measures the gap in distance and in time', () => {
    const race = buildRace(A, B, 'moving')!
    const g = gapAt(race, 100)
    expect(g.leader).toBe(0)
    expect(g.distanceM).toBeCloseTo(100, -1)
    expect(g.timeS).toBeCloseTo(100 / 9, 0)
    expect(clockAtAlong(race[1], 900)).toBeCloseTo(100, 0)
    expect(riderAt(race[0], 100).sample.distanceM).toBeCloseTo(1000, 0)
  })

  it('finds the lead changing hands during a stop on elapsed time, not on moving time', () => {
    const elapsed = buildRace(A, B, 'elapsed')!
    const changes = leadChanges(elapsed)
    expect(changes.map((c) => c.leader)).toEqual([1, 0])
    expect(changes[0]!.t).toBeGreaterThan(555)
    expect(changes[0]!.t).toBeLessThan(565)
    expect(changes[1]!.t).toBeGreaterThan(620)
    expect(changes[1]!.t).toBeLessThan(630)
    expect(leadChanges(buildRace(A, B, 'moving')!)).toEqual([])
  })
})

describe('comparison film', () => {
  const race = buildRace(A, B, 'elapsed')!
  const script = buildCompareScript(race, 30, 30)

  it('runs the race clock over the body until both have finished, with a card per lead change', () => {
    expect(script.raceS).toBeCloseTo(race[1].finishS)
    expect(raceTimeAt(script, 0)).toBe(0)
    expect(raceTimeAt(script, 30)).toBeCloseTo(script.raceS)
    // In 30 s the two changes are under 2.5 s apart, so only the first gets a card; 60 s shows both.
    expect(script.cards.map((c) => c.leader)).toEqual([1])
    expect(buildCompareScript(race, 60, 30).cards.map((c) => c.leader)).toEqual([1, 0])
    for (const c of script.cards) expect(c.t1).toBeLessThanOrEqual(30 - script.outroS)
  })

  it('frames both riders, closer when they are together', () => {
    const overview = { center: [116, 40.045] as [number, number], zoom: 12, bearing: 0, pitch: 45 }
    const frames = buildCompareFrames(script, race, overview, false)
    expect(frames).toHaveLength(900)
    expect(frames[0]!.camera.zoom).toBeCloseTo(12)
    const mid = frames[Math.round((script.introS + 1) * 30)]!
    const a = riderAt(race[0], mid.raceT).sample
    const b = riderAt(race[1], mid.raceT).sample
    expect(mid.camera.center[1]).toBeGreaterThan(Math.min(a.lat, b.lat) - 0.002)
    expect(mid.camera.center[1]).toBeLessThan(Math.max(a.lat, b.lat) + 0.002)
    const late = frames[Math.round((30 - script.outroS - 1) * 30)]!
    expect(late.camera.zoom).toBeLessThan(mid.camera.zoom)
  })
})
