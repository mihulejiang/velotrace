import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { buildCompareFrames, buildCompareScript, raceTimeAt } from '../compareFilm'
import {
  buildRace,
  clockAtAlong,
  compareRoutes,
  gapAt,
  leadChanges,
  projectOnto,
  raceClock,
  riderAt,
  comparisonTrack,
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
    expect(compareRoutes(comparisonTrack(pa), comparisonTrack(pb))?.score).toBe(1)
    const east = pa.map(([lng, lat]) => [lng + 0.05, lat] as [number, number])
    expect(compareRoutes(comparisonTrack(pa), comparisonTrack(east))).toBeNull()
  })
})

describe('race', () => {
  const straight = (start: number, end: number, step = 50): AlignedTrackPoint[] =>
    Array.from({ length: Math.abs(end - start) / step + 1 }, (_, index) => ({
      ...A[0]!,
      index,
      lat: 40 + (start + Math.sign(end - start) * index * step) * LAT_PER_M,
      distanceM: index * step,
      timeS: (index * step) / 5,
    }))
  const ten = straight(0, 10000)

  it('requires the same direction and number of laps despite different sample rates and GPS drift', () => {
    const laps = (count: number, perLap = 130, drift = 0, direction = 1) =>
      Array.from({ length: count * perLap + 1 }, (_, i) => {
        const angle = (direction * 2 * Math.PI * (i % perLap)) / perLap
        const radius = 600 + drift * Math.floor(i / perLap)
        return {
          ...ten[0]!,
          index: i,
          lat: 40 + Math.cos(angle) * radius * LAT_PER_M,
          lng: 116 + (Math.sin(angle) * radius * LAT_PER_M) / Math.cos((40 * Math.PI) / 180),
          distanceM: (2 * Math.PI * 600 * i) / perLap,
          timeS: i * 3,
        }
      })
    const two = laps(2)
    expect(compareRoutes(two, two)?.partial).toBe(false)
    const other = laps(2, 110, 6)
    for (const [a, b] of [
      [two, other],
      [other, two],
    ] as const) {
      expect(compareRoutes(a, b)?.partial).toBe(false)
      const race = buildRace(a, b, 'moving')!
      expect(riderAt(race[1], race[1].finishS * 0.75).along).toBeCloseTo(
        a.at(-1)!.distanceM * 0.75,
        -1,
      )
    }
    expect(compareRoutes(two, laps(1))).toBeNull()
    expect(compareRoutes(two, laps(2, 110, 6, -1))).toBeNull()
  })

  it('applies the five percent threshold relative to the shorter track in both orders', () => {
    const limit = ten.map((p) => ({ ...p, distanceM: p.distanceM * 1.05 }))
    const beyond = ten.map((p) => ({ ...p, distanceM: p.distanceM * 1.051 }))
    expect(compareRoutes(ten, limit)?.partial).toBe(false)
    expect(compareRoutes(limit, ten)?.partial).toBe(false)
    expect(compareRoutes(ten, beyond)).toBeNull()
    expect(compareRoutes(beyond, ten)).toBeNull()
  })

  it('uses the original clock for a partial course ending inside a long gap', () => {
    const stopped = ten.map((p, i) => ({ ...p, timeS: p.timeS! + (i >= 141 ? 40 : 0) }))
    const common = straight(2025, 7025)
    const race = buildRace(stopped, common, 'moving')!
    expect(race[0].finishS).toBeCloseTo(995)
    expect(race[1].finishS).toBeCloseTo(1000)
    expect(buildRace(stopped, common, 'elapsed')![0].finishS).toBeCloseTo(1020)
  })

  it('holds the rider in place during an elapsed stop and skips it while moving', () => {
    const stop = [0, 10, 20, 20, 20, 20, 20, 20, 30, 40, 50].map((distanceM, i) => ({
      ...ten[0]!,
      index: i,
      lat: 40 + distanceM * LAT_PER_M,
      distanceM,
      timeS: i,
    }))
    const moving = buildRace(stop, stop, 'moving')!
    const elapsed = buildRace(stop, stop, 'elapsed')!
    for (const rider of moving) {
      expect(rider.finishS).toBe(5)
      expect(riderAt(rider, 4).sample.distanceM).toBe(40)
      expect(riderAt(rider, 4).along).toBeCloseTo(40)
    }
    for (const rider of elapsed) {
      expect(rider.finishS).toBe(10)
      expect(riderAt(rider, 4).sample.distanceM).toBe(20)
      expect(riderAt(rider, 4).along).toBeCloseTo(20)
    }
  })

  it('projects sparse GPS samples onto the intervening segments', () => {
    const sparse = straight(0, 10000, 1000)
    expect(projectOnto(sparse, ten)[55]).toBeCloseTo(2750, 0)
  })

  it('does not count riding the outbound leg twice as an out-and-back', () => {
    const outbound = straight(0, 5000)
    const roundTrip = [
      ...outbound,
      ...straight(5000, 0)
        .slice(1)
        .map((p) => ({ ...p, distanceM: 5000 + p.distanceM, timeS: 1000 + p.timeS! })),
    ]
    const repeated = [
      ...outbound,
      ...outbound
        .slice(1)
        .map((p) => ({ ...p, distanceM: 5000 + p.distanceM, timeS: 1000 + p.timeS! })),
    ]
    expect(compareRoutes(roundTrip, repeated)).toBeNull()
    expect(compareRoutes(roundTrip, roundTrip)?.partial).toBe(false)
    expect(compareRoutes(roundTrip, outbound)).toBeNull()
  })

  it('races only the shared seven kilometres, in either order', () => {
    const seven = straight(0, 7000)
    for (const pair of [
      [ten, seven],
      [seven, ten],
    ] as const) {
      const race = buildRace(pair[0], pair[1], 'moving')!
      expect(race[0].finishS).toBeCloseTo(1400, 0)
      expect(race[1].finishS).toBeCloseTo(1400, 0)
      expect(race[0].points.at(-1)!.distanceM).toBeCloseTo(7000, 0)
      expect(gapAt(race, 0).leader).toBeNull()
    }
  })

  it('interpolates both ends of an interior common section and resets the clocks', () => {
    const race = buildRace(ten, straight(2025, 9025), 'elapsed')!
    expect(race[0].finishS).toBeCloseTo(1400, 0)
    expect(race[0].points[0]!.distanceM).toBe(0)
    expect(race[0].points[0]!.lat).toBeCloseTo(40 + 2025 * LAT_PER_M, 5)
    expect(race[0].points.at(-1)!.lat).toBeCloseTo(40 + 9025 * LAT_PER_M, 5)
    expect(race[0].points[0]!.timeS).toBe(0)
  })

  it('does not race backwards, reversed loops or unrelated tracks', () => {
    expect(buildRace(ten, straight(10000, 0), 'moving')).toBeNull()
    const loop = ten.map((p, i) => ({
      ...p,
      lat: 40 + 0.02 * Math.cos((i / 200) * 2 * Math.PI),
      lng: 116 + 0.02 * Math.sin((i / 200) * 2 * Math.PI),
    }))
    const reversed = loop.map((p, i) => ({ ...p, lng: loop[200 - i]!.lng }))
    expect(buildRace(loop, reversed, 'moving')).toBeNull()
    expect(buildRace(loop, loop, 'moving')).not.toBeNull()
    expect(
      buildRace(
        ten,
        ten.map((p) => ({ ...p, lng: p.lng + 1 })),
        'moving',
      ),
    ).toBeNull()
  })

  it('does not mistake the other side of a narrow loop for the same direction', () => {
    const loop = ten.map((p, i) => ({
      ...p,
      lat: 40 + Math.min(i, 200 - i) * 50 * LAT_PER_M,
      lng: 116 + (i > 100 && i < 200 ? 0.0003 : 0),
    }))
    const reversed = loop.map((p, i) => ({ ...p, lng: loop[200 - i]!.lng }))
    expect(compareRoutes(loop, reversed)).toBeNull()
    expect(compareRoutes(loop, loop)?.partial).toBe(false)
  })

  it('requires both endpoints, comparable lengths and ordered overlap for a full match', () => {
    const other = (points: AlignedTrackPoint[]) => compareRoutes(ten, points)
    expect(other(straight(100, 10100))?.partial).toBe(false)
    expect(other(straight(200, 10200))?.partial).not.toBe(false)
    expect(other(ten.map((p) => ({ ...p, distanceM: p.distanceM * 1.06 })))?.partial).not.toBe(
      false,
    )
    expect(other(straight(0, 7000))?.partial).toBe(true)
    const detour = ten.map((p) =>
      p.distanceM > 2000 && p.distanceM < 5000 ? { ...p, lng: p.lng + 0.02 } : p,
    )
    expect(other(detour)?.partial).not.toBe(false)
  })

  it('does not cross a discontinuity or declare a winner without a usable clock', () => {
    const split = ten.map((p, i) =>
      i < 100 ? p : { ...p, breakBefore: i === 100, lat: p.lat + 0.1 },
    )
    expect(buildRace(split, split, 'elapsed')).toBeNull()
    expect(
      buildRace(
        ten,
        ten.map((p) => ({ ...p, timeS: null })),
        'moving',
      ),
    ).toBeNull()
    expect(
      buildRace(
        ten,
        ten.map((p) => ({ ...p, timeS: 0 })),
        'moving',
      ),
    ).toBeNull()
  })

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
