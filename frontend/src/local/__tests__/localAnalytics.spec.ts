import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchRideWindows } from '@/features/heatmap/services/footprintPhotos'
import { isTakenDuringRide } from '@/features/heatmap/utils/photoImport'
import { gpsTrack, resolveMaxHeartRate, simplifyGpsTrack } from '@/local/compute/metrics'
import { isValidGpsPoint } from '@/utils/validation'
import { LocalDatabase, LOCAL_USER_ID } from '@/local/db/database'
import { MemoryLocalSqlDriver } from '@/local/db/driver'
import { buildLocalRequest } from '@/local/handlers/httpHelpers'
import { LocalApiEngine } from '@/local/router'
import { ifMatchHeaders } from '@/services/ifMatch'
import type { Schemas } from '@/types'

import { NodeSqliteDriver } from './nodeSqliteDriver'

describe('local GPS and max heart rate calculations', () => {
  afterEach(() => vi.useRealTimers())

  it('excludes invalid fixes from the GPS file including legacy streams with Null Island', () => {
    const samples = [
      { lat: 0, lon: 0 },
      { lat: 0.0000009, lon: -0.0000009 },
      { lat: -90, lon: 180 },
      { lat: 90, lon: -180 },
      { lat: 0, lon: 0.000001 },
      { lat: Infinity, lon: 45 },
      { lat: 5, lon: NaN },
      { lat: -91, lon: 100 },
      { lat: 62, lon: 181 },
    ]
    expect(gpsTrack(samples.map((p) => ({ ...p, time: '2026-01-01T00:00:00Z' }))).points).toEqual([
      [180, -90],
      [-180, 90],
      [0.000001, 0],
    ])
    expect(isValidGpsPoint(null, 90)).toBe(false)
    expect(isValidGpsPoint(55, null)).toBe(false)
  })

  it.each([150, 600])(
    'reserves exact fixes for short and singleton segments at %i points',
    (max) => {
      const points: [number, number][] = Array.from({ length: 2000 }, (_, i) => [
        10.00000123 + i * 0.00009,
        1,
      ])
      points.push([11.00000432, 1], [11.00100678, 1], [12.00000321, 2])
      const track = simplifyGpsTrack({ points, breaks: [2000, 2002] }, max)
      expect(track.points).toHaveLength(max)
      expect(track.points[0]).toEqual(points[0])
      expect(track.breaks).toEqual([max - 3, max - 1])
      expect(track.points.slice(-3)).toEqual(points.slice(-3))
    },
  )

  it('omits whole inner lines without joining their neighbours when segments exceed the budget', () => {
    const points: [number, number][] = Array.from({ length: 80 }, (_, i) => [i / 100, 40])
    const breaks = Array.from({ length: 39 }, (_, i) => (i + 1) * 2)
    const track = simplifyGpsTrack({ points, breaks }, 20)
    expect(track.points[0]).toEqual(points[0])
    expect(track.points.at(-1)).toEqual(points.at(-1))
    expect(track.breaks).toEqual(breaks.slice(0, 9))
    for (let i = 1; i < track.points.length; i += 2)
      expect(track.points[i]![0] - track.points[i - 1]![0]).toBeCloseTo(0.01)
  })

  it('prefers a stored maximum, otherwise counts birthdays in the profile timezone', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-31T20:00:00Z'))
    expect(resolveMaxHeartRate(182, '1986-06-01', 'UTC')).toBe(182)
    expect(resolveMaxHeartRate(null, null, 'UTC')).toBeNull()
    expect(resolveMaxHeartRate(null, '1986-06-01', 'UTC')).toBe(181)
    expect(resolveMaxHeartRate(null, '1986-06-01', 'UTC+05:30')).toBe(180)
    expect(resolveMaxHeartRate(null, '1986-06-01', 'Asia/Shanghai')).toBe(180)
    expect(resolveMaxHeartRate(0, '1986-06-01', 'America/Los_Angeles')).toBe(181)
  })
})

const photosPath = '/activities/heatmap/photos'
const trainingPath = '/activities/summaries/training-load'
const png = [
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 2, 128, 0, 0, 1, 224,
]
const webp = [82, 73, 70, 70, 22, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56]

