import { crc32 } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProfileExportStatus, ProfileImportStatus } from '@/features/profile/types'
import { LocalDatabase, LOCAL_USER_ID } from '@/local/db/database'
import { MemoryLocalSqlDriver, type LocalSqlDriver } from '@/local/db/driver'
import { attachLocalActivityMediaBytes } from '@/local/handlers/activities'
import { buildLocalRequest } from '@/local/handlers/httpHelpers'
import { openZipArchive } from '@/local/parsers/zipReader'
import { createStoredZip } from '@/local/parsers/zipWriter'
import { LocalApiEngine } from '@/local/router'

import { NodeSqliteDriver } from './nodeSqliteDriver'

const encoder = new TextEncoder()
const gpx = encoder.encode(
  '<gpx version="1.1"><trk><type>cycling</type><trkseg>' +
    '<trkpt lat="31.3" lon="121.4"><time>2026-03-08T09:00:00Z</time></trkpt>' +
    '<trkpt lat="31.4" lon="121.5"><time>2026-03-08T09:04:00Z</time></trkpt>' +
    '</trkseg></trk></gpx>',
)
const manifest = 'velotrace-local-backup.json'
const drivers: NodeSqliteDriver[] = []

afterEach(() => {
  for (const driver of drivers.splice(0)) driver.cleanup()
  vi.restoreAllMocks()
})

async function createEngine(driver: LocalSqlDriver = new NodeSqliteDriver()) {
  if (driver instanceof NodeSqliteDriver) drivers.push(driver)
  const db = new LocalDatabase(driver)
  await db.init()
  return new LocalApiEngine(db)
}

function request(engine: LocalApiEngine, path: string, method = 'GET', body?: BodyInit) {
  return engine.handleRequest(
    buildLocalRequest('http://local.velotrace/api/v1' + path, {
      method,
      body,
      headers: method === 'PATCH' ? { 'If-Match': '"1"' } : undefined,
    }),
  )
}

async function post(engine: LocalApiEngine, path: string, body: object) {
  const res = await request(engine, path, 'POST', JSON.stringify(body))
  expect(res.ok).toBe(true)
  return res.json() as Promise<{ id: string }>
}

function upload(engine: LocalApiEngine, bytes: Uint8Array<ArrayBuffer>) {
  const body = new FormData()
  body.append('file', new File([bytes], 'import.zip', { type: 'application/zip' }))
  return request(engine, '/profile/import', 'POST', body)
}

async function importArchive(engine: LocalApiEngine, bytes: Uint8Array<ArrayBuffer>) {
  const res = await upload(engine, bytes)
  expect(res.status).toBe(202)
  const job: ProfileImportStatus = await res.json()
  expect(job).toMatchObject({ kind: 'profile_import', status: 'succeeded', error_code: null })
  expect(await (await request(engine, '/jobs/' + job.id)).json()).toEqual(job)
  return job.imported
}

async function exportArchive(engine: LocalApiEngine) {
  const res = await request(engine, '/profile/export', 'POST')
  expect(res.status).toBe(202)
  const job: ProfileExportStatus = await res.json()
  expect(job).toMatchObject({ kind: 'profile_export', status: 'succeeded', error_code: null })
  const latest = await request(engine, '/jobs?kind=profile_export&num_records=1')
  expect(await latest.json()).toMatchObject({ items: [job] })
  const download = await request(engine, '/profile/export/download')
  expect(download.status).toBe(200)
  expect(download.headers.get('Content-Type')).toBe('application/zip')
  expect(download.headers.get('Content-Disposition')).toBe(
    'attachment; filename=user_' + LOCAL_USER_ID + '_export.zip',
  )
  const bytes = new Uint8Array(await download.arrayBuffer())
  expect(job.size_bytes).toBe(bytes.length)
  return bytes
}

