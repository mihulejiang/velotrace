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
  movingSpeedKmh,
  sampleAtTime,
  timeWeightedMean,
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
    const style3d = buildMapLibreStyle('satellite', true, 1.8)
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

describe('time-based alignment', () => {
  const iso = (s: number) => new Date(Date.UTC(2026, 10, 1, 8, 0, s)).toISOString().slice(0, 19)

  it('reads each metric at the GPS sample time, whatever its own sampling rate', () => {
    // GPS every 2 s for 20 s; heart rate every 5 s, rising 1 bpm per second.
    const map = Array.from({ length: 11 }, (_, i) => ({
      lat: 40 + i * 0.0001,
      lon: 116,
      time: iso(i * 2),
    }))
    const hr = Array.from({ length: 5 }, (_, i) => ({ hr: 100 + i * 5, time: iso(i * 5) }))
    const aligned = buildAlignedTrack([
      { id: 'm', streamType: 'map', waypoints: map, hrZones: null },
      { id: 'h', streamType: 'heart_rate', waypoints: hr, hrZones: null },
    ])
    expect(aligned[3]!.timeS).toBe(6)
    expect(aligned[3]!.hr).toBeCloseTo(106)
    expect(aligned[5]!.hr).toBeCloseTo(110)
  })

  it('reads the measured sample at a repeated timestamp, not the placeholder recorded after it', () => {
    // GPX import stores a 0 speed for a point whose timestamp repeats the previous one's.
    const seconds = [0, 1, 2, 2, 3]
    const map = seconds.map((t, i) => ({ lat: 40 + i * 0.0001, lon: 116, time: iso(t) }))
    const speed = [0, 8, 8, 0, 11].map((vel, i) => ({ vel, time: iso(seconds[i]!) }))
    const aligned = buildAlignedTrack([
      { id: 'm', streamType: 'map', waypoints: map, hrZones: null },
      { id: 's', streamType: 'speed', waypoints: speed, hrZones: null },
    ])

    expect(aligned.map((p) => p.speedKmh)).toEqual([0, 8 * 3.6, 8 * 3.6, 8 * 3.6, 11 * 3.6])
  })

  it('leaves a metric empty across a sensor dropout longer than the gap limit', () => {
    expect(sampleAtTime({ times: [0, 60_000], values: [100, 160] }, 30_000)).toBeNull()
    expect(sampleAtTime({ times: [0, 60_000], values: [100, 160] }, 4_000)).toBe(100)
  })
})

describe('computePowerZones by time', () => {
  const iso = (s: number) => new Date(Date.UTC(2026, 10, 1, 8, 0, s)).toISOString().slice(0, 19)

  it('scales zones to the rider FTP and weights samples by duration, capping pauses', () => {
    // 10 samples at 150 W one second apart, then 10 at 300 W one second apart, with a 5-minute pause between.
    const waypoints = [
      ...Array.from({ length: 10 }, (_, i) => ({ power: 150, time: iso(i) })),
      ...Array.from({ length: 10 }, (_, i) => ({ power: 300, time: iso(310 + i) })),
    ]
    const result = computePowerZones(
      [{ id: 'p', streamType: 'power', waypoints, hrZones: null }],
      null,
      250,
    )!
    expect(result.referenceFtp).toBe(250)
    expect(result.ftpSource).toBe('user')
    const z2 = result.zones.find((z) => z.zone === 2)!
    const z5 = result.zones.find((z) => z.zone === 5)!
    // 150 W = 60 % of FTP (Z2), 300 W = 120 % (Z6 starts at 120 %, so Z6).
    expect(z2.seconds).toBe(19) // 9 s of samples plus the pause capped at 10 s
    expect(z5.seconds).toBe(0)
    // 9 s between the 300 W samples, plus the last sample counted as one second.
    expect(result.zones.find((z) => z.zone === 6)!.seconds).toBe(10)
  })

  it('falls back to an estimate without an FTP', () => {
    const waypoints = Array.from({ length: 20 }, (_, i) => ({ power: 200, time: iso(i) }))
    const result = computePowerZones([{ id: 'p', streamType: 'power', waypoints, hrZones: null }], {
      normalizedPower: 210,
      averagePower: 200,
    })!
    expect(result.ftpSource).toBe('estimated')
    expect(result.referenceFtp).toBe(210)
  })
})

