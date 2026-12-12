import { describe, expect, it } from 'vitest'

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { SummaryBreakdownRow } from '@/features/summary/types'
import {
  averageSpeedKmh,
  clockLabel,
  defaultFocusIndex,
  elapsedDays,
  localStartMinute,
  relativeChange,
  rideBests,
  rideStamp,
  startWindow,
  trendInsights,
  visibleBuckets,
} from '@/features/summary/utils/dashboard'

function row(bucket: number, km: number, rides = km > 0 ? 1 : 0): SummaryBreakdownRow {
  return {
    bucket,
    totalDistance: km * 1000,
    totalDuration: km * 150,
    totalElevationGain: km * 10,
    totalCalories: 0,
    activityCount: rides,
  }
}

const YEAR = [0, 0, 0, 0, 0, 0, 20.8, 59.3, 79.2, 110.7, 394.1, 0].map((km, i) => row(i + 1, km))

function ride(id: string, over: Partial<ActivityRecord>): ActivityRecord {
  return {
    id,
    distance: 0,
    averageSpeed: null,
    elevationGain: null,
    totalTimerTime: null,
    totalElapsedTime: null,
    startTime: null,
    timezone: null,
    ...over,
  } as ActivityRecord
}

describe('summary dashboard figures', () => {
  it('counts the days a period has run, stopping at today', () => {
    expect(elapsedDays('2026-01-01', '2026-12-31', '2026-11-30')).toBe(334)
    expect(elapsedDays('2025-01-01', '2025-12-31', '2026-11-30')).toBe(365)
    expect(elapsedDays('2026-11-30', '2026-12-06', '2026-11-30')).toBe(1)
    expect(elapsedDays(null, null, '2026-11-30')).toBeNull()
    expect(elapsedDays('2027-01-01', '2027-12-31', '2026-11-30')).toBeNull()
  })

  it('opens on the last ridden bucket', () => {
    expect(defaultFocusIndex(YEAR)).toBe(10)
    expect(defaultFocusIndex([row(1, 0), row(2, 0)])).toBe(1)
    expect(defaultFocusIndex([])).toBe(-1)
  })

  it('finds the peak, the low and the average over ridden buckets only', () => {
    const r = trendInsights(YEAR)
    expect(r.peak).toBe(10)
    expect(r.low).toBe(6)
    expect(r.averageM).toBeCloseTo(((20.8 + 59.3 + 79.2 + 110.7 + 394.1) / 5) * 1000, 6)
    expect(r.peakShare).toBeCloseTo(394.1 / 664.1, 6)
    expect(trendInsights([row(1, 0)])).toEqual({ averageM: 0, peak: -1, low: -1, peakShare: 0 })
  })

  it('shows the ridden stretch, widened to at least six buckets', () => {
    expect(visibleBuckets(YEAR)).toEqual([5, 6, 7, 8, 9, 10])
    expect(visibleBuckets([row(1, 5), ...YEAR.slice(1)])).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ])
    // A single ride in February widens back to January, then forwards.
    expect(
      visibleBuckets([
        row(1, 0),
        row(2, 8),
        ...Array.from({ length: 10 }, (_, i) => row(i + 3, 0)),
      ]),
    ).toEqual([0, 1, 2, 3, 4, 5])
    expect(visibleBuckets([row(1, 0), row(2, 0)])).toEqual([0, 1])
  })

  it('keeps a stationary session in range for activity and duration trends', () => {
    expect(visibleBuckets([row(1, 0, 1), ...YEAR.slice(1)])).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ])
  })

  it('compares against the previous figure only when there is one', () => {
    expect(relativeChange(394, 110)).toBeCloseTo(2.5818, 3)
    expect(relativeChange(10, 0)).toBeNull()
    expect(averageSpeedKmh(row(1, 10))).toBeCloseTo(24, 6)
    expect(averageSpeedKmh(row(1, 0))).toBeNull()
  })

  it('picks each best ride, skipping missing figures', () => {
    const rides = [
      ride('a', {
        distance: 155_490,
        averageSpeed: 6.76,
        elevationGain: 221,
        totalTimerTime: 22_978,
      }),
      ride('b', {
        distance: 21_550,
        averageSpeed: 7.47,
        elevationGain: 296,
        totalElapsedTime: 4000,
      }),
      ride('c', { distance: 14_730, averageSpeed: null, elevationGain: 799 }),
    ]
    const b = rideBests(rides)
    expect(b.longest?.id).toBe('a')
    expect(b.fastest?.id).toBe('b')
    expect(b.climbiest?.id).toBe('c')
    expect(b.longestTime?.id).toBe('a')
    expect(rideBests([])).toEqual({
      longest: null,
      fastest: null,
      climbiest: null,
      longestTime: null,
    })
  })

  it('reads the start in the ride’s own timezone', () => {
    // 03:15 UTC is 11:15 in Shanghai.
    expect(localStartMinute('2026-11-28T03:15:38Z', 'Asia/Shanghai')).toBe(11 * 60 + 15)
    expect(rideStamp('2026-11-28T03:15:38Z', 'Asia/Shanghai')).toBe('11/28 11:15')
    expect(localStartMinute(null, null)).toBeNull()
    expect(rideStamp('nonsense', null)).toBe('')
  })

  it('wraps the start window across midnight when that is shorter', () => {
    expect(startWindow([16 * 60 + 44, 19 * 60 + 37, 18 * 60])).toEqual({ from: 1004, to: 1177 })
    expect(startWindow([23 * 60 + 30, 30, 60])).toEqual({ from: 1410, to: 60 })
    expect(startWindow([])).toBeNull()
    expect(clockLabel(1004)).toBe('16:44')
    expect(clockLabel(1440 + 5)).toBe('00:05')
  })
})
