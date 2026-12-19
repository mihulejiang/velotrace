import { describe, expect, it } from 'vitest'

import {
  analyzeExplorerTiles,
  calculateAvgAndMax,
  calculateNormalizedPower,
  computeDailyTrainingLoads,
  computeDistanceFromWaypoints,
  computeEddingtonScore,
  computeHrZoneBreakdown,
  computePowerBests,
  downsampleSeries,
  computeRideLoad,
  tilesOfTrack,
} from '@/local/compute/metrics'
import { gzipCompress } from '@/local/db/crypto'
import { FIT_EPOCH_UNIX_SECONDS } from '@/local/parsers/fitDecoder'
import {
  parseActivityFileBytes,
  parseFitBytes,
  parseGpxBytes,
  parseTcxBytes,
} from '@/local/parsers/activityParsers'

describe('heart rate zones', () => {
  it.each([
    '</trkseg><trkseg>',
    '<trkpt lat="31" lon="120"><time>2026-01-01T00:00:04Z</time></trkpt>',
  ])('counts only measured HR on either side of %s', async (separator) => {
    const point = (i: number) =>
      `<trkpt lat="31" lon="120.00${i}"><time>2026-01-01T00:00:0${i}Z</time><extensions><hr>114</hr></extensions></trkpt>`
    const [ride] = await parseGpxBytes(
      new TextEncoder().encode(
        `<gpx version="1.1"><trk><trkseg>${point(0)}${separator}${point(8)}</trkseg></trk></gpx>`,
      ),
    )
    const zones = computeHrZoneBreakdown(ride!.streams.heart_rate!, 191, null)!
    expect(zones.zone_1).toEqual({ percent: 100, hr: '< 115', time_seconds: 2 })
    expect(zones.zone_2.hr).toBe('115 - 133')
  })

  it('weights the elapsed intervals and excludes dropouts, invalid values and pauses', () => {
    const zones = computeHrZoneBreakdown(
      [
        { time: 0, hr: 100 },
        { time: 10, hr: 150 },
        { time: 11, hr: 0 },
        { time: 100, hr: 180 },
        { time: 111, hr: 180 },
        { time: 116, hr: 180, segment_start: true },
      ],
      200,
      3600,
    )!
    expect(Object.values(zones).map((z) => z.time_seconds)).toEqual([10, 0, 1, 0, 3])
    expect(Object.values(zones).map((z) => z.percent)).toEqual([71.43, 0, 7.14, 0, 21.43])
  })

  it('orders UTC samples, counts duplicate timestamps once and respects missing readings', () => {
    const zones = computeHrZoneBreakdown(
      [
        { time: '2026-01-01T08:00:08+08:00', hr: 180 },
        { time: '2026-01-01T00:00:00', hr: 160 },
        { time: '2026-01-01T00:00:00Z', hr: 110 },
        { time: '2026-01-01T00:00:04Z', hr: null },
        { time: 'bad', hr: 160 },
        { hr: 160 },
      ],
      200,
      null,
    )!
    expect(Object.values(zones).map((z) => z.time_seconds)).toEqual([4, 0, 0, 0, 1])
    expect(Object.values(zones).map((z) => z.percent)).toEqual([80, 0, 0, 0, 20])
  })

  it('caps timed coverage and never infers a duration for untimed samples', () => {
    const samples = [
      { time: 0, hr: 100 },
      { time: 6, hr: 180 },
      { time: 12, hr: 0 },
    ]
    const timed = computeHrZoneBreakdown(samples, 200, 10)!
    expect(Object.values(timed).map((z) => z.time_seconds)).toEqual([5, 0, 0, 0, 5])
    const untimed = computeHrZoneBreakdown([{ hr: 100 }, { hr: 180 }], 200, 3600)!
    expect(untimed.zone_1).toMatchObject({ percent: 50, time_seconds: 0 })
    expect(untimed.zone_5).toMatchObject({ percent: 50, time_seconds: 0 })
    expect(computeHrZoneBreakdown([{ hr: 0 }, { hr: -1 }, { hr: NaN }], 200, 90)).toBeNull()
  })
})

