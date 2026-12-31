import { describe, expect, it } from 'vitest'
import { computeSegmentStats } from '../trackSegment'
import { indexAtTime } from '../playback'
import { visibleTrackStreams } from '../streams'

import type { ActivityStream } from '@/features/activities/types'
import {
  buildMapLibreStyle,
  computeBearing,
  haversineMeters,
} from '@/features/activities/utils/map3d'
import {
  availableColorModes,
  buildAlignedTrack,
  buildChartTrack,
  buildColoredTrackGeoJson,
  computeGradeSummary,
  computePowerZones,
  gradeColor,
  movingSpeedKmh,
  sampleAtTime,
  splitTrackLines,
  summarizeTrackMetrics,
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
  it('splits compact GPS lines at break indices and never connects isolated points', () => {
    const points = [0, 1, 2, 3, 4, 5]
    expect(splitTrackLines(points, [1, 3, 4])).toEqual([
      [1, 2],
      [4, 5],
    ])
    expect(splitTrackLines(points)).toEqual([points])
    expect(splitTrackLines([0, 1], [1])).toEqual([])
  })

  it('excludes invalid endpoints and carries segment starts to the next usable fix', () => {
    const points = buildAlignedTrack([
      {
        id: 'm',
        streamType: 'map',
        hrZones: null,
        waypoints: [
          { lat: 0, lon: 0 },
          { lat: 45, lon: 10 },
          { lat: 99, lon: 11, segment_start: true },
          { lat: 45, lon: 12 },
          { lat: 45, lon: 200 },
        ],
      },
    ])
    expect(points.map((p) => p.lng)).toEqual([10, 12])
    expect(points[1]!.breakBefore).toBe(true)
    expect(points[1]!.distanceM).toBe(0)
  })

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

  it('labels whole watts by their actual bins, including fractional thresholds', () => {
    const bins = (ftp: number) =>
      computePowerZones(
        [
          {
            id: 'p',
            streamType: 'power',
            hrZones: null,
            waypoints: Array.from({ length: 10 }, (_, i) => ({
              power: i < 5 ? 299 : 300,
              time: iso(i),
            })),
          },
        ],
        undefined,
        ftp,
      )!.zones
    expect(bins(200).slice(5)).toMatchObject([
      { rangeWatts: '240–299 W', sampleCount: 5 },
      { rangeWatts: '≥300 W', sampleCount: 5 },
    ])
    expect(bins(201)[1]!.rangeWatts).toBe('111–150 W')
    expect(bins(200)[0]!.rangeWatts).toBe('0–109 W')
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

describe('time-weighted sensor average', () => {
  const iso = (s: number) => new Date(Date.UTC(2026, 10, 1, 8, 0, s)).toISOString().slice(0, 19)
  /** A track whose points carry the given power readings at the given seconds. */
  const track = (samples: [number, number][]) => {
    const streams: ActivityStream[] = [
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
    ]
    return (range: readonly [number, number] | null) =>
      summarizeTrackMetrics(buildAlignedTrack(streams), streams, range).avgPower
  }

  it('holds each sample until the next one, as the activity average does', () => {
    // 200 W logged once and held for 8 s, then 0 W logged every second for 8 s.
    const points = track([
      [0, 200],
      ...Array.from({ length: 8 }, (_, i): [number, number] => [8 + i, 0]),
    ])

    expect(points(null)).toBeCloseTo((200 * 8) / 16)
  })

  it('counts a pause over 30 s as one second', () => {
    const points = track([
      [0, 100],
      [5, 100],
      [65, 160],
    ])

    expect(points(null)).toBeCloseTo((100 * 5 + 100 + 160) / 7)
  })

  it('covers only the selected range', () => {
    const points = track([
      [0, 100],
      [1, 200],
      [2, 300],
    ])

    expect(points([1, 2])).toBeCloseTo(250)
  })

  it('uses the sample mean for an untimed recording', () => {
    const streams = makeClimbStreams()
    expect(summarizeTrackMetrics(buildAlignedTrack(streams), streams, null).avgPower).toBe(200)
  })
})

describe('ride detail averages', () => {
  function stream(
    type: ActivityStream['streamType'],
    waypoints: ActivityStream['waypoints'],
  ): ActivityStream {
    return { id: type, streamType: type, waypoints, hrZones: null }
  }
  const gps = (sec: number[], metres: number[]) =>
    stream(
      'map',
      sec.map((time, i) => ({
        time: new Date(time * 1000).toISOString(),
        lat: 0.01,
        lon: metres[i]! / 111195,
      })),
    )

  it('excludes a short GPX segment break from distance and moving time', () => {
    const map = gps([0, 1, 2, 3], [0, 10, 1010, 1020])
    map.waypoints[2]!.segment_start = true
    const points = buildAlignedTrack([map], { distance: 20 })
    expect(points.map((point) => Math.round(point.distanceM))).toEqual([0, 10, 10, 20])
    expect(movingSpeedKmh(points, null)).toBeCloseTo(36)
    expect(movingSpeedKmh(points, [1, 2])).toBeNull()
    expect(movingSpeedKmh(points, [0, 1])).toBeCloseTo(36)
  })

  it('splits solid and coloured routes and holds playback at the last known fix in a gap', () => {
    const map = gps([0, 1, 50, 51], [0, 10, 1010, 1020])
    const points = buildAlignedTrack([map])
    for (const mode of ['solid', 'power'] as const) {
      const features = buildColoredTrackGeoJson(points, mode).geojson.features
      expect(
        features.map((f) => f.geometry.coordinates.map(([lng]) => Math.round(lng! * 111195))),
      ).toEqual([
        [0, 10],
        [1010, 1020],
      ])
      expect(buildColoredTrackGeoJson(points.slice(1, 3), mode).geojson.features).toHaveLength(0)
    }
    expect(indexAtTime(points, 25)).toBe(1)
    expect(indexAtTime(points, 50)).toBe(2)
  })

  it('locates chart selections and map cursors at their interpolated coordinates', () => {
    const streams = [
      gps([0, 10], [0, 100]),
      stream('power', [
        { time: 4, power: 250 },
        { time: 6, power: 100 },
      ]),
    ]
    const chart = buildChartTrack(buildAlignedTrack(streams), streams)
    const interval = chart.points.slice(1, 3)
    expect(interval.map((p) => Math.round(p.lng * 111195))).toEqual([40, 60])
    expect(
      buildColoredTrackGeoJson(interval, 'solid').geojson.features[0]!.geometry.coordinates,
    ).toEqual(interval.map((p) => [p.lng, p.lat]))
  })

  it('limits both the curve and sensor statistics to a single GPS run including its endpoints', () => {
    const streams = [
      gps([10, 11, 12], [0, 10, 20]),
      stream('power', [
        { time: 9, power: 900 },
        { time: 11, power: 150 },
        { time: 12, power: 100 },
        { time: 13, power: 800 },
      ]),
    ]
    const chart = buildChartTrack(buildAlignedTrack(streams), streams)
    const device = { averagePower: 543, averageSpeed: null, averageHr: null, averageCadence: null }
    expect(summarizeTrackMetrics(chart.points, streams, null, device)).toMatchObject({
      avgPower: 125,
      maxPower: 150,
    })
    expect(summarizeTrackMetrics(chart.points, streams, [0, 2])).toMatchObject({
      avgPower: 125,
      maxPower: 150,
    })
    expect(chart.points.map((p) => p.power)).toEqual([150, 150, 100])
  })

  it('excludes unplottable readings in a break from peaks, weights, and adjacent track points', () => {
    const map = gps([0, 1, 50, 51], [0, 10, 1010, 1020])
    const sensor = stream(
      'power',
      [0, 1, 2, 25, 49, 50, 51].map((time) => ({ time, power: time > 1 && time < 50 ? 800 : 100 })),
    )
    const streams = [map, sensor]
    const chart = buildChartTrack(buildAlignedTrack(streams), streams)
    expect(chart.points.map((p) => p.power)).toEqual([100, 100, 100, 100])
    for (const range of [null, [1, 2]] as const) {
      expect(summarizeTrackMetrics(chart.points, streams, range)).toMatchObject({
        maxPower: 100,
        avgPower: 100,
      })
    }
    const device = { averagePower: 680, averageHr: null, averageSpeed: null, averageCadence: null }
    expect(summarizeTrackMetrics(chart.points, streams, null, device).avgPower).toBe(100)
    const allLocated = [
      map,
      stream('power', [
        { time: 0, power: 100 },
        { time: 50, power: 150 },
      ]),
    ]
    const mapped = buildChartTrack(buildAlignedTrack(allLocated), allLocated)
    expect(
      summarizeTrackMetrics(mapped.points, allLocated, null, { ...device, averagePower: 123 })
        .avgPower,
    ).toBe(123)
    const onlyInGap = [
      map,
      stream('power', [
        { time: 2, power: 800 },
        { time: 49, power: 800 },
      ]),
    ]
    const gap = buildChartTrack(buildAlignedTrack(onlyInGap), onlyInGap)
    expect(gap.points.every((p) => p.power === null)).toBe(true)
    expect(summarizeTrackMetrics(gap.points, onlyInGap, null).maxPower).toBeNull()
  })

  it('counts a reading shared by two touching segment endpoints once', () => {
    const map = gps([0, 10, 10, 20], [0, 100, 150, 250])
    map.waypoints[2]!.segment_start = true
    const streams = [
      map,
      stream('power', [
        { time: 0, power: 100 },
        { time: 10, power: 300 },
        { time: 20, power: 500 },
      ]),
    ]
    const chart = buildChartTrack(buildAlignedTrack(streams), streams)
    expect(summarizeTrackMetrics(chart.points, streams, null).avgPower).toBeCloseTo(4500 / 21)
    expect(summarizeTrackMetrics(chart.points, streams, [0, 1]).avgPower).toBeCloseTo(1300 / 11)
    expect(summarizeTrackMetrics(chart.points, streams, [1, 2]).avgPower).toBe(300)
  })

  it('plots and summarizes original samples between positions while keeping map indices stable', () => {
    const seconds = [0, 40, 80, 120, 160]
    const power = stream('power', [
      { time: 15, power: 100 },
      { time: 16, power: 400 },
      { time: 20, power: 0 },
    ])
    const streams = [gps(seconds, seconds), power]
    const gpsPoints = buildAlignedTrack(streams)
    expect(gpsPoints.every((p) => p.power === null)).toBe(true)
    const chart = buildChartTrack(gpsPoints, streams)
    const index = (second: number) => chart.points.findIndex((p) => p.timeS === second)
    const peak = chart.points[index(16)]!
    expect(peak.power).toBe(400)
    expect(peak.distanceM).toBeCloseTo(16, 2)
    expect(chart.gpsIndices[1]).toBe(index(40))
    expect(peak.index).toBe(0)
    expect(summarizeTrackMetrics(chart.points, streams, null)).toMatchObject({
      maxPower: 400,
      avgPower: 1700 / 6,
    })
    expect(summarizeTrackMetrics(chart.points, streams, [index(20), index(40)])).toMatchObject({
      maxPower: 0,
      avgPower: 0,
    })
    expect(summarizeTrackMetrics(chart.points, streams, [index(40), index(80)])).toMatchObject({
      maxPower: null,
      avgPower: null,
    })
    const hiddenStreams = visibleTrackStreams(streams, (m) => m !== 'power')
    const hidden = buildChartTrack(buildAlignedTrack(hiddenStreams), hiddenStreams)
    expect(hidden.points.every((p) => p.power === null)).toBe(true)
    expect(hidden.points.some((p) => p.timeS === 16)).toBe(false)
  })

  it('keeps a future subsecond spike out of the selected peak and converts speed once', () => {
    const streams = [
      gps([0, 1, 2, 3], [0, 10, 20, 30]),
      stream('power', [
        { time: 0, power: 100 },
        { time: 1.4, power: 900 },
        { time: 3, power: 0 },
      ]),
      stream('speed', [
        { time: 0, vel: 8 },
        { time: 1.4, vel: 12 },
        { time: 3, vel: 5 },
      ]),
      stream('heart_rate', [
        { time: 0, hr: 120 },
        { time: 1, hr: 0 },
        { time: 1.4, hr: 175 },
      ]),
      stream('cadence', [
        { time: 0, cad: 60 },
        { time: 1.4, cad: 110 },
        { time: 3, cad: 0 },
      ]),
    ]
    const chart = buildChartTrack(buildAlignedTrack(streams), streams)
    expect(summarizeTrackMetrics(chart.points, streams, null)).toMatchObject({
      maxPower: 900,
      maxSpeedKmh: 43.2,
      maxHr: 175,
      maxCadence: 110,
    })
    const firstSecond = [chart.gpsIndices[0]!, chart.gpsIndices[1]!] as const
    expect(summarizeTrackMetrics(chart.points, streams, firstSecond)).toMatchObject({
      avgPower: 100,
      maxPower: 100,
      maxSpeedKmh: 28.8,
      maxHr: 120,
      maxCadence: 60,
    })
  })

  it('identifies a recorded maximum only for visible whole-ride speed', () => {
    const streams = [
      gps([0, 1, 2], [0, 10, 20]),
      stream('speed', [
        { time: 0, vel: 8 },
        { time: 1, vel: 12 },
        { time: 2, vel: 6 },
      ]),
    ]
    const points = buildAlignedTrack(streams)
    const recorded = {
      averagePower: null,
      averageHr: null,
      averageCadence: null,
      averageSpeed: 8,
      maxSpeed: 10,
    }
    expect(summarizeTrackMetrics(points, streams, null, recorded)).toMatchObject({
      maxSpeedKmh: 36,
      recordedSpeedPeak: true,
    })
    expect(summarizeTrackMetrics(points, streams, [0, 1], recorded).maxSpeedKmh).toBeCloseTo(43.2)
    expect(
      summarizeTrackMetrics(points, streams, null, { ...recorded, maxSpeed: 0 }).maxSpeedKmh,
    ).toBeCloseTo(43.2)
    expect(
      summarizeTrackMetrics(
        points.map((p) => ({ ...p, speedKmh: null })),
        streams,
        null,
        recorded,
      ).maxSpeedKmh,
    ).toBeNull()
  })

  it('excludes a GPS jump before scaling to the recorded distance', () => {
    const points = buildAlignedTrack([gps([0, 1, 2, 62, 63, 64], [0, 10, 20, 1020, 1030, 1040])], {
      distance: 40,
    })
    expect(points[2]!.distanceM).toBeCloseTo(20)
    expect(points[3]!.distanceM).toBeCloseTo(20)
    expect(movingSpeedKmh(points, null)).toBeCloseTo(36)
  })

  it('weights sparse measured power rather than the GPS-interpolated curve', () => {
    const seconds = Array.from({ length: 11 }, (_, i) => i)
    const power = stream('power', [
      { time: '1970-01-01T00:00:00Z', power: 100 },
      { time: '1970-01-01T00:00:10Z', power: 300 },
    ])
    const streams = [
      gps(
        seconds,
        seconds.map((t) => t * 10),
      ),
      power,
    ]
    const points = buildAlignedTrack(streams)
    expect(summarizeTrackMetrics(points, streams, null).avgPower).toBeCloseTo(1300 / 11)
    expect(summarizeTrackMetrics(points, streams, [2, 5]).avgPower).toBe(100)
    expect(computeSegmentStats(points, 2, 5, streams)?.avgPower).toBe(100)
    const hidden = points.map((p) => ({ ...p, power: null }))
    expect(summarizeTrackMetrics(hidden, streams, null).avgPower).toBeNull()
    const recorded = {
      averageSpeed: null,
      averagePower: 115,
      averageHr: null,
      averageCadence: null,
    }
    expect(summarizeTrackMetrics(points, streams, null, recorded).avgPower).toBe(115)
    expect(summarizeTrackMetrics(points, streams, [2, 5], recorded).avgPower).toBe(100)
    expect(summarizeTrackMetrics(hidden, streams, null, recorded).avgPower).toBeNull()
  })

  it('stops weighting the previous heart rate when the sensor reports zero', () => {
    const secs = Array.from({ length: 20 }, (_, i) => i)
    const hr = stream(
      'heart_rate',
      secs.map((i) => ({
        time: new Date(i * 1000).toISOString(),
        hr: i === 0 ? 180 : i < 10 ? 0 : 100,
      })),
    )
    const streams = [
      gps(
        secs,
        secs.map((t) => t * 10),
      ),
      hr,
    ]
    const points = buildAlignedTrack(streams)
    expect(summarizeTrackMetrics(points, streams, null).avgHr).toBeCloseTo(1180 / 11)
    expect(summarizeTrackMetrics(points, streams, [2, 5]).avgHr).toBeNull()
  })
})
