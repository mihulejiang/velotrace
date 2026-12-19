import { describe, expect, it } from 'vitest'

import { buildActivityMetrics, formatLapTempo } from '@/features/activities/utils/metrics'
import {
  buildMetricVisibility,
  canViewField,
  hasHiddenFields,
  isActivityOwner,
  streamMetricVisibility,
} from '@/features/activities/utils/privacy'

import {
  shareActivity,
  maskRoute,
  insideProtectedArea,
  shareHistoryTrack,
} from '@/features/activities/utils/sharePrivacy'

import { makeActivity, NO_PRIVACY, userUuid } from './fixtures/activity'

describe('isActivityOwner', () => {
  it('matches the owner only when ids align and a viewer is present', () => {
    const activity = makeActivity({ userId: userUuid(7) })
    expect(isActivityOwner(activity, userUuid(7))).toBe(true)
    expect(isActivityOwner(activity, userUuid(8))).toBe(false)
    expect(isActivityOwner(activity, null)).toBe(false)
  })
})

describe('canViewField', () => {
  it('lets the owner see hidden fields but hides them from others', () => {
    const activity = makeActivity({ userId: userUuid(7), privacy: { ...NO_PRIVACY, hideHr: true } })
    expect(canViewField(activity, 'hideHr', userUuid(7))).toBe(true)
    expect(canViewField(activity, 'hideHr', userUuid(8))).toBe(false)
    expect(canViewField(activity, 'hideHr', null)).toBe(false)
  })

  it('shows non-hidden fields to everyone', () => {
    const activity = makeActivity({ userId: userUuid(7) })
    expect(canViewField(activity, 'hidePower', userUuid(8))).toBe(true)
  })
})

describe('buildMetricVisibility', () => {
  it('shows everything to the owner', () => {
    const activity = makeActivity({ userId: userUuid(7), privacy: { ...NO_PRIVACY, hideHr: true } })
    expect(buildMetricVisibility(activity, userUuid(7)).hr).toBe(true)
  })

  it('respects hide flags for non-owners', () => {
    const activity = makeActivity({ userId: userUuid(7), privacy: { ...NO_PRIVACY, hideHr: true } })
    const visibility = buildMetricVisibility(activity, userUuid(8))
    expect(visibility.hr).toBe(false)
    expect(visibility.pace).toBe(true)
  })
})

describe('streamMetricVisibility', () => {
  it('always shows temperature and gates hr by its flag', () => {
    const activity = makeActivity({ userId: userUuid(7), privacy: { ...NO_PRIVACY, hideHr: true } })
    const visible = streamMetricVisibility(activity, userUuid(8))
    expect(visible('temperature')).toBe(true)
    expect(visible('hr')).toBe(false)
    expect(visible('pace')).toBe(true)
  })
})

describe('hasHiddenFields', () => {
  it('detects any enabled hide flag', () => {
    expect(hasHiddenFields(makeActivity())).toBe(false)
    expect(hasHiddenFields(makeActivity({ privacy: { ...NO_PRIVACY, hideMap: true } }))).toBe(true)
  })
})

describe('buildActivityMetrics', () => {
  const visible = {
    pace: true,
    speed: true,
    hr: true,
    power: true,
    cadence: true,
    elevation: true,
  }

  it('shows a curated set of six running stats (distance/time/pace/power/elevation/calories)', () => {
    const tiles = buildActivityMetrics(
      makeActivity({ activityType: 'run', averagePower: 250 }),
      'metric',
      visible,
    )
    const keys = tiles.map((tile) => tile.key)
    expect(keys).toEqual(['distance', 'time', 'pace', 'avgPower', 'elevationGain', 'calories'])
    expect(keys).not.toContain('avgSpeed')
    expect(tiles.length).toBeLessThanOrEqual(6)
  })

  it('shows speed (not pace) for cycling and caps at six', () => {
    const tiles = buildActivityMetrics(
      makeActivity({ activityType: 'ride', averageSpeed: 8, averagePower: 200, pace: null }),
      'metric',
      visible,
    )
    const keys = tiles.map((tile) => tile.key)
    expect(keys).toEqual(['distance', 'time', 'elevationGain', 'avgPower', 'avgSpeed', 'calories'])
    expect(keys).not.toContain('pace')
  })

  it('shows only calories/time/HR for non-distance activities (e.g. strength)', () => {
    const tiles = buildActivityMetrics(
      makeActivity({ activityType: 'strength_training', totalElapsedTime: 3500 }),
      'metric',
      visible,
    )
    const keys = tiles.map((tile) => tile.key)
    expect(keys).toEqual(['calories', 'time', 'avgHr'])
    expect(keys).not.toContain('distance')
  })

  it('leads with a jumps tile for jump rope when total cycles are present', () => {
    const tiles = buildActivityMetrics(
      makeActivity({ activityType: 'jump_rope', totalCycles: 1200 }),
      'metric',
      visible,
    )
    const jumps = tiles.find((tile) => tile.key === 'jumps')
    expect(tiles[0]?.key).toBe('jumps')
    expect(jumps?.value).toBe('1,200')
    expect(jumps?.labelKey).toBe('activities.metrics.jumps')
  })

  it('omits the jumps tile for jump rope without total cycles', () => {
    const tiles = buildActivityMetrics(
      makeActivity({ activityType: 'jump_rope', totalCycles: null }),
      'metric',
      visible,
    )
    expect(tiles.map((tile) => tile.key)).not.toContain('jumps')
  })

  it('does not show a jumps tile for other non-distance activities', () => {
    const tiles = buildActivityMetrics(
      makeActivity({ activityType: 'strength_training', totalCycles: 500 }),
      'metric',
      visible,
    )
    expect(tiles.map((tile) => tile.key)).not.toContain('jumps')
  })

  it('hides heart-rate tiles for a privacy-restricted swimmer but keeps pace', () => {
    const tiles = buildActivityMetrics(makeActivity({ activityType: 'lap_swimming' }), 'metric', {
      ...visible,
      hr: false,
    })
    const keys = tiles.map((tile) => tile.key)
    expect(keys).not.toContain('avgHr')
    expect(keys).not.toContain('maxHr')
    expect(keys).toContain('pace')
  })
})