/** Builds a minimal, valid FIT binary file for unit testing (LE or BE, multi-session, compressed timestamps). */
function buildTestFitBinary(options: {
  bigEndian?: boolean
  compressedRecords?: boolean
  sessions: Array<{
    sport: number
    subSport: number
    startUnix: number
    durationSec: number
    distanceM: number
    records: Array<{
      offsetSec: number
      eventBefore?: [event: number, eventType: number]
      lat?: number
      lon?: number
      ele?: number
      hr?: number
      power?: number
      cad?: number
      speed?: number
    }>
  }>
  manufacturer?: number
  product?: number
  productName?: string
  omitDeviceIndex?: boolean
  localTimestampOffsetSec?: number
  workoutName?: string
}): Uint8Array {
  const le = !options.bigEndian
  const chunks: number[] = []
  const pushU8 = (v: number) => chunks.push(v & 0xff)
  const pushU16 = (v: number) => {
    const buf = new ArrayBuffer(2)
    new DataView(buf).setUint16(0, v, le)
    chunks.push(...new Uint8Array(buf))
  }
  const pushU32 = (v: number) => {
    const buf = new ArrayBuffer(4)
    new DataView(buf).setUint32(0, v >>> 0, le)
    chunks.push(...new Uint8Array(buf))
  }
  const pushI32 = (v: number) => {
    const buf = new ArrayBuffer(4)
    new DataView(buf).setInt32(0, v | 0, le)
    chunks.push(...new Uint8Array(buf))
  }
  const pushStr = (s: string, size: number) => {
    const encoded = new TextEncoder().encode(s)
    for (let i = 0; i < size; i += 1) {
      chunks.push(i < encoded.length ? encoded[i]! : 0)
    }
  }
  const writeDef = (
    localId: number,
    globalMsgNum: number,
    fields: Array<[number, number, number]>,
  ) => {
    pushU8(0x40 | (localId & 0x0f))
    pushU8(0) // reserved
    pushU8(le ? 0 : 1) // arch
    pushU16(globalMsgNum)
    pushU8(fields.length)
    for (const [defNum, size, baseType] of fields) {
      pushU8(defNum)
      pushU8(size)
      pushU8(baseType)
    }
  }

  // file_id (global 0) on local 0
  writeDef(0, 0, [
    [0, 1, 0x00], // type
    [1, 2, 0x84], // manufacturer
    [2, 2, 0x84], // product
  ])
  pushU8(0)
  pushU8(4) // activity
  pushU16(options.manufacturer ?? 1) // garmin
  pushU16(options.product ?? 3843)

  if (options.productName) {
    // device_info (global 23) on local 4
    if (options.omitDeviceIndex) {
      writeDef(4, 23, [[27, 20, 0x07]])
      pushU8(4)
      pushStr(options.productName, 20)
    } else {
      writeDef(4, 23, [
        [0, 1, 0x02], // device_index = 0 (creator)
        [27, 20, 0x07], // product_name
      ])
      pushU8(4)
      pushU8(0)
      pushStr(options.productName, 20)
    }
  }

  if (options.workoutName) {
    // workout (global 26) on local 5
    writeDef(5, 26, [[8, 24, 0x07]])
    pushU8(5)
    pushStr(options.workoutName, 24)
  }

  // record (global 20) on local 1 (normal) and local 2 (compressed timestamp without field 253)
  writeDef(1, 20, [
    [253, 4, 0x86], // timestamp
    [0, 4, 0x85], // lat
    [1, 4, 0x85], // lon
    [78, 4, 0x86], // enhanced_altitude
    [3, 1, 0x02], // hr
    [4, 1, 0x02], // cad
    [7, 2, 0x84], // power
    [73, 4, 0x86], // enhanced_speed
  ])
  if (options.compressedRecords) {
    writeDef(2, 20, [
      [0, 4, 0x85],
      [1, 4, 0x85],
      [78, 4, 0x86],
      [3, 1, 0x02],
      [4, 1, 0x02],
      [7, 2, 0x84],
      [73, 4, 0x86],
    ])
  }

  const degToSemi = (deg: number) => Math.round((deg * 2_147_483_648) / 180)
  for (const s of options.sessions) {
    s.records.forEach((r, idx) => {
      const fitTs = s.startUnix + r.offsetSec - FIT_EPOCH_UNIX_SECONDS
      if (r.eventBefore) {
        // event (global 21) on local 7
        writeDef(7, 21, [
          [253, 4, 0x86],
          [0, 1, 0x00],
          [1, 1, 0x00],
        ])
        pushU8(7)
        pushU32(fitTs)
        pushU8(r.eventBefore[0])
        pushU8(r.eventBefore[1])
      }
      if (options.compressedRecords && idx > 0) {
        pushU8(0x80 | (2 << 5) | (fitTs & 0x1f))
      } else {
        pushU8(1)
        pushU32(fitTs)
      }
      pushI32(r.lat !== undefined ? degToSemi(r.lat) : 0x7fffffff)
      pushI32(r.lon !== undefined ? degToSemi(r.lon) : 0x7fffffff)
      pushU32(r.ele !== undefined ? Math.round((r.ele + 500) * 5) : 0xffffffff)
      pushU8(r.hr !== undefined ? r.hr : 0xff)
      pushU8(r.cad !== undefined ? r.cad : 0xff)
      pushU16(r.power !== undefined ? r.power : 0xffff)
      pushU32(r.speed !== undefined ? Math.round(r.speed * 1000) : 0xffffffff)
    })
  }

  // session (global 18) on local 3
  writeDef(3, 18, [
    [2, 4, 0x86], // start_time
    [5, 1, 0x00], // sport
    [6, 1, 0x00], // sub_sport
    [7, 4, 0x86], // total_elapsed_time * 1000
    [8, 4, 0x86], // total_timer_time * 1000
    [9, 4, 0x86], // total_distance * 100
    [11, 2, 0x84], // total_calories
  ])
  for (const s of options.sessions) {
    pushU8(3)
    pushU32(s.startUnix - FIT_EPOCH_UNIX_SECONDS)
    pushU8(s.sport)
    pushU8(s.subSport)
    pushU32(Math.round(s.durationSec * 1000))
    pushU32(Math.round(s.durationSec * 1000))
    pushU32(Math.round(s.distanceM * 100))
    pushU16(420)
  }

  if (options.localTimestampOffsetSec !== undefined && options.sessions.length > 0) {
    const refUnix = options.sessions[0]!.startUnix
    const fitUtc = refUnix - FIT_EPOCH_UNIX_SECONDS
    // activity (global 34) on local 6
    writeDef(6, 34, [
      [253, 4, 0x86], // timestamp (UTC)
      [5, 4, 0x86], // local_timestamp
    ])
    pushU8(6)
    pushU32(fitUtc)
    pushU32(fitUtc + options.localTimestampOffsetSec)
  }

  // 14-byte FIT header + data + 2-byte CRC placeholder
  const header = new Uint8Array(14)
  const hv = new DataView(header.buffer)
  header[0] = 14
  header[1] = 0x20
  hv.setUint16(2, 2140, true)
  hv.setUint32(4, chunks.length, true)
  header[8] = 0x2e // '.'
  header[9] = 0x46 // 'F'
  header[10] = 0x49 // 'I'
  header[11] = 0x54 // 'T'

  const out = new Uint8Array(14 + chunks.length + 2)
  out.set(header, 0)
  out.set(chunks, 14)
  return out
}

