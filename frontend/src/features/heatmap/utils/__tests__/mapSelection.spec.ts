import { describe, expect, it } from 'vitest'
import {
  nearestSample,
  frameRides,
  primaryRegion,
  reconcileRide,
  rideDate,
  rideDay,
  tracksUntil,
  replayCursor,
  sheetStop,
} from '../mapSelection'

const rides = [
  { id: 'last', startTime: '2026-11-10T17:00:00Z', timezone: 'Asia/Shanghai' },
  { id: 'first', startTime: '2026-11-08T10:00:00Z', timezone: 'Asia/Shanghai' },
]

describe('initial map framing', () => {
  it('uses the same recorded day for the date label and training link', () => {
    const ride = { startTime: '2026-12-31T21:00:00Z', timezone: 'UTC+05:30' }
    expect(rideDay(ride)).toBe('2027-01-01')
    expect(rideDate(ride, 'en-US')).toBe('Jan 1, 2027')
    expect(rideDay({ ...ride, startTime: null })).toBeNull()
  })
  function ride(lng: number, lat: number) {
    const points: [number, number][] = [
      [lng, lat],
      [lng + 0.01, lat],
    ]
    return { points }
  }

  it('frames a clear local majority before the first large gap, weighting each ride equally', () => {
    const local = Array.from({ length: 55 }, (_, i) => ride(113 + i * 0.02, 23))
    const remote = Array.from({ length: 31 }, () => ride(122, 39))
    const regional = Array.from({ length: 3 }, () => ride(117, 23))
    remote[0]!.points = Array.from({ length: 5000 }, () => [122, 39])
    const all = [...remote, ...local, ...regional]
    expect(primaryRegion(all)).toEqual(local)
    expect(all).toEqual([...remote, ...local, ...regional])
  })

  it('keeps the full view for small samples, balanced regions and evenly spread rides', () => {
    const near = ride(1, 1)
    const far = ride(50, 20)
    const crossing = { points: [...near.points, ...far.points] }
    for (const tracks of [
      [],
      [crossing],
      [near, near, near, far],
      [near, far, near, far, far, near],
      [near, near, near, near, near, ride(1.6, 1)],
      Array.from({ length: 20 }, (_, i) => ride(i * 3, 30)),
    ]) {
      expect(primaryRegion(tracks)).toBe(tracks)
    }
  })
})

describe('heatmap interactions', () => {
  it('uses absolute insets to avoid counting the panel twice on repeated fits', () => {
    const padding = { top: 80, bottom: 188, left: 24, right: 48 }
    const result = frameRides(padding, 52)
    expect(result.absolutePadding).toBe(true)
    expect(result.padding).toEqual(padding)
    expect(result.pitch).toBe(52)
  })
  it('keeps a selected ride on pending data, and only clears it on confirmed removal', () => {
    expect(reconcileRide('first', undefined, 'lines3d')).toBe('first')
    expect(reconcileRide('first', rides, 'elevation')).toBe('first')
    expect(reconcileRide('first', rides.slice(0, 1), 'lines3d')).toBeNull()
    expect(reconcileRide(null, rides, 'elevation')).toBeNull()
    expect(reconcileRide(null, rides.slice(0, 1), 'elevation')).toBe('last')
    expect(reconcileRide('first', [], 'elevation')).toBeNull()
  })
  it('uses ride-local dates, including the next day in Beijing', () => {
    expect(rideDate(rides[0]!, 'en-US')).toBe('Nov 11, 2026')
  })
  it('filters replay on the original times and reuses the complete list when done', () => {
    const order = new Map([
      ['first', 0],
      ['last', 1],
    ])
    expect(tracksUntil(rides, null, order)).toBe(rides)
    expect(tracksUntil(rides, 0, order)).toEqual([rides[1]])
  })
  it('places the 2D cursor by distance, not sample count', () => {
    const at = replayCursor([
      [116, 40],
      [116, 40],
      [116.01, 40],
      [116.1, 40],
    ])!
    expect(at(0).point.lng).toBeCloseTo(116)
    expect(at(0.5).point.lng).toBeCloseTo(116.05)
    expect(at(1).point.lng).toBeCloseTo(116.1)
    expect(replayCursor([])).toBeNull()
    expect(
      replayCursor([
        [116, 40],
        [116, 40],
      ]),
    ).toBeNull()
  })
  it('skips single fixes and assigns progress only to travelled lengths', () => {
    const at = replayCursor(
      [
        [10, 20],
        [0, 10],
        [45, 10],
        [70, 20],
        [90, 10],
        [105, 10],
      ],
      [1, 3, 4],
    )!
    expect(at(0).point.lng).toBeCloseTo(0)
    expect(at(0.375).progress).toBeCloseTo(0.5)
    expect(at(0.375).point.lng).toBeCloseTo(22.5)
    expect(at(0.75).point.lng).toBeCloseTo(45)
    expect(at(0.875).segment).toBe(1)
    expect(at(0.875).point.lng).toBeCloseTo(97.5)
    expect(at(0.875).progress).toBeCloseTo(0.5)
    expect(
      replayCursor(
        [
          [0, 10],
          [45, 10],
        ],
        [1],
      ),
    ).toBeNull()
  })
  it('snaps the mobile panel to the nearest stop and follows a quick flick', () => {
    expect(sheetStop(310, 0, [145, 330, 550])).toBe(1)
    expect(sheetStop(170, 0.85, [145, 330, 550])).toBe(1)
    expect(sheetStop(320, -1, [145, 330, 550])).toBe(0)
    expect(sheetStop(545, 0.8, [145, 330, 550])).toBe(2)
  })
})

describe('profile lookup', () => {
  it('keeps samples on each side of gaps selectable without interpolating missing elevations', () => {
    const paths = [
      [0, 5, 10],
      [30, 35, 40],
    ].map((path) => path.map((distanceM) => ({ distanceM })))
    expect(nearestSample([], 10)).toBeNull()
    expect(nearestSample(paths, -1)).toBe(paths[0]![0])
    expect(nearestSample(paths, 20)).toBe(paths[0]![2])
    expect(nearestSample(paths, 26)).toBe(paths[1]![0])
    expect(nearestSample(paths, 34)).toBe(paths[1]![1])
    expect(nearestSample(paths, 77)).toBe(paths[1]![2])
  })
  it('avoids scanning a long ride for each cursor change', () => {
    let calls = 0
    const path = Array.from({ length: 100000 }, (_, i) => ({
      get distanceM() {
        calls++
        return i
      },
    }))
    expect(nearestSample([path], 90275.75)).toBe(path[90276])
    expect(calls).toBeLessThan(30)
  })
})