describe('local profile data transfer', () => {
  it('restores all 17 tables and referenced files into a fresh SQLite database exactly once', async () => {
    const source = await createEngine()
    expect((await request(source, '/profile/export/download')).status).toBe(404)
    await request(
      source,
      '/profile',
      'PATCH',
      JSON.stringify({ name: '骑手', timezone: 'Asia/Shanghai' }),
    )
    const gear = await post(source, '/gears', { gear_type: 'bike', nickname: 'Road' })
    await post(source, '/gear-components', {
      gear_id: gear.id,
      type: 'chain',
      brand: 'K',
      model: '9',
    })
    await request(
      source,
      '/profile/default-gear',
      'PATCH',
      JSON.stringify({ ride_gear_id: gear.id }),
    )
    await post(source, '/profile/goals', { goal_distance: 100 })
    await request(source, '/health/targets', 'PATCH', JSON.stringify({ steps: 9000 }))
    await post(source, '/health/weight', { weight_kg: 70 })
    await post(source, '/health/sleep', { total_sleep_seconds: 20000 })
    await post(source, '/health/steps', { steps: 900 })
    await post(source, '/health/water', { amount_ml: 375 })
    await post(source, '/health/fasting', { fast_start_time: '2026-03-08T08:00:00Z' })
    await post(source, '/health/poop', {
      date_time: '2026-03-08T09:00:00Z',
      bristol_type: 'type_5',
    })

    const id = (await source.ingestFile(gpx, 'track.gpx')).activityIds[0]!
    await source.db.execute(
      'INSERT OR REPLACE INTO activity_power_bests (activity_id, duration_seconds, watts) VALUES (?, ?, ?)',
      [id, 60, 220],
    )
    await source.db.execute(
      'INSERT INTO activity_laps (id, activity_id, lap_index, updated_at, sync_seq) VALUES (?, ?, ?, ?, ?)',
      ['lap', id, 8, '2026-03-08', 10],
    )
    expect(
      await attachLocalActivityMediaBytes(
        source.context,
        id,
        'track.jpg',
        new Uint8Array([255, 216, 255, 1, 2, 3, 4, 5]),
      ),
    ).toBe(true)
    const photos = new FormData()
    photos.append('files', new File(['photo'], 'photo.jpg'))
    photos.append('metadata', JSON.stringify([{ latitude: 30, longitude: 30 }]))
    expect((await request(source, '/activities/heatmap/photos', 'POST', photos)).status).toBe(201)
    const avatar = new FormData()
    avatar.append('file', new File(['avatar'], 'avatar.jpg'))
    expect((await request(source, '/profile/photo', 'PUT', avatar)).status).toBe(200)
    await source.db.driver.writeFile('media/unused.jpg', new Uint8Array([7]))

    const bytes = await exportArchive(source)
    const zip = openZipArchive(bytes)
    expect(zip.has(manifest)).toBe(true)
    expect(zip.has('media/unused.jpg')).toBe(false)
    expect(zip.has('streams/' + id + '.json.gz')).toBe(true)
    expect(zip.entries.filter((x) => x.name.startsWith('media/'))).toHaveLength(3)
    expect(zip.entries.filter((x) => x.name.startsWith('raw/'))).toHaveLength(1)
    const text = new TextDecoder().decode((await zip.readEntry(manifest))!)
    expect(text).not.toContain('sync_meta')
    expect(text).not.toContain('sync_peers')
    const destination = await createEngine()
    expect(await importArchive(destination, bytes)).toEqual({ activities: 1, gears: 1 })
    expect(await importArchive(destination, bytes)).toEqual({ activities: 0, gears: 0 })
    for (const table of [
      'user_profile',
      'activities',
      'activity_laps',
      'activity_media',
      'footprint_photos',
      'gears',
      'gear_components',
      'goals',
      'health_targets',
      'health_weight',
      'health_sleep',
      'health_steps',
      'health_water',
      'health_fasting',
      'health_poop',
      'activity_power_bests',
      'explorer_tiles',
    ]) {
      const query = 'SELECT * FROM ' + table
      const rows = await source.db.query(query)
      expect(rows.length).toBeGreaterThan(0)
      const restored = await destination.db.query(query)
      expect(restored).toHaveLength(rows.length)
      for (const [i, row] of rows.entries()) {
        const fields = Object.fromEntries(
          Object.entries(row).filter(
            ([key]) => !['sync_seq', 'updated_at', 'version', 'field_clocks_json'].includes(key),
          ),
        )
        expect(restored[i]).toMatchObject(fields)
      }
    }
    for (const entry of zip.entries) {
      const data = (await zip.readEntry(entry))!
      expect(entry.compressionMethod).toBe(0)
      expect(new DataView(bytes.buffer).getUint32(entry.localHeaderOffset + 14, true)).toBe(
        crc32(data),
      )
    }
    for (const entry of zip.entries.filter(({ name }) => name !== manifest)) {
      const data = await zip.readEntry(entry)
      expect(data).toEqual(await source.db.driver.readFile(entry.name))
      expect(data).toEqual(await destination.db.driver.readFile(entry.name))
    }
    expect(await destination.db.readActivityStreams(id)).toEqual(
      await source.db.readActivityStreams(id),
    )
  })

  it('maps duplicate gear and activity keys to local ids, including child references', async () => {
    const source = await createEngine(new MemoryLocalSqlDriver())
    const target = await createEngine(new MemoryLocalSqlDriver())
    const bike = { gear_type: 'bike', nickname: 'Tour' }
    const from = await post(source, '/gears', bike)
    const to = await post(target, '/gears', bike)
    await post(source, '/gear-components', { gear_id: from.id, type: 'chain' })
    await request(
      source,
      '/profile/default-gear',
      'PATCH',
      JSON.stringify({ ride_gear_id: from.id }),
    )
    const original = (await source.ingestFile(gpx, 'x.gpx')).activityIds[0]!
    const existing = (await target.ingestFile(gpx, 'other.gpx')).activityIds[0]!
    await attachLocalActivityMediaBytes(
      source.context,
      original,
      'a.jpg',
      new Uint8Array([255, 216, 255, 1, 2, 3, 4, 5]),
    )
    const bytes = await exportArchive(source)
    expect(await importArchive(target, bytes)).toEqual({ activities: 0, gears: 0 })
    expect(await target.db.query('SELECT gear_id FROM gear_components')).toEqual([
      { gear_id: to.id },
    ])
    expect(await target.db.query('SELECT activity_id FROM activity_media')).toEqual([
      { activity_id: existing },
    ])
    expect(await (await request(target, '/profile/default-gear')).json()).toMatchObject({
      ride_gear_id: to.id,
    })
    expect(await target.db.driver.existsFile('streams/' + original + '.json.gz')).toBe(false)
  })

  it.each(['export', 'import'] as const)(
    'rejects an overlapping %s and identifies the active job',
    async (direction) => {
      const engine = await createEngine()
      const time = new Date().toISOString()
      engine.context.jobs.set('active', {
        id: 'active',
        kind: direction === 'export' ? 'profile_export' : 'profile_import',
        status: direction === 'export' ? 'running' : 'pending',
        created_at: time,
        updated_at: time,
        finished_at: null,
      })
      const result = await request(engine, '/profile/' + direction, 'POST')
      expect(result.status).toBe(409)
      expect(await result.json()).toMatchObject({
        type: 'urn:velotrace:error:conflict',
        job_id: 'active',
      })
    },
  )

  it('rejects missing, broken or empty archives and clears the running job', async () => {
    const engine = await createEngine()
    expect((await request(engine, '/profile/import', 'POST', new FormData())).status).toBe(422)
    expect((await upload(engine, encoder.encode('not a zip'))).status).toBe(400)
    const empty = new Uint8Array(22)
    empty.set([80, 75, 5, 6])
    expect((await upload(engine, empty)).status).toBe(400)
    expect([...engine.context.jobs.values()].every((job) => job.status === 'failed')).toBe(true)
  })

  it('reports storage errors and permits retrying the export', async () => {
    const engine = await createEngine()
    vi.spyOn(engine.db.driver, 'writeFile').mockRejectedValueOnce(new Error('disk full'))
    const failed = await request(engine, '/profile/export', 'POST')
    expect(failed.status).toBe(202)
    expect(await failed.json()).toMatchObject({
      kind: 'profile_export',
      status: 'failed',
      error_code: 'processing_failed',
    })
    await exportArchive(engine)
  })
})