type TimedPoint = [time: string, lat: number, lon: number]

function gpxTrack(points: TimedPoint[]) {
  const body = points
    .map(
      ([time, lat, lon]) =>
        `<trkpt lat="${lat}" lon="${lon}"><time>${time}</time><extensions><hr>150</hr></extensions></trkpt>`,
    )
    .join('')
  return new TextEncoder().encode(`<gpx><trk><trkseg>${body}</trkseg></trk></gpx>`)
}

function tcxActivity(points: TimedPoint[], lapStart = '', id = '') {
  const body = points
    .map(
      ([time, lat, lon]) =>
        `<Trackpoint><Time>${time}</Time><Position><LatitudeDegrees>${lat}</LatitudeDegrees><LongitudeDegrees>${lon}</LongitudeDegrees></Position><HeartRateBpm><Value>150</Value></HeartRateBpm></Trackpoint>`,
    )
    .join('')
  const activityId = id ? `<Id>${id}</Id>` : ''
  return `<Activity Sport="Biking">${activityId}<Lap StartTime="${lapStart}"><Track>${body}</Track></Lap></Activity>`
}

function tcxFile(...activities: string[]) {
  return new TextEncoder().encode(
    `<TrainingCenterDatabase><Activities>${activities.join('')}</Activities></TrainingCenterDatabase>`,
  )
}