describe('formatLapTempo', () => {
  it('uses pace for running and speed for cycling', () => {
    expect(formatLapTempo(0.3, null, 'run', 'metric')).toEqual({ value: '5:00', unit: 'minPerKm' })
    expect(formatLapTempo(null, 10, 'ride', 'metric')).toEqual({ value: '36.00', unit: 'kmh' })
    expect(formatLapTempo(null, null, 'run', 'metric')).toBeNull()
  })
})

describe('creation privacy', () => {
  it('removes private text, time and sensors only from the shared copy', () => {
    const ride = makeActivity({
      name: 'Home, Jan 4',
      city: 'Home',
      averageHr: 171,
      averagePower: 180,
      privacy: {
        ...NO_PRIVACY,
        hideStartTime: true,
        hideLocation: true,
        hideHr: true,
        hidePower: true,
      },
    })
    const shared = shareActivity(ride)
    expect(shared).toMatchObject({
      name: '',
      city: null,
      startTime: null,
      averageHr: null,
      averagePower: null,
    })
    expect(ride.averageHr).toBe(171)
    expect(ride.name).toBe('Home, Jan 4')
    expect(ride.startTime).toBeTruthy()
  })
  it('excludes masked maps and fields from comparison and recap inputs', () => {
    const track = {
      id: 'a',
      name: 'Location',
      activityType: 'ride' as const,
      startTime: '2026-12-01T10:00:00Z',
      timezone: null,
      distance: 10,
      totalTimerTime: 5,
      elevationGain: 10,
      averagePower: 195,
      averageHr: 125,
      averageSpeed: 3,
      points: [
        [10, 20],
        [10.5, 20],
      ] as [number, number][],
    }
    expect(shareHistoryTrack({ ...track, hiddenFields: ['hide_map'] }, 0)).toBeNull()
    expect(
      shareHistoryTrack(
        { ...track, hiddenFields: ['hide_start_time', 'hide_elevation', 'hide_hr', 'hide_power'] },
        0,
      ),
    ).toMatchObject({ name: '', elevationGain: null, averageHr: null, averagePower: null })
  })
  it('breaks sparse lines crossing a protected endpoint between two visible samples', () => {
    const points: [number, number][] = [0, 0.004, 0.003, -0.003, -0.004, -0.01].map((x) => [x, 0])
    expect(maskRoute({ points }, 200).breaks).toEqual([2])
  })

  it('removes both endpoint regions even on a return visit and keeps the resulting gap', () => {
    const points: [number, number][] = [
      0, 0.001, 0.003, 0.004, 0.001, 0.005, 0.006, 0.009, 0.01,
    ].map((x) => [x, 0])
    expect(maskRoute({ points }, 200)).toMatchObject({
      points: [points[2], points[3], points[5], points[6]],
      breaks: [2],
    })
    expect(insideProtectedArea(points, 0.0001, 0, 200)).toBe(true)
    expect(insideProtectedArea(points, 0.0099, 0, 200)).toBe(true)
    expect(maskRoute({ points }, 1000).points).toEqual([])
    expect(maskRoute({ points }, 0).points).toEqual(points)
  })
})