describe('profile import formats and consistency', () => {
  it('rejects a damaged file payload and rolls back the other files in the backup', async () => {
    const source = await createEngine()
    const id = (await source.ingestFile(gpx, 'ride.gpx')).activityIds[0]!
    const bytes = await exportArchive(source)
    const zip = openZipArchive(bytes)
    const stream = zip.getEntry('streams/' + id + '.json.gz')!
    const offset = stream.localHeaderOffset + 30 + encoder.encode(stream.name).length
    bytes[offset] = bytes[offset]! ^ 1
    const target = await createEngine()
    expect((await upload(target, bytes)).status).toBe(400)
    expect(await target.db.query('SELECT id FROM activities')).toEqual([])
    for (const entry of zip.entries.filter((e) => e.name !== manifest)) {
      expect(await target.db.driver.existsFile(entry.name)).toBe(false)
    }
  })

  it('restores missing files on repeat import without duplicating the activity', async () => {
    const source = await createEngine()
    const id = (await source.ingestFile(gpx, 'ride.gpx')).activityIds[0]!
    const bytes = await exportArchive(source)
    const target = await createEngine()
    const files = openZipArchive(bytes).entries.filter((e) => e.name !== manifest)
    expect(await importArchive(target, bytes)).toEqual({ activities: 1, gears: 0 })
    const gpsPath = 'streams/' + id + '.gps.json.gz'
    expect(await target.db.driver.existsFile(gpsPath)).toBe(true)
    for (const { name } of files) expect(await target.db.driver.deleteFile(name)).toBe(true)
    await target.db.driver.writeFile(gpsPath, new Uint8Array([1, 2, 3]))
    expect(await importArchive(target, bytes)).toEqual({ activities: 0, gears: 0 })
    expect(await target.db.readActivityGpsCoordinates(id)).toEqual([
      [121.4, 31.3],
      [121.5, 31.4],
    ])
    for (const { name } of files) {
      expect(await target.db.driver.readFile(name)).toEqual(await source.db.driver.readFile(name))
    }
  })

  it('queues simultaneous edits behind a profile restore and streams the uploaded archive', async () => {
    const source = await createEngine()
    const date = '2026-03-08'
    await post(source, '/health/steps', { date, steps: 100 })
    await source.ingestFile(gpx, 'ride.gpx')
    const backup = new File([await exportArchive(source)], 'backup.zip')
    const fullRead = vi.fn<Blob['arrayBuffer']>(() => {
      throw new Error('Unexpected full archive read')
    })
    Object.defineProperty(backup, 'arrayBuffer', { value: fullRead })
    const form = new FormData()
    form.append('file', backup)
    const target = await createEngine()
    const restore = target.db.restoreActivityStreams.bind(target.db)
    let edit: Promise<Response> | undefined
    vi.spyOn(target.db, 'restoreActivityStreams').mockImplementationOnce(async (id, bytes) => {
      edit = request(target, '/health/steps', 'POST', JSON.stringify({ date, steps: 200 }))
      await restore(id, bytes)
    })
    const response = await request(target, '/profile/import', 'POST', form)
    expect(await response.json()).toMatchObject({ status: 'succeeded' })
    expect(fullRead).not.toHaveBeenCalled()
    expect((await edit)?.status).toBe(200)
    expect(await target.db.query('SELECT steps, version FROM health_steps')).toEqual([
      { steps: 200, version: 2 },
    ])
  })

  it('imports server gear, goals and activities, using original tracks when available', async () => {
    const target = await createEngine()
    const files = new Map([
      [
        'data/gears.json',
        encoder.encode(
          JSON.stringify([{ id: 'g', gear_type: 'bike', nickname: 'Road', active: false }]),
        ),
      ],
      [
        'data/user_goals.json',
        encoder.encode(
          JSON.stringify([
            {
              id: 'goal',
              interval: 'weekly',
              activity_type: 'bike',
              goal_type: 'distance',
              goal_distance: 123,
            },
          ]),
        ),
      ],
      [
        'data/activities.json',
        encoder.encode(
          JSON.stringify([
            {
              id: 'a',
              gear_id: 'g',
              name: 'Recorded',
              activity_type: 'ride',
              start_time: '2026-03-08T09:00:00Z',
              distance: 100,
            },
            {
              id: 'b',
              gear_id: 'g',
              name: 'Manual',
              activity_type: 'ride',
              start_time: '2026-03-08T02:00:00Z',
              timezone: 'America/Los_Angeles',
              distance: 20,
            },
          ]),
        ),
      ],
      ['activity_files/a.gpx', gpx],
    ])
    const zip = createStoredZip(files)
    expect(await importArchive(target, zip)).toEqual({ activities: 2, gears: 1 })
    expect(await importArchive(target, zip)).toEqual({ activities: 0, gears: 0 })
    const rows = await target.db.query('SELECT * FROM activities ORDER BY name')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      name: 'Manual',
      local_date: '2026-03-07',
      distance: 20,
      gear_id: 'g',
      user_id: LOCAL_USER_ID,
    })
    expect(rows[1]).toMatchObject({ name: 'Recorded', gear_id: 'g', has_gps: 1 })
    expect(await target.db.query('SELECT active FROM gears')).toEqual([{ active: 0 }])
    expect(await target.db.query('SELECT goal_distance FROM goals')).toEqual([
      { goal_distance: 123 },
    ])
  })

  it('delegates generic and Strava archives to the local activity importer', async () => {
    for (const strava of [false, true]) {
      const target = await createEngine()
      const files = new Map([['activities/track.gpx', gpx]])
      if (strava)
        files.set(
          'activities.csv',
          encoder.encode(
            'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Activity Gear,Filename\n1,2026-03-08,Strava trip,Ride,,,activities/track.gpx\n',
          ),
        )
      const bytes = createStoredZip(files)
      expect(await importArchive(target, bytes)).toEqual({ activities: 1, gears: 0 })
      expect(await importArchive(target, bytes)).toEqual({ activities: 0, gears: 0 })
      expect(await target.db.query('SELECT name FROM activities')).toEqual([
        { name: strava ? 'Strava trip' : 'Workout' },
      ])
    }
  })

  it.each(['server', 'generic'])(
    'reports partial %s imports with the actual counts',
    async (format) => {
      const target = await createEngine()
      const folder = format === 'server' ? 'activity_files/' : 'activities/'
      const files = new Map([
        [folder + 'broken.gpx', encoder.encode('<gpx/>')],
        [folder + 'ok.gpx', gpx],
      ])
      if (format === 'server') files.set('data/activities.json', encoder.encode('[]'))
      const res = await upload(target, createStoredZip(files))
      expect(res.status).toBe(202)
      expect(await res.json()).toMatchObject({
        kind: 'profile_import',
        status: 'failed',
        error_code: 'files_incomplete',
        imported: { activities: 1, gears: 0 },
      })
      expect(await target.db.query('SELECT id FROM activities')).toHaveLength(1)
    },
  )

  it('rejects a snapshot with missing files, unsafe media references or invalid SQL fields before restoring', async () => {
    const source = await createEngine()
    await request(source, '/profile', 'PATCH', JSON.stringify({ name: 'Backup' }))
    const target = await createEngine()
    const zip = openZipArchive(await exportArchive(source))
    const text = new TextDecoder().decode((await zip.readEntry(manifest))!)
    for (const edits of [
      { photo_path: 'media/missing.jpg' },
      { photo_path: 'exports/other.zip' },
      { 'name) VALUES (1)': 'x' },
    ]) {
      const snapshot = JSON.parse(text) as { tables: { user_profile: Record<string, unknown>[] } }
      Object.assign(snapshot.tables.user_profile[0]!, edits)
      const files = new Map([
        [manifest, encoder.encode(JSON.stringify(snapshot))],
        ['exports/other.zip', gpx],
      ])
      expect((await upload(target, createStoredZip(files))).status).toBe(400)
      expect(await target.db.query('SELECT name FROM user_profile')).toEqual([{ name: 'Rider' }])
      expect(await target.db.driver.existsFile('exports/other.zip')).toBe(false)
    }
  })

  it('rolls back files created during a failed restore without touching the previous data', async () => {
    const from = await createEngine()
    const id = (await from.ingestFile(gpx, 'ride.gpx')).activityIds[0]!
    const bytes = await exportArchive(from)
    const to = await createEngine()
    const rawPath = openZipArchive(bytes).entries.find((e) => e.name.startsWith('raw/'))!.name
    await to.db.driver.writeFile(rawPath, gpx)
    vi.spyOn(to.db, 'executeBatch').mockRejectedValueOnce(new Error('write failed'))
    const failed = await upload(to, bytes)
    expect(await failed.json()).toMatchObject({ status: 'failed', error_code: 'processing_failed' })
    expect(await to.db.query('SELECT * FROM activities')).toEqual([])
    expect(await to.db.driver.existsFile('streams/' + id + '.json.gz')).toBe(false)
    expect(await to.db.driver.existsFile('streams/' + id + '.gps.json.gz')).toBe(false)
    expect(Buffer.compare((await to.db.driver.readFile(rawPath))!, gpx)).toBe(0)
  })
})