describe('movingSpeedKmh', () => {
  const iso = (s: number) => new Date(Date.UTC(2026, 10, 1, 8, 0, s)).toISOString().slice(0, 19)
  /** A straight track, ~10 m per point, at the given seconds. */
  const track = (seconds: number[]) =>
    buildAlignedTrack([
      {
        id: 'm',
        streamType: 'map',
        waypoints: seconds.map((t, i) => ({ lat: 40 + i * 0.00009, lon: 116, time: iso(t) })),
        hrZones: null,
      },
    ])
  const kmh = (points: ReturnType<typeof track>, steps: number[], seconds: number) =>
    (steps.reduce((sum, i) => sum + points[i]!.distanceM - points[i - 1]!.distanceM, 0) / seconds) *
    3.6

  it('is distance over time, so a densely sampled stretch does not outweigh a sparse one', () => {
    // Four 1 s steps, then two 5 s steps, all ~10 m: a sample mean would say ~27 km/h.
    const points = track([0, 1, 2, 3, 4, 9, 14])

    expect(movingSpeedKmh(points, null)).toBeCloseTo(kmh(points, [1, 2, 3, 4, 5, 6], 14))
  })

  it('leaves pauses out the way GPX import does: over 15 s, or over three times the usual gap', () => {
    // Usual gap 1 s: the 14 s gap is still moving, the 16 s gap is a pause.
    const points = track([0, 1, 2, 3, 17, 18, 34])
    expect(movingSpeedKmh(points, null)).toBeCloseTo(kmh(points, [1, 2, 3, 4, 5], 18))

    // Usual gap 10 s: the threshold rises to 30 s.
    const sparse = track([0, 10, 20, 30, 55, 65, 100])
    expect(movingSpeedKmh(sparse, null)).toBeCloseTo(kmh(sparse, [1, 2, 3, 4, 5], 65))
  })

  it('covers only the selected range', () => {
    const points = track([0, 1, 2, 3, 4, 9, 14])

    expect(movingSpeedKmh(points, [4, 6])).toBeCloseTo(kmh(points, [5, 6], 10))
  })

  it('is null for a track without timestamps', () => {
    expect(movingSpeedKmh(buildAlignedTrack(makeClimbStreams()), null)).toBeNull()
  })
})

describe('timeWeightedMean', () => {
  const iso = (s: number) => new Date(Date.UTC(2026, 10, 1, 8, 0, s)).toISOString().slice(0, 19)
  /** A track whose points carry the given power readings at the given seconds. */
  const track = (samples: [number, number][]) =>
    buildAlignedTrack([
      {
        id: 'm',
        streamType: 'map',
        waypoints: samples.map(([t], i) => ({ lat: 40 + i * 0.00009, lon: 116, time: iso(t) })),
        hrZones: null,
      },
      {
        id: 'p',
        streamType: 'power',
        waypoints: samples.map(([t, power]) => ({ power, time: iso(t) })),
        hrZones: null,
      },
    ])

  it('holds each sample until the next one, as the activity average does', () => {
    // 200 W logged once and held for 8 s, then 0 W logged every second for 8 s.
    const points = track([
      [0, 200],
      ...Array.from({ length: 8 }, (_, i): [number, number] => [8 + i, 0]),
    ])

    expect(timeWeightedMean(points, 'power', null)).toBeCloseTo((200 * 8) / 16)
  })

  it('counts a pause over 30 s as one second', () => {
    const points = track([
      [0, 100],
      [5, 100],
      [65, 160],
    ])

    expect(timeWeightedMean(points, 'power', null)).toBeCloseTo((100 * 5 + 100 + 160) / 7)
  })

  it('covers only the selected range', () => {
    const points = track([
      [0, 100],
      [1, 200],
      [2, 300],
    ])

    expect(timeWeightedMean(points, 'power', [1, 2])).toBeCloseTo(250)
  })

  it('is null for a track without timestamps', () => {
    expect(timeWeightedMean(buildAlignedTrack(makeClimbStreams()), 'power', null)).toBeNull()
  })
})
