import { describe, expect, it } from 'vitest'
import {
  nearestSample,
  frameRides,
  reconcileRide,
  rideDate,
  tracksUntil,
  replayCursor,
  sheetStop,
} from '../mapSelection'

const rides = [
  { id: 'last', startTime: '2026-11-10T17:00:00Z', timezone: 'Asia/Shanghai' },
  { id: 'first', startTime: '2026-11-08T10:00:00Z', timezone: 'Asia/Shanghai' },
]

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
    expect(reconcileRide(null, rides, 'elevation')).toBe('last')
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
    expect(at(0).lng).toBeCloseTo(116)
    expect(at(0.5).lng).toBeCloseTo(116.05)
    expect(at(1).lng).toBeCloseTo(116.1)
    expect(replayCursor([])).toBeNull()
    expect(
      replayCursor([
        [116, 40],
        [116, 40],
      ]),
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