describe('activity time and GPS integrity', () => {
  it.each([
    ['+05:30', 'UTC+05:30', '2026-08-14T19:00:00Z'],
    ['+0800', 'UTC+08:00', '2026-08-14T16:30:00Z'],
    ['-0400', 'UTC-04:00', '2026-08-15T04:30:00Z'],
    ['Z', 'Asia/Tokyo', '2026-08-15T00:30:00Z'],
    ['+00:00', 'Asia/Tokyo', '2026-08-15T00:30:00Z'],
    ['-00:00', 'Asia/Tokyo', '2026-08-15T00:30:00Z'],
    ['', 'Asia/Tokyo', '2026-08-15T00:30:00Z'],
  ] as const)(
    'uses the first valid GPX timestamp with suffix "%s"',
    async (suffix, timezone, start) => {
      const [ride] = await parseGpxBytes(
        gpxTrack([
          ['bad+02:00', 31, 121],
          [`2026-08-15T00:30:00${suffix}`, 31, 121],
          [new Date(Date.parse(start) + 1000).toISOString(), 31.0001, 121],
        ]),
        { defaultTimezone: 'Asia/Tokyo' },
      )
      expect(ride!.activity).toMatchObject({
        timezone,
        start_time: start,
        local_date: '2026-08-15',
      })
    },
  )

  it('uses the first explicit non-zero TCX offset, including later trackpoints and lap-only recordings', async () => {
    const rides = await parseTcxBytes(
      tcxFile(
        tcxActivity([
          ['bad+01:00', 31, 121],
          ['2026-08-15T23:30:00-0400', 31, 121],
        ]),
        tcxActivity([['2026-08-15T00:30:00+05:30', 31, 121]]),
        tcxActivity([
          ['2026-08-15T23:30:00Z', 31, 121],
          ['2026-08-16T03:30:01+04:00', 31.0001, 121],
        ]),
        tcxActivity([['2026-08-15T23:30:00Z', 31, 121]], '2026-08-15T23:30:00+00:00'),
        tcxActivity([], '2026-08-15T00:30:00+08:00'),
      ),
      { defaultTimezone: 'Asia/Tokyo' },
    )
    expect(rides.map(({ activity }) => [activity.timezone, activity.local_date])).toEqual([
      ['UTC-04:00', '2026-08-15'],
      ['UTC+05:30', '2026-08-15'],
      ['UTC+04:00', '2026-08-16'],
      ['Asia/Tokyo', '2026-08-16'],
      ['UTC+08:00', '2026-08-15'],
    ])
  })

  it('preserves TCX Id or Lap offsets when the track is recorded in UTC', async () => {
    const points: TimedPoint[] = [['2026-08-14T16:30:00Z', 31, 121]]
    const lapStart = '2026-08-15T00:30:00+08:00'
    const rides = await parseTcxBytes(
      tcxFile(
        tcxActivity(points, lapStart),
        tcxActivity(points, lapStart, '2026-08-14T12:30:00-04:00'),
      ),
      { defaultTimezone: 'UTC' },
    )
    expect(rides.map(({ activity }) => [activity.timezone, activity.local_date])).toEqual([
      ['UTC+08:00', '2026-08-15'],
      ['UTC-04:00', '2026-08-14'],
    ])
  })

  it.each(['GPX', 'TCX'])(
    'removes invalid %s positions before speed, distance and lap calculations, retaining telemetry',
    async (kind) => {
      const points: TimedPoint[] = [
        ['2026-08-15T00:30:00Z', 0, 0],
        ['2026-08-15T00:30:01Z', 0, 121],
        ['2026-08-15T00:30:02Z', -0.0000001, 0.0000001],
        ['2026-08-15T00:30:03Z', 91, 121],
        ['2026-08-15T00:30:04Z', 0, -181],
        ['2026-08-15T00:30:05Z', Infinity, 121],
        ['2026-08-15T00:30:06Z', 0, 121.0001],
        ['2026-08-15T00:30:07Z', -91, 121],
      ]
      const [ride] =
        kind === 'GPX'
          ? await parseGpxBytes(gpxTrack(points))
          : await parseTcxBytes(tcxFile(tcxActivity(points)))
      expect(ride!.streams.lat_lon?.map((p) => [p.lat, p.lon])).toEqual([
        [0, 121],
        [0, 121.0001],
      ])
      expect(ride!.streams.heart_rate).toHaveLength(points.length)
      expect(ride!.activity.distance).toBe(11)
      expect(ride!.streams.speed?.every((p) => p.vel < 3)).toBe(true)
      expect(ride!.streams.speed?.find((p) => p.time.endsWith('00:30:06'))?.vel).toBeCloseTo(
        2.23,
        1,
      )
      const lapLatitude = kind === 'TCX' ? null : 0
      expect(ride!.laps[0]).toMatchObject({
        start_position_lat: lapLatitude,
        end_position_lat: lapLatitude,
      })
    },
  )

  it.each([
    { seconds: [10, 8], duration: 0 },
    { seconds: [10, 12, 11, 13, 13, 9], duration: 3 },
  ])('clamps GPX clock rollback for $seconds', async ({ seconds, duration }) => {
    const start = Date.parse('2026-08-15T00:30:00Z')
    const [ride] = await parseGpxBytes(
      gpxTrack(
        seconds.map((s, i) => [new Date(start + s * 1000).toISOString(), 31 + i * 0.0001, 121]),
      ),
    )
    expect(ride!.activity).toMatchObject({
      total_elapsed_time: duration,
      total_timer_time: duration,
      end_time: `2026-08-15T00:30:${10 + duration}Z`,
    })
    expect(ride!.laps[0]!.total_elapsed_time).toBeGreaterThanOrEqual(0)
  })

  it.each([1, 4, 8, 9])(
    'splits FIT timer event %i and skips invalid fixes across the pause',
    async (eventType) => {
      const bytes = buildTestFitBinary({
        sessions: [
          {
            sport: 2,
            subSport: 0,
            startUnix: Date.parse('2026-08-15T00:30:00Z') / 1000,
            durationSec: 7,
            distanceM: 0,
            records: [
              { offsetSec: 0, lat: 31, lon: 121, hr: 144 },
              { offsetSec: 1, lat: 31.0001, lon: 121, eventBefore: [3, eventType] },
              { offsetSec: 2, eventBefore: [0, eventType] },
              { offsetSec: 3, lat: 0, lon: 0, hr: 144, eventBefore: [0, 0] },
              { offsetSec: 4, lat: 91, lon: 121 },
              { offsetSec: 5, lat: 50, lon: -1 },
              { offsetSec: 6, lat: 50.0001, lon: -1 },
            ],
          },
        ],
      })
      const [ride] = await parseFitBytes(bytes)
      expect(ride!.streams.lat_lon?.map((p) => Boolean(p.segment_start))).toEqual([
        false,
        false,
        true,
        false,
      ])
      expect(ride!.activity.distance).toBe(22)
      expect(ride!.streams.speed?.map((p) => Math.round(p.vel))).toEqual([0, 11, 0, 11])
      expect(ride!.activity.average_hr).toBe(144)
      expect(ride!.streams.heart_rate?.at(-1)?.segment_start).toBe(true)
    },
  )
})