describe('local analytics endpoints', () => {
  let driver: NodeSqliteDriver
  let db: LocalDatabase
  let engine: LocalApiEngine

  beforeEach(async () => {
    driver = new NodeSqliteDriver()
    db = new LocalDatabase(driver)
    await db.init()
    engine = new LocalApiEngine(db)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    driver.cleanup()
  })

  function request(path: string, init?: RequestInit) {
    return engine.handleRequest(buildLocalRequest('http://local.velotrace/api/v1' + path, init))
  }

  async function ride(
    id: string,
    start = '2026-06-01T18:00:00Z',
    end = '2026-06-01T19:00:00Z',
    { hidden = false, timezone = 'UTC+05:30', type = 'ride' } = {},
  ) {
    await db.execute(
      `INSERT INTO activities (
        id, user_id, name, activity_type, visibility, is_hidden, start_time, end_time, timezone,
        local_date, privacy_json, created_at, updated_at, field_clocks_json, has_gps,
        distance, elevation_gain, total_timer_time, average_hr
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        LOCAL_USER_ID,
        id,
        type,
        'private',
        hidden ? 1 : 0,
        start,
        end,
        timezone,
        start.slice(0, 10),
        '{}',
        start,
        start,
        '{}',
        1,
        125,
        20,
        3600,
        162,
      ],
    )
  }

  async function uploadPhoto(bytes: number[], meta: object = {}, name = 'shot.jpg') {
    const form = new FormData()
    form.append('files', new File([new Uint8Array(bytes)], name))
    form.append(
      'metadata',
      JSON.stringify([
        { latitude: 31, longitude: 121, taken_local: '2026-06-02T00:00:00', ...meta },
      ]),
    )
    const response = await request(photosPath, { method: 'POST', body: form })
    expect(response.status).toBe(201)
    return response.json() as Promise<Schemas['FootprintPhotoImportResult']>
  }

  it('filters hidden rides before paging the summary while keeping them in management', async () => {
    await ride('original')
    await ride('copy', '2026-06-01T19:00:00Z', undefined, { hidden: true })
    const path = '/activities?start_date=2026-06-01&end_date=2026-06-01&num_records=1'
    expect(await (await request(path)).json()).toMatchObject({
      total: 2,
      next: 2,
      items: [{ id: 'copy' }],
    })
    expect(await (await request(path + '&is_hidden=false')).json()).toMatchObject({
      total: 1,
      next: null,
      items: [{ id: 'original' }],
    })
    expect(await (await request(path + '&is_hidden=true')).json()).toMatchObject({
      total: 1,
      next: null,
      items: [{ id: 'copy' }],
    })
    expect((await request(path + '&is_hidden=invalid')).status).toBe(422)
  })

  it('requires the current version to restore a ride and keeps its former public URL inaccessible', async () => {
    await ride('excluded', undefined, undefined, { hidden: true })
    await db.execute('UPDATE activities SET visibility = ?, private_notes = ?, version = ?', [
      'public',
      'retained',
      2,
    ])
    const path = '/activities/excluded'
    const params = '?start_date=2026-06-01&end_date=2026-06-01'
    const performance = () => request('/activities/summaries/performance' + params)
    const restore = (version: number) =>
      request(path, {
        method: 'PATCH',
        headers: { ...ifMatchHeaders(version), 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_hidden: false, visibility: 'private' }),
      })
    expect((await request('/public' + path)).status).toBe(404)
    expect((await restore(1)).status).toBe(412)
    expect(await (await performance()).json()).toEqual({ rides: [] })
    const latest = await (await request(path)).json()
    expect(latest).toMatchObject({ version: 2, is_hidden: true, visibility: 'public' })
    expect(await (await restore(latest.version)).json()).toMatchObject({
      version: 3,
      is_hidden: false,
      visibility: 'private',
      private_notes: 'retained',
    })
    expect((await request('/public' + path)).status).toBe(404)
    expect(await (await request('/activities?is_hidden=true')).json()).toMatchObject({ total: 0 })
    expect(await (await performance()).json()).toMatchObject({ rides: [{ id: 'excluded' }] })
    expect(
      await (await request('/activities/summaries?period=year&year=2026')).json(),
    ).toMatchObject({
      activity_count: 1,
      total_distance: 125,
    })
  })

  it('keeps GPX segments and pauses through GPS caching and resampling', async () => {
    await ride('gaps')
    await db.writeActivityStreams('gaps', {
      lat_lon: [0, 1, 2, 3, 180, 181].map((s, i) => ({
        lat: 45,
        lon: 10 + 2 * Math.floor(i / 2) + (i % 2) / 1000,
        time: new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString(),
        segment_start: i === 2,
      })),
    })
    const res = await request('/activities/heatmap?max_points_per_track=20')
    const body = await res.json()
    const track = body.tracks[0]
    expect(track.points.length).toBeLessThanOrEqual(20)
    expect(track.points.every(([lon]: number[]) => lon! % 2 < 0.002)).toBe(true)
    expect(track.breaks.map((i: number) => track.points[i][0])).toEqual([12, 14])
  })

  it('rebuilds legacy previews from recorded breaks and never draws a legacy line alone', async () => {
    await ride('legacy')
    await db.execute('UPDATE activities SET route_preview_json = ? WHERE id = ?', [
      JSON.stringify([
        [10, 45],
        [11, 45],
        [12, 45],
      ]),
      'legacy',
    ])
    const preview = async () => (await request('/activities/heatmap/previews/legacy')).json()
    expect(await preview()).toMatchObject({ points: [] })
    await db.writeActivityStreams('legacy', {
      lat_lon: [10, 12].map((lon, i) => ({
        lon,
        lat: 45,
        time: '2026-06-01T18:00:00Z',
        segment_start: i === 1,
      })),
    })
    expect(await preview()).toMatchObject({
      points: [
        [10, 45],
        [12, 45],
      ],
      breaks: [1],
    })
  })

  it('reads only the compact GPS files in bounded batches with a narrow metadata projection', async () => {
    const bundle = {
      lat_lon: [
        { time: '2026-06-01T18:00:00Z', lon: 121, lat: 31 },
        { time: '2026-06-01T18:00:01Z', lon: 122, lat: 32 },
      ],
      power: [{ time: '2026-06-01T18:00:00Z', power: 195 }],
    }
    for (let i = 0; i < 27; i++) {
      const id = 'ride-' + i
      const start = new Date(Date.UTC(2026, 5, 1, 18, i)).toISOString()
      await ride(id, start)
      await db.writeActivityStreams(id, bundle)
    }
    await ride('hidden', undefined, undefined, { hidden: true })
    await ride('run', undefined, undefined, { type: 'run' })
    const query = vi.spyOn(db, 'query')
    const full = vi.spyOn(db, 'readActivityStreams')
    const read = driver.readFile.bind(driver)
    let active = 0
    let peak = 0
    const files = vi.spyOn(driver, 'readFile').mockImplementation(async (path) => {
      peak = Math.max(peak, ++active)
      const bytes = await read(path)
      active--
      return bytes
    })
    const response = await request('/activities/heatmap?limit=26&start_date=2026-06-01&sport=bike')
    expect(response.status).toBe(200)
    const body: Schemas['HeatmapResponse'] = await response.json()
    expect(body).toMatchObject({
      truncated: true,
      total_activities: 26,
      total_points: 52,
      total_distance: 3250,
      total_elevation_gain: 520,
      total_duration: 93600,
    })
    expect(body.tracks?.[0]).toMatchObject({
      id: 'ride-26',
      average_hr: 162,
      points: [
        [121, 31],
        [122, 32],
      ],
    })
    expect(body.tracks?.[body.tracks.length - 1]?.id).toBe('ride-1')
    expect(full).not.toHaveBeenCalled()
    expect(files).toHaveBeenCalledTimes(26)
    expect(body.next_offset).toBe(26)
    const last = await request(
      '/activities/heatmap?limit=26&offset=26&start_date=2026-06-01&sport=bike',
    )
    expect(await last.json()).toMatchObject({
      tracks: [{ id: 'ride-0' }],
      next_offset: null,
      truncated: false,
    })
    const short = await request('/activities/heatmap?compare_distance=20000')
    expect(await short.json()).toMatchObject({ tracks: [] })
    expect(files).toHaveBeenCalledTimes(27)
    expect(files.mock.calls.every(([path]) => path.endsWith('.gps.json.gz'))).toBe(true)
    expect(peak).toBeLessThanOrEqual(25)
    const metadata = query.mock.calls.find(([sql]) => sql.includes('FROM activities'))?.[0]
    expect(metadata).toBeDefined()
    expect(metadata).not.toMatch(
      /\*|route_preview_json|field_clocks_json|description|private_notes/,
    )
  })

  it.each(['native', 'preview'])(
    'filters and pages GPS rows inside %s SQL before reading tracks',
    async (platform) => {
      if (platform === 'preview') {
        db = new LocalDatabase(new MemoryLocalSqlDriver())
        await db.init()
        engine = new LocalApiEngine(db)
      }
      for (const [id, type, distance] of [
        ['short', 'ride', 200],
        ['first', 'gravel_ride', 8000],
        ['other', 'run', 8000],
        ['last', 'ride', 0],
      ] as const) {
        await ride(id, undefined, undefined, { type })
        await db.execute('UPDATE activities SET distance = ? WHERE id = ?', [distance, id])
      }
      await ride('outside', '2026-06-02T12:00:00Z')
      const query = vi.spyOn(db, 'query')
      const gps = vi.spyOn(db, 'readActivityGpsTrack').mockResolvedValue({
        points: [
          [10, 40],
          [11, 40],
        ],
        breaks: [],
      })
      const path =
        '/activities/heatmap?sport=bike&start_date=2026-06-01&end_date=2026-06-01&compare_distance=10000&limit=1'
      expect(await (await request(path)).json()).toMatchObject({
        tracks: [{ id: 'last' }],
        next_offset: 1,
      })
      expect(await (await request(path + '&offset=1')).json()).toMatchObject({
        tracks: [{ id: 'first' }],
        next_offset: null,
      })
      expect(gps.mock.calls).toEqual([['last'], ['first']])
      const [sql, values] = query.mock.calls.filter(([sql]) => sql.includes('FROM activities'))[1]!
      expect(sql).toMatch(
        /activity_type IN .*local_date >= \? .*local_date <= \?.*distance.*ORDER BY start_time DESC, id DESC LIMIT \? OFFSET \?/s,
      )
      expect(values?.slice(-2)).toEqual([2, 1])
    },
  )

  it('serves heatmap tracks and drops a partial GPS cache when backfill exceeds quota', async () => {
    const path = 'streams/legacy.gps.json.gz'
    const points = [
      [121, 31],
      [122, 32],
    ]
    await ride('legacy')
    await db.writeActivityStreams('legacy', {
      lat_lon: [
        { time: '2026-06-01T18:00:00Z', lon: 121, lat: 31 },
        { time: '2026-06-01T18:00:01Z', lon: 122, lat: 32 },
      ],
    })
    await driver.deleteFile(path)
    const write = driver.writeFile.bind(driver)
    const cache = vi.spyOn(driver, 'writeFile').mockImplementationOnce(async (file, bytes) => {
      await write(file, bytes.subarray(0, 2))
      throw new DOMException('Storage is full', 'QuotaExceededError')
    })
    const response = await request('/activities/heatmap')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ tracks: [{ id: 'legacy', points }] })
    expect(cache).toHaveBeenCalledExactlyOnceWith(path, expect.any(Uint8Array))
    expect(await driver.existsFile(path)).toBe(false)

    cache.mockRejectedValueOnce(new Error('Disk full'))
    const remove = vi.spyOn(driver, 'deleteFile').mockRejectedValueOnce(new Error('Cleanup failed'))
    expect(await db.readActivityGpsCoordinates('legacy')).toEqual(points)
    expect(remove).toHaveBeenCalledExactlyOnceWith(path)
    expect(await db.readActivityGpsCoordinates('legacy')).toEqual(points)
    expect(await driver.existsFile(path)).toBe(true)
  })

  it('defers reading local files until the chosen photo is requested beyond the URL cache capacity', async () => {
    await ride('with-photos')
    const reads = vi.spyOn(db, 'readMediaFile').mockResolvedValue(new Uint8Array([1, 2]))
    for (let i = 0; i < 202; i++) {
      await db.execute(
        'INSERT INTO footprint_photos (id, activity_id, content_hash, mime_type, file_path, latitude, longitude, taken_local, created_at,updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          String(i),
          'with-photos',
          String(i),
          'image/jpeg',
          'media/' + i + '.jpg',
          10,
          20,
          '2026-06-01T18:10:00',
          '2026-06-01T18:10:00Z',
          '2026-06-01T18:10:00Z',
        ],
      )
    }
    const data: Schemas['FootprintPhotoList'] = await (await request(photosPath)).json()
    expect(data.photos).toHaveLength(202)
    expect(reads).not.toHaveBeenCalled()
    const image = data.photos![0]!
    expect(await (await request(image.thumb_url)).json()).toEqual({
      url: expect.stringMatching(/^(blob:|data:)/),
    })
    expect(reads).toHaveBeenCalledExactlyOnceWith('media/' + image.id + '.jpg')
    expect((await request(photosPath + '/missing/url')).status).toBe(404)
  })
  it('includes only visible overlapping rides even on the day after a midnight crossing', async () => {
    await ride('midnight')
    await ride('hidden', '2026-06-02T01:00:00Z', '2026-06-02T02:00:00Z', { hidden: true })
    await ride('other', '2026-06-02T01:00:00Z', '2026-06-02T02:00:00Z', { type: 'run' })
    await ride('after', '2026-06-02T22:00:00Z', '2026-06-02T23:00:00Z')
    await ride('before', '2026-06-01T15:00:00Z', '2026-06-01T16:00:00Z')
    const windowsPath = photosPath + '/ride-windows'
    const response = await request(windowsPath + '?start_date=2026-06-02&end_date=2026-06-02')
    expect(await response.json()).toEqual({
      windows: [
        {
          start_time: '2026-06-01T18:00:00Z',
          end_time: '2026-06-01T19:00:00Z',
          start_local: '2026-06-01T23:30:00',
          end_local: '2026-06-02T00:30:00',
        },
      ],
    })
    const all: Schemas['RideWindowList'] = await (await request(windowsPath)).json()
    expect(all.windows).toHaveLength(3)
  })

  it('keeps valid fall-back photos in the import picker and rejects nonexistent spring times', async () => {
    await ride('fall', '2026-11-01T05:50:00Z', '2026-11-01T06:20:00Z', {
      timezone: 'America/New_York',
    })
    await ride('spring', '2026-03-08T06:50:00Z', '2026-03-08T07:20:00Z', {
      timezone: 'America/New_York',
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
      engine.handleRequest(
        buildLocalRequest(new URL(String(input), 'http://local.velotrace'), init),
      ),
    )
    const windows = await fetchRideWindows({ startDate: null, endDate: null })
    expect(windows).toHaveLength(2)
    expect(isTakenDuringRide('2026-11-01T01:55:00', null, windows)).toBe(true)
    expect(isTakenDuringRide('2026-11-01T01:10:00', null, windows)).toBe(true)
    expect(isTakenDuringRide('2026-11-01T01:40:00', null, windows)).toBe(false)
    expect(isTakenDuringRide('2026-11-01T01:55:00', '-05:00', windows)).toBe(false)
    expect(isTakenDuringRide('2026-03-08T02:15:00', null, windows)).toBe(false)
  })

  it('matches exact instants to the latest visible ride and resolves wall times in the ride zone', async () => {
    await ride('first')
    await ride('later', '2026-06-01T18:30:00Z', '2026-06-01T18:45:00Z', {
      timezone: 'Asia/Shanghai',
    })
    await ride('hidden', '2026-06-01T18:31:00Z', undefined, { hidden: true })
    await ride('run', '2026-06-01T18:32:00Z', undefined, { type: 'run' })
    await uploadPhoto(png, { taken_local: '2026-06-01T14:45:00', offset: '-0400' })
    await uploadPhoto([1], { taken_local: '2026-06-02T02:30:00' })
    await uploadPhoto([2], { taken_local: '2026-06-02T00:30:00' })
    await uploadPhoto([3], { taken_local: '2026-06-02T00:00:00', offset: '+03:00' })
    const result: Schemas['FootprintPhotoList'] = await (await request(photosPath)).json()
    expect(result.photos).toMatchObject([
      { activity_id: 'later', taken_at: '2026-06-01T18:30:00.000Z' },
      { activity_id: 'first', taken_at: '2026-06-01T19:00:00.000Z' },
      { activity_id: null, taken_at: '2026-06-01T21:00:00.000Z' },
      {
        activity_id: 'later',
        activity_name: 'later',
        taken_at: '2026-06-01T18:45:00.000Z',
        width: 640,
        height: 480,
      },
    ])
  })

  it('uses the correct UTC offset after a DST change and preserves capture milliseconds', async () => {
    await ride('spring', '2026-03-08T09:00:00.100Z', '2026-03-08T11:00:00.400Z', {
      timezone: 'America/Los_Angeles',
    })
    await uploadPhoto([1], { taken_local: '2026-03-08T03:15:00.125' })
    await uploadPhoto([2], { taken_local: '2026-03-08T02:15:00' })
    expect(
      await db.query(
        'SELECT activity_id, taken_at FROM footprint_photos ORDER BY taken_local DESC',
      ),
    ).toEqual([
      { activity_id: 'spring', taken_at: '2026-03-08T10:15:00.125Z' },
      { activity_id: null, taken_at: null },
    ])
  })

  it('matches both sides of a fall-back ride whose local end precedes its start', async () => {
    await ride('fall', '2026-11-01T05:50:00Z', '2026-11-01T06:20:00Z', {
      timezone: 'America/New_York',
    })
    await uploadPhoto([1], { taken_local: '2026-11-01T01:55:00.125' })
    await uploadPhoto([2], { taken_local: '2026-11-01T01:10:00' })
    await uploadPhoto([3], { taken_local: '2026-11-01T01:40:00' })
    expect(
      await db.query(
        'SELECT activity_id, taken_at FROM footprint_photos ORDER BY taken_local DESC',
      ),
    ).toEqual([
      { activity_id: 'fall', taken_at: '2026-11-01T05:55:00.125Z' },
      { activity_id: null, taken_at: null },
      { activity_id: 'fall', taken_at: '2026-11-01T06:10:00.000Z' },
    ])
  })

  it('checks the midpoint offset when a ride spans both DST transitions', async () => {
    await ride('long', '2026-03-08T06:00:00Z', '2026-11-01T07:00:00Z', {
      timezone: 'America/New_York',
    })
    await uploadPhoto([1], { taken_local: '2026-07-01T12:30:00' })
    expect(await db.queryOne('SELECT activity_id, taken_at FROM footprint_photos')).toEqual({
      activity_id: 'long',
      taken_at: '2026-07-01T16:30:00.000Z',
    })
  })

  it('unlinks only the deleted ride from map photos and keeps its media and sync metadata', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-03T00:00:00Z'))
    await ride('first')
    await ride('later', '2026-06-02T18:00:00Z', '2026-06-02T19:00:00Z')
    await uploadPhoto(png)
    await uploadPhoto([1], { taken_local: '2026-06-03T00:00:00' })
    const original = await db.queryOne<{ file_path: string; sync_seq: number }>(
      'SELECT file_path, sync_seq FROM footprint_photos WHERE activity_id = ?',
      ['first'],
    )
    const remove = (version: number) =>
      request('/activities/first', { method: 'DELETE', headers: ifMatchHeaders(version) })
    expect((await remove(2)).status).toBe(412)
    expect(
      await db.queryOne('SELECT activity_id FROM footprint_photos WHERE file_path = ?', [
        original!.file_path,
      ]),
    ).toEqual({ activity_id: 'first' })
    vi.setSystemTime(new Date('2026-06-04T00:00:00Z'))
    expect((await remove(1)).status).toBe(204)
    const result: Schemas['FootprintPhotoList'] = await (await request(photosPath)).json()
    expect(result.photos).toMatchObject([
      { activity_id: 'later', activity_name: 'later' },
      { activity_id: null, activity_name: null },
    ])
    const unlinked = await db.queryOne<{ updated_at: string; sync_seq: number }>(
      'SELECT updated_at, sync_seq FROM footprint_photos WHERE file_path = ?',
      [original!.file_path],
    )
    expect(unlinked?.updated_at).toBe(new Date().toISOString())
    expect(unlinked!.sync_seq).toBeGreaterThan(original!.sync_seq)
    expect(await driver.existsFile(original!.file_path)).toBe(true)
  })

  it('rolls back the ride deletion if unlinking a map photo fails', async () => {
    await ride('ride')
    await uploadPhoto(png)
    await db.execute(`CREATE TRIGGER reject_unlink BEFORE UPDATE ON footprint_photos
      BEGIN SELECT RAISE(ABORT, 'photo update failed'); END`)
    const res = await request('/activities/ride', { method: 'DELETE', headers: ifMatchHeaders(1) })
    expect(res.status).toBe(500)
    expect(await db.queryOne('SELECT id FROM activities')).toEqual({ id: 'ride' })
    expect(await db.queryOne('SELECT activity_id FROM footprint_photos')).toEqual({
      activity_id: 'ride',
    })
    expect(await db.queryOne('SELECT * FROM sync_tombstones')).toBeNull()
  })

  it('keeps one media file for concurrent uploads sharing a source hash', async () => {
    await ride('ride')
    const write = vi.spyOn(db, 'writeMediaFile')
    const source = { source_hash: 'a'.repeat(64) }
    const result = await Promise.all([uploadPhoto([1], source), uploadPhoto([2], source)])
    expect(result).toMatchObject([
      { imported: 1, duplicates: 0 },
      { imported: 0, duplicates: 1 },
    ])
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('checks source hashes before writing and removes only unreferenced files on a content match', async () => {
    await ride('first')
    const write = vi.spyOn(db, 'writeMediaFile')
    const source = { source_hash: 'a'.repeat(64) }
    expect(await uploadPhoto(png, source, 'a.png')).toEqual({
      imported: 1,
      duplicates: 0,
      failed: [],
    })
    expect(await uploadPhoto([1], source)).toEqual({ imported: 0, duplicates: 1, failed: [] })
    expect(write).toHaveBeenCalledTimes(1)
    expect(await uploadPhoto(png, { source_hash: 'b'.repeat(64) }, 'copy.jpg')).toEqual({
      imported: 0,
      duplicates: 1,
      failed: [],
    })
    expect(await uploadPhoto(png, {}, 'copy.png')).toEqual({
      imported: 0,
      duplicates: 1,
      failed: [],
    })
    const rows = await db.query<{ file_path: string }>('SELECT file_path FROM footprint_photos')
    expect(rows).toHaveLength(1)
    const path = rows[0]!.file_path
    expect(await driver.existsFile(path)).toBe(true)
    expect(await driver.existsFile(path.replace('.png', '.jpg'))).toBe(false)
  })

  it.each([
    ['png', png],
    ['jpeg', [255, 216, 255, 224, 0, 4, 1, 2, 255, 192, 0, 11, 8, 1, 224, 2, 128, 1, 1, 17, 0]],
    ['progressive jpeg', [255, 216, 255, 194, 0, 11, 8, 1, 224, 2, 128, 1, 1, 17, 0]],
    ['gif', [71, 73, 70, 56, 57, 97, 128, 2, 224, 1]],
    ['WebP VP8X', [...webp, 88, 10, 0, 0, 0, 0, 0, 0, 0, 127, 2, 0, 223, 1, 0]],
    ['WebP VP8L', [...webp, 76, 5, 0, 0, 0, 47, 127, 194, 119, 0]],
    ['WebP VP8', [...webp, 32, 10, 0, 0, 0, 0, 0, 0, 157, 1, 42, 128, 2, 224, 1]],
  ] as const)('reads %s dimensions directly from the uploaded bytes', async (_name, bytes) => {
    await ride('ride')
    expect((await uploadPhoto([...bytes])).imported).toBe(1)
    expect(await db.queryOne('SELECT width, height FROM footprint_photos')).toEqual({
      width: 640,
      height: 480,
    })
  })

  it('accepts unrecognized and truncated headers with unknown dimensions', async () => {
    await ride('ride')
    await uploadPhoto([1, 2, 3])
    await uploadPhoto([255, 216, 255, 192, 0, 23, 8])
    await uploadPhoto(png.slice(0, 20))
    await uploadPhoto([...webp, 88])
    const rows = await db.query('SELECT width, height FROM footprint_photos')
    expect(rows).toEqual(Array(4).fill({ width: null, height: null }))
  })

  it('reads only summary columns in the selected calendar period on the browser preview', async () => {
    db = new LocalDatabase(new MemoryLocalSqlDriver())
    await db.init()
    engine = new LocalApiEngine(db)
    await ride('before', '2026-05-01T00:00:00Z')
    await ride('included')
    await ride('hidden', undefined, undefined, { hidden: true })
    await ride('other', undefined, undefined, { type: 'run' })
    await ride('after', '2027-01-01T00:00:00Z')
    const query = vi.spyOn(db, 'query')
    for (const [period, count] of [
      ['week', 1],
      ['month', 1],
      ['year', 2],
      ['lifetime', 3],
    ]) {
      const result = await request('/activities/summaries?period=' + period + '&date=2026-06-01')
      expect(await result.json()).toMatchObject({ activity_count: count })
    }
    const reads = query.mock.calls.filter(([sql]) => sql.includes('FROM activities'))
    expect(reads).toHaveLength(4)
    for (const [sql] of reads) expect(sql).not.toContain('SELECT *')
    expect(reads[1]![1]).toEqual([0, '2026-06-01', '2026-07-01'])
  })

  it('returns compact, visible summary points across New Year without a page cap', async () => {
    const path = '/activities/summaries/performance'
    await ride('hidden', '2026-12-31T10:00:00Z', undefined, { hidden: true })
    await ride('other', '2026-12-31T10:00:00Z', undefined, { type: 'gravel_ride' })
    await ride('outside')
    await ride('first', '2026-12-31T12:00:00Z')
    await ride('last', '2027-01-01T12:00:00Z')
    const query = vi.spyOn(db, 'query')
    const res = await request(path + '?type=ride&start_date=2026-12-31&end_date=2027-01-01')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.rides).toMatchObject([
      { id: 'first', average_hr: 162 },
      { id: 'last', distance: 125 },
    ])
    expect(body.ranking.distance).toEqual(['first', 'last'])
    expect(query.mock.calls.some(([sql]) => /ROW_NUMBER\(\) OVER/i.test(sql))).toBe(true)
    expect(body.rides[0]).not.toHaveProperty('private_notes')
    expect(query.mock.calls.some(([sql]) => /SELECT \* FROM activities/.test(sql))).toBe(false)
    expect((await request(path + '?end_date=2026-12-31')).status).toBe(422)
    expect((await request(path + '?start_date=2024-01-01&end_date=2025-01-01')).status).toBe(400)
  })

  it.each([
    [225, 3600, 1.12, 126.6],
    [207, 3600, 1.04, 107.1],
    [100, 324, 0.5, 2.2],
  ])(
    'rounds only the reported intensity and load to even at %i W',
    async (np, seconds, factor, load) => {
      await db.execute('UPDATE user_profile SET ftp = ?', [200])
      await ride('power')
      await db.execute('UPDATE activities SET normalized_power = ?, total_timer_time = ?', [
        np,
        seconds,
      ])
      const response = await request(trainingPath + '?start_date=2026-06-01&end_date=2026-06-01')
      expect(await response.json()).toMatchObject({
        rides: [{ intensity_factor: factor, load, source: 'power' }],
        days: [{ load }],
      })
    },
  )

  it('uses the profile-local 220 − age fallback for both HR load and the reported maximum', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T20:00:00Z'))
    await db.execute('UPDATE user_profile SET birthdate = ?, timezone = ?', [
      '1986-06-02',
      'UTC+05:30',
    ])
    await ride('threshold')
    const response = await request(trainingPath + '?start_date=2026-06-01&end_date=2026-06-01')
    expect(await response.json()).toMatchObject({
      max_heart_rate_bpm: 180,
      max_heart_rate_estimated: true,
      rides_without_load: 0,
      rides: [{ activity_id: 'threshold', load: 100, source: 'heart_rate' }],
      days: [{ date: '2026-06-01', load: 100 }],
    })
  })

  it('anchors both historical and current training windows to the latest 90 profile-local days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-01T20:00:00Z'))
    await db.execute('UPDATE user_profile SET max_hr = ?, birthdate = ?, timezone = ?', [
      190,
      '1986-06-02',
      'UTC+05:30',
    ])
    await ride('history')
    async function addNight(date: string, value: number) {
      await db.execute(
        'INSERT INTO health_sleep (id, user_id, date, resting_heart_rate, updated_at, field_clocks_json) VALUES (?, ?, ?, ?, ?, ?)',
        [date, LOCAL_USER_ID, date, value, new Date().toISOString(), '{}'],
      )
    }
    const detail = trainingPath + '?start_date=2026-05-31&end_date=2026-06-02'
    await addNight('2026-04-03', 50)
    expect(await (await request(detail)).json()).toMatchObject({
      resting_heart_rate_bpm: 60,
      has_measured_resting_heart_rate: false,
    })
    await addNight('2026-04-04', 55)
    expect(await (await request(detail)).json()).toMatchObject({ resting_heart_rate_bpm: 55 })
    await addNight('2026-07-02', 48)
    await addNight('2026-07-03', 45)
    const history = await (await request(trainingPath)).json()
    expect(history).toMatchObject({
      max_heart_rate_bpm: 190,
      max_heart_rate_estimated: false,
      resting_heart_rate_bpm: 48,
      has_measured_resting_heart_rate: true,
      rides: [{ activity_id: 'history', source: 'heart_rate' }],
    })
    expect(await (await request(detail)).json()).toMatchObject({
      resting_heart_rate_bpm: 48,
      rides: history.rides,
    })
  })

  it('reads only training columns and the warmup window on the browser preview driver', async () => {
    db = new LocalDatabase(new MemoryLocalSqlDriver())
    await db.init()
    engine = new LocalApiEngine(db)
    await db.execute('UPDATE user_profile SET max_hr = ?', [180])
    await ride('warmup', '2026-05-31T02:00:00Z', '2026-05-31T03:00:00Z')
    await ride('target')
    await ride('hidden', undefined, undefined, { hidden: true })
    await ride('other', undefined, undefined, { type: 'run' })
    await ride('after', '2026-06-02T02:00:00Z', '2026-06-02T03:00:00Z')
    const series = await request(
      '/activities/summaries/performance?start_date=2026-06-01&end_date=2026-06-01',
    )
    const points = (await series.json()).rides
    expect(points).toMatchObject([{ id: 'target' }])
    expect(points[0]).not.toHaveProperty('private_notes')
    const query = vi.spyOn(db, 'query')
    const response = await request(trainingPath + '?start_date=2026-06-01&end_date=2026-06-01')
    expect(await response.json()).toMatchObject({
      days: [{ date: '2026-06-01', load: 100, form: -11.9 }],
      rides: [{ activity_id: 'target' }],
    })
    const scan = query.mock.calls.find(([sql]) => sql.includes('FROM activities'))
    expect(scan?.[0]).not.toMatch(/\*|route_preview_json|privacy_json|description|private_notes/)
    expect(scan?.[1]).toEqual([0, '2025-09-22', '2026-06-01'])
  })

  async function rejectedTrainingWindow(search: string, status: number) {
    const query = vi.spyOn(db, 'query')
    const response = await request(trainingPath + '?' + search)
    expect(response.status).toBe(status)
    expect(query.mock.calls.some(([sql]) => /FROM (activities|health_sleep)/.test(sql))).toBe(false)
    return response.json()
  }

  it.each([
    'start_date=2026-02-29&end_date=2026-03-01',
    'start_date=2026-01-01&end_date=2026-02-30',
    'start_date=2026-1-01&end_date=2026-01-02',
    'start_date=2026-01-01&end_date=not-a-date',
    'start_date=',
    'end_date=',
    'start_date=0000-01-01',
    'start_date=0001-01-01',
    'start_date=1899-12-31',
    'end_date=1899-12-31',
    'start_date=9999-01-01',
    'end_date=9999-01-01',
    'end_date=9999-12-31',
    'start_date=2026-01-01T00:00:00Z',
    'end_date=2026-13-01',
  ])('rejects invalid training windows before scanning rides or sleep rows: %s', async (search) => {
    expect(await rejectedTrainingWindow(search, 422)).toMatchObject({
      type: 'urn:velotrace:error:validation-failed',
      detail: 'Invalid date',
    })
  })

  it('rejects explicitly reversed training dates before reading rides or sleep', async () => {
    const search = 'start_date=2026-05-03&end_date=2026-05-02'
    expect(await rejectedTrainingWindow(search, 422)).toMatchObject({
      type: 'urn:velotrace:error:validation-failed',
      detail: 'end_date must not be before start_date',
    })
  })

  it.each([
    ['2024-01-01', '2026-01-02'],
    ['2021-01-01', '2026-01-01'],
  ])('rejects a training span over 732 days from %s to %s', async (start, end) => {
    const search = 'start_date=' + start + '&end_date=' + end
    expect(await rejectedTrainingWindow(search, 400)).toMatchObject({
      type: 'urn:velotrace:error:invalid-input',
      detail: 'The window may span at most 732 days',
    })
  })

  it.each(['1900-01-01', '2024-02-29', '9998-12-31'])(
    'accepts a single training day %s within the inclusive date bounds',
    async (date) => {
      const response = await request(trainingPath + '?start_date=' + date + '&end_date=' + date)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ days: [{ date }] })
    },
  )

  it.each(['2026-06-02', '2026-06-03'])(
    'returns an empty training window for future start %s without an explicit end',
    async (start) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-06-02T03:00:00Z'))
      await db.execute('UPDATE user_profile SET timezone = ?, max_hr = ?', [
        'America/Los_Angeles',
        180,
      ])
      await ride('today')
      const response = await request(trainingPath + '?start_date=' + start)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        start_date: start,
        end_date: '2026-06-01',
        days: [],
        rides: [],
      })
    },
  )

  it('accepts exactly 732 inclusive days and defaults to 90 ending on the requested date', async () => {
    const maximal = await request(trainingPath + '?start_date=2024-01-01&end_date=2026-01-01')
    const body: Schemas['TrainingLoadResponse'] = await maximal.json()
    expect(body.days).toHaveLength(732)
    const defaults = await request(trainingPath + '?end_date=2024-02-29')
    const standard: Schemas['TrainingLoadResponse'] = await defaults.json()
    expect(standard.days).toHaveLength(90)
    expect(standard.days?.[standard.days.length - 1]?.date).toBe('2024-02-29')
  })
})
