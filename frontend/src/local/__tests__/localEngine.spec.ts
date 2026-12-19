import { afterEach, describe, expect, it, vi } from 'vitest'

import { gzipCompress } from '@/local/db/crypto'
import { LocalDatabase } from '@/local/db/database'
import { MemoryLocalSqlDriver } from '@/local/db/driver'
import { buildLocalRequest } from '@/local/handlers/httpHelpers'
import { resolveSameOriginLocalApiUrl } from '@/local/install'
import { LocalApiEngine } from '@/local/router'

import { NodeSqliteDriver } from './nodeSqliteDriver'

function sampleGpxFile(name: string, startIso: string, power = 220): File {
  const baseMs = Date.parse(startIso)
  const pts = Array.from({ length: 45 }, (_, i) => {
    const iso = new Date(baseMs + i * 1000).toISOString()
    return `<trkpt lat="${(31.23 + i * 0.0002).toFixed(6)}" lon="${(121.47 + i * 0.0002).toFixed(6)}"><ele>${(15 + i * 0.4).toFixed(1)}</ele><time>${iso}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>152</gpxtpx:hr><gpxtpx:cad>88</gpxtpx:cad></gpxtpx:TrackPointExtension><power>${power}</power></extensions></trkpt>`
  }).join('')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <trk><name>${name}</name><type>cycling</type><trkseg>${pts}</trkseg></trk>
</gpx>`
  return new File([xml], `${name.toLowerCase().replace(/\s+/g, '-')}.gpx`, {
    type: 'application/gpx+xml',
  })
}

async function apiJson<T>(
  engine: LocalApiEngine,
  path: string,
  init?: RequestInit,
): Promise<{
  status: number
  headers: Headers
  data: T
}> {
  const res = await engine.handleRequest(
    buildLocalRequest(`http://local.velotrace/api/v1${path}`, init),
  )
  const text = await res.text()
  return {
    status: res.status,
    headers: res.headers,
    data: (text ? JSON.parse(text) : null) as T,
  }
}

