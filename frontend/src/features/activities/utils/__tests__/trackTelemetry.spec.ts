import { describe, expect, it } from 'vitest'

import type { ActivityStream } from '@/features/activities/types'
import {
  buildMapLibreStyle,
  computeBearing,
  haversineMeters,
} from '@/features/activities/utils/map3d'
import {
  availableColorModes,
  buildAlignedTrack,
  buildColoredTrackGeoJson,
  computeGradeSummary,
  computePowerZones,
  gradeColor,
} from '@/features/activities/utils/trackTelemetry'

function makeClimbStreams(): ActivityStream[] {
  const count = 40
  const mapWaypoints = []
  const eleWaypoints = []
  const velWaypoints = []
  const hrWaypoints = []
  const powerWaypoints = []

  for (let i = 0; i < count; i += 1) {
    // Move north ~111m per step -> ~4.3km total; climb first half, descend second half
    const lat = 39.9 + i * 0.001
    const lng = 116.3 + i * 0.0002
    const ele = i < 20 ? 100 + i * 8 : 260 - (i - 20) * 6
    mapWaypoints.push({ lat, lon: lng })
    eleWaypoints.push({ ele })
    velWaypoints.push({ vel: i < 20 ? 5.5 : 10.5 })
    hrWaypoints.push({ hr: 130 + (i < 20 ? i * 2 : 20) })
    powerWaypoints.push({ power: i < 20 ? 260 : 140 })
  }

  return [
    { id: '1', streamType: 'map', waypoints: mapWaypoints, hrZones: null },
    { id: '2', streamType: 'elevation', waypoints: eleWaypoints, hrZones: null },
    { id: '3', streamType: 'speed', waypoints: velWaypoints, hrZones: null },
    { id: '4', streamType: 'heart_rate', waypoints: hrWaypoints, hrZones: null },
    { id: '5', streamType: 'power', waypoints: powerWaypoints, hrZones: null },
  ]
}

describe('map3d utilities', () => {
  it('computes haversine distance and cardinal bearing accurately', () => {
    const dist = haversineMeters(39.9, 116.3, 39.909, 116.3)
    expect(dist).toBeGreaterThan(950)
    expect(dist).toBeLessThan(1050)

    const north = computeBearing(116.3, 39.9, 116.3, 40.0)
    expect(north).toBeCloseTo(0, 0)

    const east = computeBearing(116.3, 39.9, 116.4, 39.9)
    expect(east).toBeGreaterThan(88)
    expect(east).toBeLessThan(92)
  })

  it('builds 3D MapLibre style with AWS Terrarium terrain when enabled', () => {
    const style3d = buildMapLibreStyle('cyclosm', true, 1.8)
    expect(style3d.terrain).toEqual({ source: 'terrain-dem', exaggeration: 1.8 })
    expect(style3d.sources['terrain-dem']).toBeDefined()

    const style2d = buildMapLibreStyle('dark', false)
    expect(style2d.terrain).toBeUndefined()
  })
})

describe('trackTelemetry', () => {
  it('aligns GPS coordinates with metrics and calculates smoothed grade', () => {
    const streams = makeClimbStreams()
    const aligned = buildAlignedTrack(streams, { distance: 4400 })
    expect(aligned).toHaveLength(40)
    expect(aligned[0]?.distanceM).toBe(0)
    expect(aligned[aligned.length - 1]?.distanceM).toBeCloseTo(4400, 0)
    expect(aligned[10]?.gradePct).toBeGreaterThan(4)
    expect(aligned[30]?.gradePct).toBeLessThan(-3)
    expect(aligned[10]?.speedKmh).toBeCloseTo(19.8, 1)
  })

  it('computes climb/flat/descent breakdown and power zones', () => {
    const streams = makeClimbStreams()
    const aligned = buildAlignedTrack(streams, { distance: 4400 })
    const summary = computeGradeSummary(aligned)
    expect(summary).not.toBeNull()
    expect(summary!.climbSharePct).toBeGreaterThan(35)
    expect(summary!.descentSharePct).toBeGreaterThan(35)
    expect(summary!.maxGradePct).toBeGreaterThan(5)

    const zones = computePowerZones(streams, { normalizedPower: 220, averagePower: 200 })
    expect(zones).not.toBeNull()
    expect(zones!.referenceFtp).toBe(220)
    expect(zones!.zones).toHaveLength(7)
    const sumPct = zones!.zones.reduce((acc, z) => acc + z.percent, 0)
    expect(sumPct).toBeCloseTo(100, 0)
  })

  it('produces colored GeoJSON segments and legends for active metrics', () => {
    const aligned = buildAlignedTrack(makeClimbStreams(), { distance: 4400 })
    const modes = availableColorModes(aligned)
    expect(modes).toEqual(['solid', 'elevation', 'grade', 'speed', 'hr', 'power'])

    const { geojson, legend } = buildColoredTrackGeoJson(aligned, 'grade')
    expect(geojson.features.length).toBeGreaterThan(1)
    expect(legend.stops.length).toBe(6)
    expect(gradeColor(10)).toBe('#ef4444')
  })
})