describe('FIT, GPX, and TCX parsers + metrics consistency', () => {
  it('sums distances only within continuous GPS segments', () => {
    const first = [
      { lat: 31, lon: 121 },
      { lat: 31.0001, lon: 121 },
    ]
    const second = [
      { lat: 50, lon: -1, segment_start: true },
      { lat: 50.0001, lon: -1 },
    ]
    expect(computeDistanceFromWaypoints([...first, ...second])).toBeCloseTo(
      computeDistanceFromWaypoints(first) + computeDistanceFromWaypoints(second),
      6,
    )
  })

  it('decodes FIT with power, HR dropouts, big-endian, compressed timestamps, and VeloRealm identity', async () => {
    const startUnix = Math.floor(Date.parse('2026-12-01T08:00:00Z') / 1000)
    const records = Array.from({ length: 60 }, (_, i) => ({
      offsetSec: i,
      lat: 31.23 + i * 0.0001,
      lon: 121.47 + i * 0.0001,
      ele: 10 + i * 0.5,
      hr: i === 5 ? 0 : 150, // 0 bpm sensor dropout must be excluded from avg HR
      cad: 88,
      power: i < 30 ? 200 : 300,
      speed: 8.5,
    }))
    const fitBytes = buildTestFitBinary({
      bigEndian: true,
      compressedRecords: true,
      manufacturer: 255,
      product: 0,
      productName: 'VeloRealm Desktop',
      workoutName: 'Threshold Climb',
      sessions: [
        {
          sport: 2, // cycling
          subSport: 58, // virtual_activity -> virtual_ride
          startUnix,
          durationSec: 60,
          distanceM: 510,
          records,
        },
      ],
    })

    const payloads = await parseFitBytes(fitBytes, { defaultTimezone: 'Asia/Shanghai' })
    expect(payloads).toHaveLength(1)
    const p = payloads[0]!
    expect(p.activity.name).toBe('Threshold Climb')
    expect(p.activity.activity_type).toBe('virtual_ride')
    expect(p.activity.tracker_manufacturer).toBe('VeloRealm')
    expect(p.activity.tracker_model).toBe('VeloRealm Desktop')
    expect(p.activity.average_hr).toBe(150) // 0 bpm dropout excluded
    expect(p.activity.average_power).toBe(250)
    expect(p.activity.max_power).toBe(300)
    expect(p.activity.normalized_power).toBeGreaterThan(250)
    expect(p.powerBests[1]).toBe(300)
    expect(p.powerBests[30]).toBe(300)
    expect(p.powerBests[60]).toBe(250)
    expect(p.explorerTiles.length).toBeGreaterThanOrEqual(1)
  })

  it('decodes multi-session FIT and indoor no-GPS FIT cleanly', async () => {
    const start1 = Math.floor(Date.parse('2026-12-02T07:00:00Z') / 1000)
    const start2 = start1 + 600
    const fitBytes = buildTestFitBinary({
      sessions: [
        {
          sport: 2,
          subSport: 6, // indoor_cycling -> indoor_ride
          startUnix: start1,
          durationSec: 120,
          distanceM: 1200,
          records: Array.from({ length: 10 }, (_, i) => ({
            offsetSec: i * 10,
            hr: 140,
            power: 220,
          })),
        },
        {
          sport: 2,
          subSport: 46, // gravel_cycling -> gravel_ride
          startUnix: start2,
          durationSec: 120,
          distanceM: 1500,
          records: Array.from({ length: 10 }, (_, i) => ({
            offsetSec: i * 10,
            hr: 160,
          })),
        },
      ],
    })

    const payloads = await parseFitBytes(fitBytes)
    expect(payloads).toHaveLength(2)
    expect(payloads[0]!.activity.activity_type).toBe('indoor_ride')
    expect(payloads[0]!.streams.lat_lon).toBeUndefined()
    expect(payloads[0]!.activity.average_power).toBe(220)
    expect(payloads[1]!.activity.activity_type).toBe('gravel_ride')
    expect(payloads[1]!.activity.average_power).toBeNull()
    expect(payloads[1]!.activity.average_hr).toBe(160)
    expect(payloads[0]!.dedupKey).not.toBe(payloads[1]!.dedupKey)
  })

  it('parses GPX preserving 0W coasting, excluding recording pauses, and decompressing .gpx.gz', async () => {
    // 20s active (0..19) at 200W, then a 120s pause, then 20s active (140..159) at 0W coasting.
    const pts: string[] = []
    const baseMs = Date.parse('2026-12-03T06:00:00Z')
    for (let i = 0; i < 20; i += 1) {
      const iso = new Date(baseMs + i * 1000).toISOString()
      pts.push(
        `<trkpt lat="${(31.2 + i * 0.0001).toFixed(6)}" lon="121.45"><ele>${(20 + i * 0.5).toFixed(1)}</ele><time>${iso}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>155</gpxtpx:hr><gpxtpx:cad>85</gpxtpx:cad><gpxtpx:atemp>18</gpxtpx:atemp></gpxtpx:TrackPointExtension><power>200</power></extensions></trkpt>`,
      )
    }
    for (let i = 0; i < 20; i += 1) {
      const iso = new Date(baseMs + (140 + i) * 1000).toISOString()
      pts.push(
        `<trkpt lat="${(31.202 + i * 0.0001).toFixed(6)}" lon="121.45"><ele>${(30 + i * 0.5).toFixed(1)}</ele><time>${iso}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>145</gpxtpx:hr><gpxtpx:cad>0</gpxtpx:cad></gpxtpx:TrackPointExtension><power>0</power></extensions></trkpt>`,
      )
    }
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <trk>
    <name>Pause &amp; Coasting Ride</name>
    <type>cycling</type>
    <trkseg>${pts.join('')}</trkseg>
  </trk>
</gpx>`

    const gpxBytes = new TextEncoder().encode(gpx)
    const [parsed] = await parseGpxBytes(gpxBytes, { defaultTimezone: 'Asia/Shanghai' })
    expect(parsed).toBeDefined()
    expect(parsed!.activity.name).toBe('Pause & Coasting Ride')
    expect(parsed!.activity.activity_type).toBe('ride')
    // Elapsed is 159s, but pause gap (121s > 15s) is excluded from moving time (19 + 19 = 38s).
    expect(parsed!.activity.total_elapsed_time).toBe(159)
    expect(parsed!.activity.total_timer_time).toBe(38)
    // Average speed uses moving distance / moving time, not elapsed time.
    expect(parsed!.activity.average_speed!).toBeCloseTo(
      parsed!.activity.distance / parsed!.activity.total_timer_time!,
      1,
    )
    // 0W coasting samples MUST be retained in average power (~100W, not 200W!).
    expect(parsed!.activity.average_power).toBeGreaterThan(95)
    expect(parsed!.activity.average_power).toBeLessThan(110)
    expect(parsed!.streams.temperature).toHaveLength(20)
    expect(parsed!.laps.length).toBeGreaterThanOrEqual(1)

    // Verify transparent .gpx.gz decompression produces identical parsed output.
    const gzBytes = await gzipCompress(gpxBytes)
    const { payloads: gzPayloads, fileExt } = await parseActivityFileBytes(gzBytes, 'ride.gpx.gz', {
      defaultTimezone: 'Asia/Shanghai',
    })
    expect(fileExt).toBe('gpx')
    expect(gzPayloads[0]!.activity.distance).toBe(parsed!.activity.distance)
    expect(gzPayloads[0]!.dedupKey).toBe(parsed!.dedupKey)
  })

  it('parses TCX with TPX Watts, HeartRateBpm, Cadence, and laps', async () => {
    const baseMs = Date.parse('2026-12-04T09:00:00Z')
    const tps = Array.from({ length: 40 }, (_, i) => {
      const iso = new Date(baseMs + i * 1000).toISOString()
      return `<Trackpoint>
        <Time>${iso}</Time>
        <Position><LatitudeDegrees>${(31.25 + i * 0.0001).toFixed(6)}</LatitudeDegrees><LongitudeDegrees>121.48</LongitudeDegrees></Position>
        <AltitudeMeters>${(15 + i * 0.2).toFixed(1)}</AltitudeMeters>
        <HeartRateBpm><Value>162</Value></HeartRateBpm>
        <Cadence>90</Cadence>
        <Extensions><ns3:TPX xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><ns3:Watts>240</ns3:Watts><ns3:Speed>9.0</ns3:Speed></ns3:TPX></Extensions>
      </Trackpoint>`
    }).join('')

    const tcx = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase>
  <Activities>
    <Activity Sport="Biking">
      <Notes>TCX Tempo</Notes>
      <Lap StartTime="2026-12-04T09:00:00Z">
        <TotalTimeSeconds>39</TotalTimeSeconds>
        <DistanceMeters>430</DistanceMeters>
        <Calories>45</Calories>
        <Track>${tps}</Track>
      </Lap>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`

    const [parsed] = await parseTcxBytes(new TextEncoder().encode(tcx))
    expect(parsed!.activity.name).toBe('TCX Tempo')
    expect(parsed!.activity.activity_type).toBe('ride')
    expect(parsed!.activity.distance).toBe(430)
    expect(parsed!.activity.calories).toBe(45)
    expect(parsed!.activity.average_hr).toBe(162)
    expect(parsed!.activity.average_power).toBe(240)
    expect(parsed!.activity.normalized_power).toBe(240)
    expect(parsed!.laps).toHaveLength(1)
    expect(parsed!.laps[0]!.avg_power).toBe(240)
  })

  it('matches backend formulas for 30s NP, power bests, CTL/ATL/TSB, explorer tiles, and Eddington', () => {
    // 1. 30s NP + 1Hz average
    const baseMs = Date.parse('2026-12-01T10:00:00Z')
    const powerStream = Array.from({ length: 60 }, (_, i) => ({
      time: new Date(baseMs + i * 1000).toISOString().slice(0, 19),
      power: i < 30 ? 100 : 300,
    }))
    expect(calculateAvgAndMax(powerStream, 'power').avg).toBeCloseTo(200, 5)
    const np = calculateNormalizedPower(powerStream)
    expect(np).toBeGreaterThan(215)
    expect(np).toBeLessThan(240)

    const bests = computePowerBests(powerStream)
    expect(bests[1]).toBe(300)
    expect(bests[30]).toBe(300)
    expect(bests[60]).toBe(200)
    expect(bests[120]).toBeUndefined()

    // 2. Power TSS vs HR TRIMP load + CTL/ATL/TSB
    const pwLoad = computeRideLoad(
      { timerSeconds: 3600, normalizedPower: 250, averageHr: 165 },
      { ftp: 250, maxHr: 190, restingHr: 55 },
    )
    expect(pwLoad).toEqual({ load: 100, intensityFactor: 1, source: 'power' })

    const hrLoad = computeRideLoad(
      { timerSeconds: 3600, normalizedPower: null, averageHr: 171 },
      { ftp: 250, maxHr: 190, restingHr: 55 },
    )
    expect(hrLoad?.source).toBe('heart_rate')
    // 171 bpm == 0.9 * 190 (threshold HR) for 1 hour -> exactly 100 TSS equivalent!
    expect(hrLoad?.load).toBeCloseTo(100, 5)

    const loadsMap = new Map<string, number>([['2026-12-01', 100]])
    const daily = computeDailyTrainingLoads(loadsMap, '2026-12-01', '2026-12-02')
    expect(daily).toEqual([
      { date: '2026-12-01', load: 100, fitness: 2.4, fatigue: 14.3, form: 0 },
      { date: '2026-12-02', load: 0, fitness: 2.3, fatigue: 12.2, form: -11.9 },
    ])

    // 3. Explorer tiles: 4x4 grid has 16 tiles, max square = 4, inner 2x2 cluster = 4
    const grid: Array<[number, number]> = []
    for (let x = 100; x < 104; x += 1) {
      for (let y = 200; y < 204; y += 1) {
        grid.push([x, y])
      }
    }
    const analysis = analyzeExplorerTiles(grid)
    expect(analysis.tiles).toHaveLength(16)
    expect(analysis.clusterTiles).toHaveLength(4)
    expect(analysis.square).toEqual({ x: 100, y: 200, size: 4 })
    expect(
      tilesOfTrack([
        [121.47, 31.23],
        [121.49, 31.24],
      ]).length,
    ).toBeGreaterThanOrEqual(2)

    // 4. Eddington number: 3 days of >= 3 km -> E = 3, next target = 4
    const ed = computeEddingtonScore([5000, 3500, 3100, 2000], 'km')
    expect(ed.number).toBe(3)
    expect(ed.next_target).toBe(4)
    expect(ed.days_at_next).toBe(1)
    expect(ed.days_needed).toBe(3)
  })

  it('derives FIT timezone from local_timestamp, accepts omitted device_index, and skips zero-speed pace points', async () => {
    // 2026-12-01T18:00:00Z + 8h = 2026-12-02T02:00:00 in UTC+8 (local_date rolls to Dec 2)
    const startUnix = Math.floor(Date.parse('2026-12-01T18:00:00Z') / 1000)
    const fitBytes = buildTestFitBinary({
      manufacturer: 255,
      product: 0,
      productName: 'VeloRealm App',
      omitDeviceIndex: true,
      localTimestampOffsetSec: 8 * 3600,
      sessions: [
        {
          sport: 2,
          subSport: 58,
          startUnix,
          durationSec: 10,
          distanceM: 100,
          records: [
            { offsetSec: 0, speed: 0 },
            { offsetSec: 1, speed: 10 },
            { offsetSec: 2, speed: 0 },
          ],
        },
      ],
    })

    const [parsed] = await parseFitBytes(fitBytes, { defaultTimezone: 'UTC' })
    expect(parsed).toBeDefined()
    expect(parsed!.activity.timezone).toBe('Etc/GMT-8')
    expect(parsed!.activity.local_date).toBe('2026-12-02')
    expect(parsed!.activity.tracker_manufacturer).toBe('VeloRealm')
    expect(parsed!.activity.tracker_model).toBe('VeloRealm App')
    // Speed stream retains all 3 points, while pace stream omits stopped (0 m/s) samples.
    expect(parsed!.streams.speed).toHaveLength(3)
    expect(parsed!.streams.pace).toHaveLength(1)
    expect(parsed!.streams.pace![0]!.pace).toBeCloseTo(0.1, 5)
  })
})

// Same cases as the backend's TestDownsampleSeries, so the two engines draw the same card.
describe('downsampleSeries', () => {
  it('averages equal shares of the samples', () => {
    expect(downsampleSeries([100, 200, 300, 400, 500, 600], 3)).toEqual([150, 350, 550])
  })

  it('keeps a short series whole and rounds halves to even like Python', () => {
    expect(downsampleSeries([100.4, 199.6], 96)).toEqual([100, 200])
    expect(downsampleSeries([100, 101, 102, 103], 2)).toEqual([100, 102])
  })

  it('leaves a gap for a share without readings', () => {
    expect(downsampleSeries([100, 120, null, null, 200, 220], 3)).toEqual([110, null, 210])
  })

  it('gives no outline for too few readings', () => {
    expect(downsampleSeries([], 96)).toEqual([])
    expect(downsampleSeries([null, 150, null], 96)).toEqual([])
  })
})