describe('LocalApiEngine full SQLite DAO & API lifecycle', () => {
  const drivers: NodeSqliteDriver[] = []

  afterEach(() => {
    for (const d of drivers) d.cleanup()
    drivers.length = 0
  })

  it('downloads decompressed GPS files with their real extension, including old records', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)
    const xml =
      '<gpx version="1.1"><trk><type>cycling</type><trkseg>' +
      '<trkpt lat="31" lon="121"><time>2026-12-01T00:00:00Z</time></trkpt>' +
      '<trkpt lat="31" lon="121.01"><time>2026-12-01T00:01:00Z</time></trkpt>' +
      '</trkseg></trk></gpx>'
    const {
      activityIds: [id],
    } = await engine.ingestFile(await gzipCompress(new TextEncoder().encode(xml)), 'my.ride.gpx.GZ')
    expect(id).toBeTruthy()
    const download = () =>
      engine.handleRequest(new Request(`http://local.velotrace/api/v1/activities/${id}/file`))
    const fresh = await download()
    expect(fresh.headers.get('Content-Disposition')).toContain('filename="my.ride.gpx"')
    expect(await fresh.text()).toBe(xml)
    await db.execute('UPDATE activities SET raw_file_name = ? WHERE id = ?', ['old.gz', id!])
    const old = await download()
    expect(old.headers.get('Content-Disposition')).toContain('filename="old.gpx"')
    expect(await old.text()).toBe(xml)
    await driver.close()
  })

  it('serves the recorded coordinates in order and only samples on explicit request', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)
    const points = Array.from({ length: 321 }, (_, i) => [
      121.47123456789 + Math.min(i, 320 - i) * 0.00018,
      31.23123456789 + (i > 160 ? 0.00005 : 0),
    ])
    const nodes = points.map(([lon, lat], i) => {
      const time = new Date(Date.UTC(2026, 9, 1, 1, 0, i)).toISOString()
      return `<trkpt lat="${lat}" lon="${lon}"><time>${time}</time></trkpt>`
    })
    const form = new FormData()
    const xml = `<gpx version="1.1"><trk><type>cycling</type><trkseg>${nodes.join('')}</trkseg></trk></gpx>`
    form.append('file', new File([xml], 'switchback.gpx', { type: 'application/gpx+xml' }))
    const upload = await apiJson<{ activity_ids: string[] }>(engine, '/activities/upload', {
      method: 'POST',
      body: form,
    })
    const path = '/activities/heatmap'
    const preview = await apiJson<{ points: number[][] }>(
      engine,
      `${path}/previews/${upload.data.activity_ids[0]}`,
    )
    expect(preview.data.points).toHaveLength(200)
    type Result = { total_points: number; tracks: { points: number[][] }[] }
    const full = await apiJson<Result>(engine, path)
    expect(full.data.total_points).toBe(points.length)
    expect(full.data.tracks[0]?.points).toEqual(points)
    const sampled = await apiJson<Result>(engine, path + '?max_points_per_track=20')
    expect(sampled.data.tracks[0]?.points).toHaveLength(20)
    for (const invalid of ['19', '601', '25.5', 'abc']) {
      expect((await apiJson(engine, path + '?max_points_per_track=' + invalid)).status).toBe(422)
    }
    await driver.close()
  })

  it('runs upload, dedup, queries, analytics, HLC edit, tombstone delete, and survives DB reopen', async () => {
    const driver1 = new NodeSqliteDriver()
    drivers.push(driver1)
    const db1 = new LocalDatabase(driver1)
    await db1.init()
    const engine1 = new LocalApiEngine(db1)

    // 1. Auto local sign-in + Profile update with ETag / If-Match
    const signIn = await apiJson<{ next_step: string; access_token: string }>(
      engine1,
      '/auth/local-sign-in',
      { method: 'POST' },
    )
    expect(signIn.status).toBe(200)
    expect(signIn.data.next_step).toBe('tokens')

    const profileRes = await apiJson<{ version: number; ftp: number | null }>(engine1, '/profile')
    expect(profileRes.status).toBe(200)
    expect(profileRes.headers.get('etag')).toBe('"1"')

    const staleProfile = await apiJson(engine1, '/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"99"' },
      body: JSON.stringify({ ftp: 260 }),
    })
    expect(staleProfile.status).toBe(412)

    const updatedProfile = await apiJson<{ version: number; ftp: number; max_heart_rate: number }>(
      engine1,
      '/profile',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"1"' },
        body: JSON.stringify({
          ftp: 260,
          max_heart_rate: 192,
          height: 178,
          timezone: 'Asia/Shanghai',
        }),
      },
    )
    expect(updatedProfile.status).toBe(200)
    expect(updatedProfile.data.version).toBe(2)
    expect(updatedProfile.data.ftp).toBe(260)

    // 2. Upload GPX activity + poll job + verify dedup on second identical upload
    const gpxFile = sampleGpxFile('Evening Tempo', '2026-12-05T10:00:00Z', 240)
    const form1 = new FormData()
    form1.append('file', gpxFile, gpxFile.name)
    const uploadRes1 = await apiJson<{ id: string; status: string; activity_ids: string[] }>(
      engine1,
      '/activities/upload',
      { method: 'POST', body: form1 },
    )
    expect(uploadRes1.status).toBe(202)
    expect(uploadRes1.data.status).toBe('succeeded')
    expect(uploadRes1.data.activity_ids).toHaveLength(1)
    const activityId = uploadRes1.data.activity_ids[0]!

    const jobRes = await apiJson<{ status: string; activity_ids: string[] }>(
      engine1,
      `/jobs/${uploadRes1.data.id}`,
    )
    expect(jobRes.status).toBe(200)
    expect(jobRes.data.activity_ids).toEqual([activityId])

    // Uploading identical bytes again must NOT create a duplicate activity row.
    const form2 = new FormData()
    form2.append('file', gpxFile, gpxFile.name)
    const repeated = await apiJson(engine1, '/activities/upload', { method: 'POST', body: form2 })
    expect(repeated.data).toMatchObject({
      import_receipt: { created_count: 0, duplicate_count: 1, failed_files: [] },
    })
    const listAfterDup = await apiJson<{ total: number; items: Array<{ id: string }> }>(
      engine1,
      '/activities',
    )
    expect(listAfterDup.data.total).toBe(1)

    // 3. Detail, streams (with HR zones), laps, power curve, heatmap, explorer, summaries, training load
    const detail = await apiJson<{
      activity: { id: string; name: string; version: number }
      laps: { items: unknown[] }
    }>(engine1, `/activities/${activityId}/detail`)
    expect(detail.status).toBe(200)
    expect(detail.data.activity.name).toBe('Evening Tempo')
    expect(detail.data.laps.items.length).toBeGreaterThanOrEqual(1)

    const streams = await apiJson<{
      items: Array<{ stream_type: string; zone_percentages: unknown }>
    }>(engine1, `/activities/${activityId}/streams`)
    expect(streams.data.items.some((s) => s.stream_type === 'map')).toBe(true)
    const hrStream = streams.data.items.find((s) => s.stream_type === 'heart_rate')
    expect(hrStream?.zone_percentages).not.toBeNull()

    const rawDownload = await engine1.handleRequest(
      new Request(`http://local.velotrace/api/v1/activities/${activityId}/file`),
    )
    expect(rawDownload.status).toBe(200)
    expect(await rawDownload.text()).toContain('Evening Tempo')

    const heatmap = await apiJson<{
      total_activities: number
      tracks: Array<{ points: unknown[] }>
    }>(engine1, '/activities/heatmap')
    expect(heatmap.data.total_activities).toBe(1)
    expect(heatmap.data.tracks[0]!.points.length).toBeGreaterThanOrEqual(2)

    const explorer = await apiJson<{ tile_count: number; rides: number }>(
      engine1,
      '/activities/heatmap/explorer',
    )
    expect(explorer.data.rides).toBe(1)
    expect(explorer.data.tile_count).toBeGreaterThanOrEqual(1)

    const summary = await apiJson<{ activity_count: number; total_distance: number }>(
      engine1,
      '/activities/summaries?period=year&year=2026',
    )
    expect(summary.data.activity_count).toBe(1)
    expect(summary.data.total_distance).toBeGreaterThan(1000)

    const eddington = await apiJson<{ ride_days: number; km: { number: number } }>(
      engine1,
      '/activities/summaries/eddington',
    )
    expect(eddington.data.ride_days).toBe(1)
    expect(eddington.data.km.number).toBe(1)

    const load = await apiJson<{
      ftp_watts: number
      rides: Array<{ activity_id: string; source: string; load: number }>
    }>(engine1, '/activities/summaries/training-load?start_date=2026-12-01&end_date=2026-12-06')
    expect(load.data.ftp_watts).toBe(260)
    expect(load.data.rides).toHaveLength(1)
    expect(load.data.rides[0]!.source).toBe('power')

    // 4. Gears, goals, health, and footprint photos CRUD
    const gearRes = await apiJson<{ id: string; version: number }>(engine1, '/gears', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: 'Tarmac SL8', gear_type: 'bike', active: true }),
    })
    expect(gearRes.status).toBe(201)

    const goalRes = await apiJson<{ id: string }>(engine1, '/profile/goals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interval: 'yearly',
        activity_type: 'bike',
        goal_type: 'distance',
        goal_distance: 5000,
      }),
    })
    expect(goalRes.status).toBe(201)

    const sleepRes = await apiJson<{ id: string }>(engine1, '/health/sleep', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2026-12-05',
        total_sleep_seconds: 28800,
        resting_heart_rate: 52,
      }),
    })
    expect(sleepRes.status).toBe(201)

    // 5. Edit activity -> verify HLC field clock, sync_seq, and gear assignment
    const editRes = await apiJson<{ version: number; name: string; gear_id: string }>(
      engine1,
      `/activities/${activityId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"1"' },
        body: JSON.stringify({ name: 'Renamed Climb', gear_id: gearRes.data.id }),
      },
    )
    expect(editRes.status).toBe(200)
    expect(editRes.data.version).toBe(2)
    expect(editRes.data.name).toBe('Renamed Climb')

    const rawRow = await db1.queryOne<{ field_clocks_json: string; sync_seq: number }>(
      'SELECT field_clocks_json, sync_seq FROM activities WHERE id = ?',
      [activityId],
    )
    expect(rawRow!.sync_seq).toBeGreaterThan(0)
    expect(JSON.parse(rawRow!.field_clocks_json)).toHaveProperty('name')

    // 6. Simulate app kill & cold restart by closing SQLite and reopening the same file on disk!
    const dbRoot = driver1.rootDir
    driver1.close()

    const driver2 = new NodeSqliteDriver(dbRoot)
    const db2 = new LocalDatabase(driver2)
    await db2.init()
    const engine2 = new LocalApiEngine(db2)

    const reopenedProfile = await apiJson<{ ftp: number }>(engine2, '/profile')
    expect(reopenedProfile.data.ftp).toBe(260)

    const reopenedActivity = await apiJson<{ name: string; gear_id: string; version: number }>(
      engine2,
      `/activities/${activityId}`,
    )
    expect(reopenedActivity.data.name).toBe('Renamed Climb')
    expect(reopenedActivity.data.gear_id).toBe(gearRes.data.id)
    expect(reopenedActivity.data.version).toBe(2)

    // 7. Delete activity -> writes sync_tombstones row and removes derived caches
    const delRes = await apiJson(engine2, `/activities/${activityId}`, {
      method: 'DELETE',
      headers: { 'If-Match': '"2"' },
    })
    expect(delRes.status).toBe(204)

    const tombstone = await db2.queryOne<{
      entity_type: string
      entity_id: string
      sync_seq: number
    }>('SELECT entity_type, entity_id, sync_seq FROM sync_tombstones WHERE entity_id = ?', [
      activityId,
    ])
    expect(tombstone).not.toBeNull()
    expect(tombstone!.entity_type).toBe('activity')
    expect(tombstone!.sync_seq).toBeGreaterThan(0)

    const afterDelete = await apiJson<{ total: number }>(engine2, '/activities')
    expect(afterDelete.data.total).toBe(0)

    driver2.close()
  })

  it('hides a second import of the same ride and leaves it out of every total', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)
    const upload = async (file: File) => {
      const form = new FormData()
      form.append('file', file, file.name)
      const res = await apiJson<{ activity_ids: string[] }>(engine, '/activities/upload', {
        method: 'POST',
        body: form,
      })
      return res.data.activity_ids[0]!
    }
    // An FTP gives each ride a training load, so the load list names the rides it counts.
    await apiJson(engine, '/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"1"' },
      body: JSON.stringify({ ftp: 260 }),
    })
    // Same start time, different bytes: the same ride exported twice (e.g. from Garmin and Strava).
    const originalId = await upload(sampleGpxFile('Morning Ride', '2026-12-05T01:00:00Z', 240))
    const duplicateId = await upload(
      sampleGpxFile('Morning Ride copy', '2026-12-05T01:00:00Z', 250),
    )

    const original = await apiJson<{ is_hidden: boolean }>(engine, `/activities/${originalId}`)
    const duplicate = await apiJson<{ is_hidden: boolean }>(engine, `/activities/${duplicateId}`)
    expect(original.data.is_hidden).toBe(false)
    expect(duplicate.data.is_hidden).toBe(true)

    const summary = await apiJson<{ activity_count: number }>(
      engine,
      '/activities/summaries?period=year&year=2026',
    )
    expect(summary.data.activity_count).toBe(1)
    const eddington = await apiJson<{ ride_days: number }>(
      engine,
      '/activities/summaries/eddington',
    )
    expect(eddington.data.ride_days).toBe(1)
    const load = await apiJson<{ rides: Array<{ activity_id: string }> }>(
      engine,
      '/activities/summaries/training-load?start_date=2026-12-01&end_date=2026-12-06',
    )
    expect(load.data.rides.map((r) => r.activity_id)).toEqual([originalId])
    const curve = await apiJson<{ rides_with_power: number }>(engine, '/activities/power-curve')
    expect(curve.data.rides_with_power).toBe(1)
    const effort = await apiJson<{ power: number[]; heart_rate: number[] }>(
      engine,
      `/activities/${originalId}/effort-preview`,
    )
    expect(effort.data.power.length).toBeGreaterThan(1)
    expect(effort.data.power.length).toBeLessThanOrEqual(96)
    expect(new Set(effort.data.power)).toEqual(new Set([240]))
    expect(new Set(effort.data.heart_rate)).toEqual(new Set([152]))
    expect((await apiJson(engine, '/activities/missing/effort-preview')).status).toBe(404)
    const heatmap = await apiJson<{ total_activities: number }>(engine, '/activities/heatmap')
    expect(heatmap.data.total_activities).toBe(1)
    const explorer = await apiJson<{ rides: number }>(engine, '/activities/heatmap/explorer')
    expect(explorer.data.rides).toBe(1)
  })

  it('keeps excluded types filterable but omits their mileage and time from goals and gear', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'))
    try {
      const post = (path: string, body: object) =>
        apiJson<{ id: string }>(engine, path, { method: 'POST', body: JSON.stringify(body) })
      const gear = (await post('/gears', { gear_type: 'bike', nickname: 'Road' })).data.id
      expect((await post('/gear-components', { gear_id: gear, type: 'chain' })).status).toBe(201)
      expect((await post('/profile/goals', { goal_distance: 200 })).status).toBe(201)
      for (const [hidden, type] of [
        [0, 'ride'],
        [1, 'gravel_ride'],
      ] as const) {
        await db.execute(
          `INSERT INTO activities (id,user_id,name,activity_type,visibility,is_hidden,
          gear_id,start_time,timezone,local_date,distance,total_timer_time,total_elapsed_time,
          privacy_json,created_at,updated_at,field_clocks_json)
          VALUES (?, 'rider', 'ride', ?, 'private', ?, ?, '2026-11-10T12:00:00Z','UTC','2026-11-10',100,60,90,'{}','2026-11-10','2026-11-10','{}')`,
          [type, type, hidden, gear],
        )
      }
      expect.soft((await apiJson(engine, '/activities/types')).data).toEqual({
        ride: 'ride',
        gravel_ride: 'gravel_ride',
      })
      expect.soft((await apiJson(engine, '/profile/goals/results')).data).toMatchObject({
        items: [{ total_activities_number: 1, total_distance: 100, total_duration: 90 }],
      })
      expect
        .soft((await apiJson(engine, '/gears/' + gear)).data)
        .toMatchObject({ total_distance: 100, total_time: 60 })
      expect
        .soft((await apiJson(engine, '/gears/' + gear + '/components')).data)
        .toMatchObject({ items: [{ current_distance: 100, current_time: 60 }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts pauses in duration goals and caps rounded progress like the desktop', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'))
    try {
      const goal = await apiJson(engine, '/profile/goals', {
        method: 'POST',
        body: JSON.stringify({
          interval: 'weekly',
          activity_type: 'bike',
          goal_type: 'duration',
          goal_duration: 3600,
        }),
      })
      expect(goal.status).toBe(201)
      const addRide = (id: string, elapsed: number | null, timer: number) =>
        db.execute(
          `INSERT INTO activities (id,user_id,name,activity_type,visibility,is_hidden,
          start_time,timezone,local_date,total_timer_time,total_elapsed_time,privacy_json,created_at,updated_at,field_clocks_json)
          VALUES (?, 'rider','ride','ride','private',0,'2026-11-10T12:00:00Z','UTC','2026-11-10',?,?,'{}','2026-11-10','2026-11-10','{}')`,
          [id, timer, elapsed],
        )
      await addRide('with-pauses', 2250, 1800)
      await addRide('unknown-elapsed', null, 120)
      expect((await apiJson(engine, '/profile/goals/results')).data).toMatchObject({
        items: [{ total_duration: 2250, percentage_completed: 62 }],
      })
      await addRide('over-target', 1800, 1600)
      expect((await apiJson(engine, '/profile/goals/results')).data).toMatchObject({
        items: [{ total_duration: 4050, percentage_completed: 100 }],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('works cleanly with the browser MemoryLocalSqlDriver fallback', async () => {
    const driver = new MemoryLocalSqlDriver({ persistKey: null })
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)

    const file = sampleGpxFile('Browser Fallback Ride', '2026-12-06T07:00:00Z', 210)
    const form = new FormData()
    form.append('file', file, file.name)
    const upload = await apiJson<{ activity_ids: string[] }>(engine, '/activities/upload', {
      method: 'POST',
      body: form,
    })
    expect(upload.status).toBe(202)
    expect(upload.data.activity_ids).toHaveLength(1)

    const feed = await apiJson<{ items: Array<{ name: string }> }>(engine, '/activities/feed')
    expect(feed.data.items).toHaveLength(1)
    expect(feed.data.items[0]!.name).toBe('Browser Fallback Ride')
  })

  it('matches same-origin /api/v1/* on iOS capacitor://localhost and Android https://localhost while skipping external origins', () => {
    const iosLoc = {
      protocol: 'capacitor:',
      host: 'localhost',
      href: 'capacitor://localhost/#/home',
    }
    const androidLoc = { protocol: 'https:', host: 'localhost', href: 'https://localhost/#/home' }

    expect(resolveSameOriginLocalApiUrl('/api/v1/profile?x=1', iosLoc)).toBe(
      'http://local.velotrace/api/v1/profile?x=1',
    )
    expect(resolveSameOriginLocalApiUrl('capacitor://localhost/api/v1/activities', iosLoc)).toBe(
      'http://local.velotrace/api/v1/activities',
    )
    expect(resolveSameOriginLocalApiUrl('/api/v1/public/server-settings', androidLoc)).toBe(
      'http://local.velotrace/api/v1/public/server-settings',
    )
    expect(
      resolveSameOriginLocalApiUrl('https://localhost/api/v1/auth/local-sign-in', androidLoc),
    ).toBe('http://local.velotrace/api/v1/auth/local-sign-in')

    // External APIs, protocol-relative URLs, wrong ports, and Capacitor native file bridges must pass through
    expect(
      resolveSameOriginLocalApiUrl('https://api.example.com/api/v1/profile', iosLoc),
    ).toBeNull()
    expect(
      resolveSameOriginLocalApiUrl('https://api.example.com/api/v1/profile', androidLoc),
    ).toBeNull()
    expect(resolveSameOriginLocalApiUrl('//evil.example/api/v1/profile', androidLoc)).toBeNull()
    expect(
      resolveSameOriginLocalApiUrl('http://localhost:8080/api/v1/profile', androidLoc),
    ).toBeNull()
    expect(
      resolveSameOriginLocalApiUrl('capacitor://localhost/_capacitor_file_/tmp/export.zip', iosLoc),
    ).toBeNull()
  })
})
