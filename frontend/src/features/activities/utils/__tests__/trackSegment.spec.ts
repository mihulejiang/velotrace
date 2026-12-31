import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import {
  computeSegmentStats,
  gradeStops,
  nearestProjectedIndex,
  segmentBounds,
  withVisibleMetrics,
} from '@/features/activities/utils/trackSegment'
import { gradeColor } from '@/features/activities/utils/trackTelemetry'

function pt(index: number, overrides: Partial<AlignedTrackPoint> = {}): AlignedTrackPoint {
  return {
    index,
    lat: 40,
    lng: 116,
    distanceM: index * 100,
    elevationM: null,
    gradePct: null,
    speedKmh: null,
    hr: null,
    power: null,
    cadence: null,
    bearing: 0,
    timeS: null,
    ...overrides,
  }
}

describe('segmentBounds', () => {
  const points = [
    pt(0),
    pt(1, { timeS: 10 }),
    pt(2, { distanceM: 100, timeS: 300, breakBefore: true }),
    pt(3, { distanceM: 200, timeS: 310 }),
  ]

  it('uses the chosen side of a stop and accepts sub-millimetre rounding', () => {
    expect(segmentBounds(points, 100, 200, 2)).toEqual([2, 3])
    expect(segmentBounds(points, 0, 99.9999, undefined, 1)).toEqual([0, 1])
    expect(segmentBounds(points, 0, 200.0001)).toEqual([0, 3])
  })

  it('rejects invalid metres, mismatched indices and ranges without a moving leg', () => {
    for (const [from, to] of [
      [-1, 200],
      [0, 201],
      [100, 100],
      [100, 0],
      [1, 199],
      [0, NaN],
    ] as const) {
      expect(segmentBounds(points, from, to)).toBeNull()
    }
    expect(segmentBounds(points, 100, 200, 0)).toBeNull()
    expect(segmentBounds(points, 100, 200, 1.5)).toBeNull()
    expect(segmentBounds(points, 100, 200, 1, 4)).toBeNull()
    expect(segmentBounds([pt(0)], 0, 0.0001)).toBeNull()
  })
})

describe('computeSegmentStats', () => {
  const track = [
    pt(0, { elevationM: 100, gradePct: 0, speedKmh: 20, hr: 120, power: 150 }),
    pt(1, { elevationM: 110, gradePct: 10, speedKmh: 10, hr: 150, power: 250 }),
    pt(2, { elevationM: 105, gradePct: -5, speedKmh: 30, hr: null, power: 50 }),
    pt(3, { elevationM: 120, gradePct: 15, speedKmh: 8, hr: 160, power: null }),
  ]

  it('sums climbing and descending separately and averages the samples', () => {
    const stats = computeSegmentStats(track, 0, 3)!
    expect(stats.distanceM).toBe(300)
    expect(stats.gainM).toBe(25)
    expect(stats.lossM).toBe(5)
    expect(stats.avgGradePct).toBeCloseTo(20 / 3)
    expect(stats.maxGradePct).toBe(15)
    expect(stats.avgSpeedKmh).toBe(17)
    expect(stats.avgHr).toBeCloseTo(430 / 3)
    expect(stats.avgPower).toBe(150)
  })

  it('accepts the ends in either order and clamps them to the track', () => {
    expect(computeSegmentStats(track, 2, 0)?.distanceM).toBe(200)
    expect(computeSegmentStats(track, -5, 99)?.distanceM).toBe(300)
  })

  it('returns null for a single point and leaves missing metrics null', () => {
    expect(computeSegmentStats(track, 1, 1)).toBeNull()
    const flat = computeSegmentStats([pt(0), pt(1)], 0, 1)!
    expect(flat.gainM).toBeNull()
    expect(flat.avgGradePct).toBeNull()
    expect(flat.avgPower).toBeNull()
  })
})

describe('gradeStops', () => {
  it('merges consecutive points of the same grade colour into one band', () => {
    const stops = gradeStops([
      pt(0),
      pt(1, { gradePct: 7 }),
      pt(2, { gradePct: 8 }),
      pt(3, { gradePct: -6 }),
      pt(4, { gradePct: -6 }),
    ])
    expect(stops).toEqual([
      { from: 0, to: 0.5, color: gradeColor(7) },
      { from: 0.5, to: 1, color: gradeColor(-6) },
    ])
  })

  it('is empty without distance', () => {
    expect(gradeStops([pt(0, { distanceM: 0 })])).toEqual([])
  })
})

describe('nearestProjectedIndex', () => {
  const projected = [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
    { x: 100, y: 0 },
  ]

  it('picks the closest point within reach', () => {
    expect(nearestProjectedIndex(projected, 58, 3, 20)).toBe(1)
  })

  it('skips missing ridge samples without shifting the telemetry index', () => {
    expect(nearestProjectedIndex([null, { x: 50, y: 0 }], 58, 3, 20)).toBe(1)
  })

  it('returns null when every point is too far', () => {
    expect(nearestProjectedIndex(projected, 50, 40, 20)).toBeNull()
  })
})

describe('withVisibleMetrics', () => {
  const track = [
    pt(0, { elevationM: 100, gradePct: 3, speedKmh: 20, hr: 140, power: 200, cadence: 85 }),
  ]

  it('keeps everything when every metric is visible', () => {
    expect(withVisibleMetrics(track, () => true)).toEqual(track)
  })

  it('blanks hidden metrics, with grade following elevation', () => {
    const [p] = withVisibleMetrics(track, (m) => m !== 'hr' && m !== 'elevation')
    expect(p).toMatchObject({
      hr: null,
      elevationM: null,
      gradePct: null,
      speedKmh: 20,
      power: 200,
    })
  })
})
