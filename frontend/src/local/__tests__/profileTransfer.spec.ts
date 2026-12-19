import { readFileSync } from 'node:fs'
import { crc32 } from 'node:zlib'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ActivityWorkoutSets from '@/features/activities/components/ActivityWorkoutSets.vue'
import {
  fetchActivityDetail,
  fetchActivityExerciseTitles,
} from '@/features/activities/services/activities'
import { fetchSleepEntries, fetchSleepEntry } from '@/features/health/services/health'
import i18n from '@/i18n'
import { installLocalMobile, uninstallLocalMobile } from '@/local/install'
import type { Schemas } from '@/types'
import type { ProfileExportStatus, ProfileImportStatus } from '@/features/profile/types'
import { sha256Hex } from '@/local/db/crypto'
import { LocalDatabase, LOCAL_USER_ID } from '@/local/db/database'
import { MemoryLocalSqlDriver, type LocalSqlDriver } from '@/local/db/driver'
import { attachLocalActivityMediaBytes } from '@/local/handlers/activities'
import { buildLocalRequest } from '@/local/handlers/httpHelpers'
import { openZipArchive } from '@/local/parsers/zipReader'
import { createStoredZip } from '@/local/parsers/zipWriter'
import { LocalApiEngine } from '@/local/router'

import { buildTestZip } from './buildTestZip'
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

async function profileJsonArchive(engine: LocalApiEngine) {
  const archive = openZipArchive(await exportArchive(engine))
  const files = new Map<string, Uint8Array>()
  for (const entry of archive.entries) {
    const path = entry.name === manifest ? 'profile.json' : 'files/' + entry.name
    files.set(path, (await archive.readEntry(entry))!)
  }
  return createStoredZip(files)
}

describe('local profile data transfer', () => {
  it('restores all 20 tables and referenced files into a fresh SQLite database exactly once', async () => {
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
    await source.db.execute(
      'INSERT INTO activity_exercise_titles (exercise_category, exercise_name, wkt_step_name) VALUES (?, ?, ?)',
      [1, 2, 'Bench'],
    )
    await source.db.execute(
      'INSERT INTO activity_sets (id, activity_id, start_time, duration, repetitions, weight, set_type, category, category_subtype) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ['set', id, start, 30.5, 4, 20, 'active', 1, 2],
    )
    await source.db.execute(
      `INSERT INTO activity_workout_steps (id, activity_id, message_index, duration_type,
        duration_value, target_type, target_value, intensity, notes, exercise_category, exercise_name,
        exercise_weight, weight_display_unit, secondary_target_value)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['step', id, 0, 'time', 30.5, 'power', 100, 'active', 'Slow', 1, 2, 20, 'kg', '80'],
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
    expect(await importArchive(destination, bytes)).toEqual({
      activities: 1,
      gears: 1,
      activity_exercise_titles: 1,
      activity_sets: 1,
      activity_workout_steps: 1,
    })
    expect(await importArchive(destination, bytes)).toEqual({
      activities: 0,
      gears: 0,
      activity_exercise_titles: 0,
      activity_sets: 0,
      activity_workout_steps: 0,
    })
    for (const table of [
      'user_profile',
      'activities',
      'activity_laps',
      'activity_exercise_titles',
      'activity_sets',
      'activity_workout_steps',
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
        if (table === 'user_profile') {
          const defaults = JSON.parse(String(fields.default_gear_json))
          fields.default_gear_json = JSON.stringify({ ...defaults, version: defaults.version + 1 })
        }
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
      return restore(id, bytes)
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

function serverArchive(sections: Record<string, unknown>, files: Record<string, Uint8Array> = {}) {
  const entries = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(sections)) {
    entries.set('data/' + name + '.json', encoder.encode(JSON.stringify(data)))
  }
  for (const [name, data] of Object.entries(files)) entries.set(name, data)
  return createStoredZip(entries)
}

function archivedProfile(filename: string) {
  const document: Record<string, { json: unknown } | { base64: string }> = JSON.parse(
    readFileSync('../backend/tests/postgres/fixtures/' + filename, 'utf8'),
  )
  return buildTestZip(
    Object.entries(document).map(([name, entry]) => ({
      name,
      deflate: true,
      data: 'json' in entry ? JSON.stringify(entry.json) : Buffer.from(entry.base64, 'base64'),
    })),
  )
}

const start = '2026-03-08T09:00:00Z'
const activity = { id: 'a', name: 'Edited ride', start_time: start, activity_type: 'gravel_ride' }
const jpg = new Uint8Array([255, 216, 255, 1, 2, 3, 4, 5])
const flags = Object.fromEntries(
  [
    'start_time',
    'location',
    'map',
    'hr',
    'power',
    'cadence',
    'elevation',
    'speed',
    'pace',
    'laps',
    'workout_sets_steps',
    'gear',
  ].map((key, i) => ['hide_' + key, i % 2 === 0]),
)

describe('server profile archive sections', () => {
  it('restores the v0.21 archive with three distinct rides, their children, gear and health history', async () => {
    const target = await createEngine()
    const zip = archivedProfile('profile_export_archive_v0_21.json')
    const job = await target.importProfileBackup(zip, 'v0.21.zip')
    expect(job).toMatchObject({ status: 'succeeded', error_code: null })
    expect(job.imported).toEqual({
      activities: 3,
      gears: 2,
      activity_exercise_titles: 2,
      activity_sets: 6,
      activity_workout_steps: 6,
    })
    expect(target.context.jobs.get(job.id)?.imported?.activity_sets).toBe(6)
    for (const prefix of ['', '/public']) {
      const page = await (
        await request(target, prefix + '/activities/exercise-titles?num_records=1')
      ).json()
      expect(page).toMatchObject({
        total: 2,
        page: 1,
        page_size: 1,
        next: 2,
        items: [{ id: 1, exercise_category: 1, exercise_name: 2, wkt_step_name: 'Bench' }],
      })
    }
    const rides = await target.db.query('SELECT * FROM activities ORDER BY name')
    expect(rides).toHaveLength(3)
    for (const [i, ride] of rides.entries()) {
      expect(ride).toMatchObject({
        name: 'Ride ' + i,
        start_time: `2026-07-2${i}T09:00:00Z`,
        distance: 10000 + 1000 * i,
        dedup_key: null,
        has_gps: 0,
      })
      expect(await target.db.readActivityStreams(String(ride.id))).toEqual({
        heart_rate: [
          { time: `2026-07-2${i}T09:00:00`, hr: 121 },
          { time: `2026-07-2${i}T09:00:01`, hr: 122 },
        ],
      })
      expect(
        await target.db.query('SELECT id FROM activity_laps WHERE activity_id = ?', [ride.id!]),
      ).toHaveLength(2)
      const path = '/activities/' + ride.id
      const sets = await (await request(target, path + '/sets')).json()
      const steps = await (await request(target, path + '/workout-steps')).json()
      expect(sets).toMatchObject({
        total: 2,
        items: [
          {
            activity_id: ride.id,
            start_time: ride.start_time,
            duration: 30.5,
            repetitions: 10,
            weight: 20,
            set_type: 'active',
          },
          { activity_id: ride.id },
        ],
      })
      expect(steps).toMatchObject({
        total: 2,
        items: [
          { activity_id: ride.id, message_index: 0, duration_type: 'time', duration_value: 60 },
          { activity_id: ride.id, message_index: 1 },
        ],
      })
      expect(await (await request(target, path + '/detail')).json()).toMatchObject({
        sets,
        workout_steps: steps,
      })
      const media = await target.db.query(
        'SELECT file_path FROM activity_media WHERE activity_id = ?',
        [ride.id!],
      )
      expect(media).toHaveLength(1)
      expect(await target.db.readMediaFile(String(media[0]!.file_path))).toEqual(
        await openZipArchive(zip).readEntry(`activity_media/${ride.id}_seed${i}.png`),
      )
    }
    expect(rides[0]?.raw_file_hash).toEqual(expect.any(String))
    expect(rides[2]?.raw_file_hash).toBe(rides[0]?.raw_file_hash)
    expect(await target.db.query('SELECT id FROM activity_laps')).toHaveLength(6)
    expect(await target.db.query('SELECT id FROM activity_media')).toHaveLength(3)
    const gears = await target.db.query(
      'SELECT id, nickname, initial_distance FROM gears ORDER BY nickname',
    )
    expect(gears).toMatchObject([
      { nickname: 'Road Bike', initial_distance: 12500 },
      { nickname: 'Trail Shoes' },
    ])
    expect(await target.db.query('SELECT id FROM gear_components')).toHaveLength(2)
    expect(await (await request(target, '/profile/default-gear')).json()).toMatchObject({
      ride_gear_id: gears[0]!.id,
      run_gear_id: gears[1]!.id,
    })
    for (const [table, field, base] of [
      ['health_weight', 'weight_kg', 70],
      ['health_sleep', 'total_sleep_seconds', 27000],
      ['health_steps', 'steps', 8000],
      ['health_water', 'amount_ml', 1500],
    ] as const) {
      expect(await target.db.query(`SELECT date, ${field} FROM ${table} ORDER BY date`)).toEqual(
        [1, 2, 3].map((i) => ({ date: '2026-07-0' + i, [field]: base + i })),
      )
    }
    expect(await target.db.queryOne('SELECT weight_kg, sleep_seconds FROM health_targets')).toEqual(
      {
        weight_kg: 68,
        sleep_seconds: 28800,
      },
    )
    const repeat = await target.importProfileBackup(zip, 'v0.21.zip')
    expect(repeat.imported).toEqual({
      activities: 0,
      gears: 0,
      activity_exercise_titles: 0,
      activity_sets: 0,
      activity_workout_steps: 0,
    })
    expect(await target.db.query('SELECT id FROM activity_exercise_titles')).toHaveLength(2)
    expect(await target.db.query('SELECT id FROM activity_sets')).toHaveLength(6)
    expect(await target.db.query('SELECT id FROM activity_workout_steps')).toHaveLength(6)
    expect(await target.db.query('SELECT * FROM activities ORDER BY name')).toEqual(rides)
  })

  it('renders the archived workout through the local detail and exercise catalogue services', async ({
    onTestFinished,
  }) => {
    vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
    onTestFinished(() => {
      uninstallLocalMobile()
      vi.unstubAllEnvs()
    })
    const target = await installLocalMobile({ driver: new MemoryLocalSqlDriver() })
    await importArchive(target, archivedProfile('profile_export_archive_v0_21.json'))
    const ride = await target.db.queryOne<{ id: string }>(
      'SELECT id FROM activities ORDER BY name LIMIT 1',
    )
    const context = { authenticated: true }
    const detail = await fetchActivityDetail(ride!.id, context)
    const panel = mount(ActivityWorkoutSets, {
      props: {
        workoutSets: detail!.sets!,
        workoutSteps: detail!.workoutSteps!,
        exerciseTitles: await fetchActivityExerciseTitles(context),
      },
      global: { plugins: [i18n] },
    })
    onTestFinished(() => panel.unmount())
    const tables = panel.findAll('tbody')
    expect(tables.map((table) => table.findAll('tr').length)).toEqual([2, 2])
    expect(tables[1]!.text()).toContain('Bench')
  })

  it.each(['integer archive', 'users', 'activities_001', 'gear', 'gears', 'health_targets'])(
    'refuses legacy IDs in %s before any SQLite or file writes',
    async (section) => {
      const target = await createEngine()
      const zip =
        section === 'integer archive'
          ? archivedProfile('profile_export_archive.json')
          : serverArchive(
              {
                users: [],
                user_profile: [{ name: 'Changed' }],
                [section]: [{ id: section === 'gear' ? 7 : '007' }],
              },
              { 'user_images/avatar.jpg': jpg },
            )
      const snapshot = () =>
        Promise.all(
          ['user_profile', 'gears', 'activities', 'health_weight', 'sync_meta'].map((table) =>
            target.db.query('SELECT * FROM ' + table),
          ),
        )
      const before = await snapshot()
      const driver = target.db.driver
      const writes = [
        vi.spyOn(driver, 'execute'),
        vi.spyOn(driver, 'executeBatch'),
        vi.spyOn(driver, 'writeFile'),
        vi.spyOn(driver, 'deleteFile'),
      ]
      const response = await upload(target, zip)
      expect(response.status).toBe(202)
      const job = await response.json()
      expect(job).toMatchObject({ status: 'failed', error_code: 'older_version', imported: null })
      expect(await (await request(target, '/jobs/' + job.id)).json()).toEqual(job)
      for (const write of writes) expect(write).not.toHaveBeenCalled()
      expect(await snapshot()).toEqual(before)
    },
  )

  it.each(['server', 'local'])(
    'merges sharded workout data with a matching activity and distinct title IDs (%s)',
    async (format) => {
      const ride = { ...activity, dedup_key: 'same-session' }
      const title = { id: 7, exercise_category: 1, exercise_name: 2, wkt_step_name: 'Bench' }
      const set = { id: 's', activity_id: 'a', start_time: start, set_type: 'active', duration: 12 }
      const step = { id: 'w', activity_id: 'a', message_index: 0, duration_type: 'time' }
      const target = await createEngine()
      await importArchive(
        target,
        serverArchive({
          activities: [{ ...ride, id: 'local' }],
          activity_exercise_titles: [title],
          activity_sets: [{ ...set, id: 'existing-set', activity_id: 'local' }],
          activity_workout_steps: [{ ...step, id: 'existing-step', activity_id: 'local' }],
        }),
      )
      let zip = serverArchive({
        activities: [ride],
        activity_exercise_titles_000: [{ ...title, id: 2, wkt_step_name: 'Renamed' }],
        activity_exercise_titles_001: [{ ...title, exercise_name: 3, wkt_step_name: 'Squat' }],
        activity_sets_000: [set],
        activity_sets_001: [{ ...set, id: 's2', start_time: null, set_type: 'rest' }],
        activity_workout_steps_000: [step],
        activity_workout_steps_001: [{ ...step, id: 'w2', message_index: 1 }],
      })
      if (format === 'local') {
        const source = await createEngine(new MemoryLocalSqlDriver())
        await importArchive(source, zip)
        zip = await exportArchive(source)
      }
      expect(await importArchive(target, zip)).toEqual({
        activities: 0,
        gears: 0,
        activity_exercise_titles: 1,
        activity_sets: 1,
        activity_workout_steps: 1,
      })
      expect(await importArchive(target, zip)).toEqual({
        activities: 0,
        gears: 0,
        activity_exercise_titles: 0,
        activity_sets: 0,
        activity_workout_steps: 0,
      })
      expect(
        await target.db.query('SELECT * FROM activity_exercise_titles ORDER BY id'),
      ).toMatchObject([title, { exercise_name: 3, wkt_step_name: 'Squat' }])
      expect(
        await target.db.query('SELECT id, activity_id FROM activity_sets ORDER BY id'),
      ).toEqual([
        { id: 'existing-set', activity_id: 'local' },
        { id: 's2', activity_id: 'local' },
      ])
      expect(
        await target.db.query('SELECT id, activity_id FROM activity_workout_steps ORDER BY id'),
      ).toEqual([
        { id: 'existing-step', activity_id: 'local' },
        { id: 'w2', activity_id: 'local' },
      ])
    },
  )

  it.each(['server', 'local', 'profile.json'])(
    'keeps the counted ride when a hidden copy comes first in a %s backup',
    async (format) => {
      const hidden = { ...activity, is_hidden: true, distance: 101 }
      const counted = { ...activity, id: 'b', is_hidden: false, distance: 100, hide_map: true }
      let zip = serverArchive({ activities: [hidden, counted] }, { 'activity_files/a.gpx': gpx })
      if (format !== 'server') {
        const source = await createEngine()
        await importArchive(source, zip)
        await source.db.execute("UPDATE activities SET is_hidden = 0 WHERE id = 'b'")
        zip = format === 'local' ? await exportArchive(source) : await profileJsonArchive(source)
      }
      const target = await createEngine()
      expect(await importArchive(target, zip)).toEqual({ activities: 2, gears: 0 })
      expect(await importArchive(target, zip)).toEqual({ activities: 0, gears: 0 })
      expect(await target.db.query('SELECT id, is_hidden FROM activities ORDER BY id')).toEqual([
        { id: 'a', is_hidden: 1 },
        { id: 'b', is_hidden: 0 },
      ])
      expect(
        await (await request(target, '/activities/summaries?period=lifetime')).json(),
      ).toMatchObject({ activity_count: 1, total_distance: 100 })
      expect(await (await request(target, '/activities/b')).json()).toMatchObject({
        hide_map: true,
        visibility: 'private',
      })
    },
  )

  it('retains explicit same-start visibility decisions including numeric flags from text', async () => {
    const target = await createEngine()
    const rows = [
      { ...activity, is_hidden: '0' },
      { ...activity, id: 'b', is_hidden: '1' },
      { ...activity, id: 'c', is_hidden: false },
    ]
    await importArchive(target, serverArchive({ activities: rows }))
    expect(await target.db.query('SELECT id, is_hidden FROM activities ORDER BY id')).toEqual([
      { id: 'a', is_hidden: 0 },
      { id: 'b', is_hidden: 1 },
      { id: 'c', is_hidden: 0 },
    ])
  })

  it('matches Strava exports by their nested ID even if the backup ID and file differ', async () => {
    const target = await createEngine()
    const input = { ...activity, import_info: { strava_activity_id: 1111 } }
    await importArchive(target, serverArchive({ activities: [input] }))
    await importArchive(target, serverArchive({ activities: [{ ...input, id: 'b' }] }))
    expect(await target.db.query('SELECT id,strava_activity_id FROM activities')).toEqual([
      { id: 'a', strava_activity_id: '1111' },
    ])
  })

  it('keeps the inferred decision when legacy rows have no visibility flag', async () => {
    const target = await createEngine()
    await importArchive(
      target,
      serverArchive({ activities: [activity, { ...activity, id: 'b', is_hidden: false }] }),
    )
    expect(await target.db.query('SELECT id,is_hidden FROM activities ORDER BY id')).toEqual([
      { id: 'a', is_hidden: 0 },
      { id: 'b', is_hidden: 1 },
    ])
  })

  it('matches a missing file identity to an already imported ride under a different ID', async () => {
    const target = await createEngine()
    const local = (await target.ingestFile(gpx, 'recording.gpx')).activityIds[0]
    const source_file_hash = await sha256Hex(gpx)
    const backup = serverArchive({ activities: [{ ...activity, source_file_hash }] })
    await upload(target, backup)
    expect(await target.db.query('SELECT id FROM activities')).toEqual([{ id: local }])
  })

  it('keeps the Strava identity learned from an existing file for later archive children', async () => {
    const target = await createEngine()
    const local = (await target.ingestFile(gpx, 'recording.gpx')).activityIds[0]
    const source_file_hash = await sha256Hex(gpx)
    const input = { ...activity, import_info: { strava_activity_id: 1111 } }
    await upload(target, serverArchive({ activities: [{ ...input, source_file_hash }] }))
    await upload(
      target,
      serverArchive({
        activities: [{ ...input, id: 'b', source_file_hash: 'c'.repeat(64) }],
        activity_laps: [{ activity_id: 'b', id: 'lap-b', lap_index: 0 }],
      }),
    )
    expect(await target.db.query('SELECT id,strava_activity_id FROM activities')).toEqual([
      { id: local, strava_activity_id: '1111' },
    ])
    expect(await target.db.query('SELECT activity_id FROM activity_laps')).toEqual([
      { activity_id: local },
    ])
  })

  it('reports source warnings even when the remaining archive entries are readable', async () => {
    const target = await createEngine()
    const zip = serverArchive(
      { activities: [activity] },
      { 'export_warnings.json': encoder.encode('[{"kind":"media"}]') },
    )
    expect(await (await upload(target, zip)).json()).toMatchObject({
      error_code: 'files_incomplete',
      imported: { activities: 1 },
    })
  })

  it('recovers a missing original from the matching file without creating another ride', async () => {
    const target = await createEngine()
    const hash = await sha256Hex(gpx)
    const zip = serverArchive({ activities: [{ ...activity, source_file_hash: hash }] })
    expect
      .soft(await (await upload(target, zip)).json())
      .toMatchObject({ error_code: 'files_incomplete' })
    await target.ingestFile(gpx, 'ride.gpx')
    expect(await target.db.query('SELECT id,raw_file_hash FROM activities')).toEqual([
      { id: 'a', raw_file_hash: hash },
    ])
  })

  it('keeps exclusions without suppressing another counted activity', async () => {
    const target = await createEngine()
    const hidden = { ...activity, is_hidden: true }
    await importArchive(target, serverArchive({ activities: [hidden, { ...hidden, id: 'b' }] }))
    expect(await (await request(target, '/activities/types')).json()).toMatchObject({
      gravel_ride: 'gravel_ride',
    })
    await importArchive(target, serverArchive({ activities: [{ ...activity, id: 'c' }] }))
    expect(await target.db.query('SELECT id, is_hidden FROM activities ORDER BY id')).toEqual([
      { id: 'a', is_hidden: 1 },
      { id: 'b', is_hidden: 1 },
      { id: 'c', is_hidden: 0 },
    ])
  })

  it.each(['server', 'local'])(
    'respects existing visible records and preserves explicit same-start decisions (%s)',
    async (format) => {
      const target = await createEngine()
      await importArchive(target, serverArchive({ activities: [{ ...activity, distance: 100 }] }))
      let zip = serverArchive({
        activities_001: [
          { ...activity, id: 'b', start_time: '2026-03-08T10:00:00+01:00', distance: 101 },
          { ...activity, id: 'c', start_time: '2026-03-08T09:00:00.001Z', distance: 200 },
        ],
        activities_002: [
          { ...activity, id: 'd', start_time: '2026-03-08T09:00:00.001', distance: 202 },
        ],
      })
      if (format === 'local') {
        const source = await createEngine()
        await importArchive(source, zip)
        await source.db.execute('UPDATE activities SET is_hidden = 0')
        zip = await exportArchive(source)
      }
      expect(await importArchive(target, zip)).toEqual({ activities: 3, gears: 0 })
      expect(await importArchive(target, zip)).toEqual({ activities: 0, gears: 0 })
      expect(await target.db.query('SELECT id, is_hidden FROM activities ORDER BY id')).toEqual([
        { id: 'a', is_hidden: 0 },
        { id: 'b', is_hidden: 1 },
        { id: 'c', is_hidden: 0 },
        { id: 'd', is_hidden: format === 'local' ? 0 : 1 },
      ])
      expect(
        await (await request(target, '/activities/summaries?period=lifetime')).json(),
      ).toMatchObject({
        activity_count: format === 'local' ? 3 : 2,
        total_distance: format === 'local' ? 502 : 300,
      })
    },
  )

  it.each([true, false])(
    'claims an existing activity only once, reserving exact IDs first (exact match %s)',
    async (exact) => {
      const target = await createEngine()
      const id = (await target.ingestFile(gpx, 'local.gpx')).activityIds[0]!
      const { dedup_key } = (await target.db.queryOne('SELECT dedup_key FROM activities'))!
      const rows = [activity, { ...activity, id: 'b', name: 'Second ride' }]
      if (exact) rows.push({ ...activity, id, name: 'Original' })
      const zip = serverArchive(
        {
          activities: rows,
          activity_laps: [{ activity_id: 'b', id: 'lap-b', lap_index: 0 }],
        },
        { 'activity_files/a.gpx': gpx, 'activity_files/b.gpx': gpx },
      )
      expect(await importArchive(target, zip)).toEqual({ activities: exact ? 2 : 1, gears: 0 })
      const rides = await target.db.query('SELECT * FROM activities ORDER BY id')
      expect(rides).toHaveLength(rows.length)
      expect(rides.find((ride) => ride.id === id)).toMatchObject({ dedup_key, name: 'Workout' })
      expect(rides.find((ride) => ride.id === 'b')).toMatchObject({
        name: 'Second ride',
        dedup_key: null,
        stream_hash: null,
        raw_file_ext: 'gpx',
      })
      expect(
        await target.db.queryOne('SELECT activity_id FROM activity_laps WHERE id = ?', ['lap-b']),
      ).toEqual({ activity_id: 'b' })
      expect(await target.db.readActivityStreams('a')).toBeNull()
      expect(await importArchive(target, zip)).toEqual({ activities: 0, gears: 0 })
      expect(await target.db.query('SELECT * FROM activities ORDER BY id')).toEqual(rides)
    },
  )

  it('uses only the matching session of a shared TCX, independently of ZIP entry order', async () => {
    const target = await createEngine()
    const second = '2026-03-08T11:00:00Z'
    const session = (time: string, hr: number) =>
      `<Activity Sport="Biking"><Lap StartTime="${time}"><Track><Trackpoint>
        <Time>${time}</Time><HeartRateBpm><Value>${hr}</Value></HeartRateBpm>
      </Trackpoint></Track></Lap></Activity>`
    const tcx = encoder.encode(
      `<TrainingCenterDatabase><Activities>${session(start, 131)}${session(second, 150)}</Activities></TrainingCenterDatabase>`,
    )
    const zip = serverArchive(
      {
        activities: [
          activity,
          { ...activity, id: 'b', start_time: second },
          { ...activity, id: 'c', start_time: '2026-03-09T09:00:00Z' },
        ],
      },
      { 'activity_files/c.tcx': tcx, 'activity_files/b.tcx': tcx, 'activity_files/a.tcx': tcx },
    )
    expect(await importArchive(target, zip)).toEqual({ activities: 3, gears: 0 })
    const hash = await sha256Hex(tcx)
    expect(
      await target.db.query('SELECT id, raw_file_hash, dedup_key FROM activities ORDER BY id'),
    ).toEqual([
      { id: 'a', raw_file_hash: hash, dedup_key: 'file:' + hash },
      { id: 'b', raw_file_hash: hash, dedup_key: 'file:' + hash + '#1' },
      { id: 'c', raw_file_hash: hash, dedup_key: null },
    ])
    expect((await target.db.readActivityStreams('a'))?.heart_rate).toEqual([
      { time: start.slice(0, -1), hr: 131 },
    ])
    expect((await target.db.readActivityStreams('b'))?.heart_rate).toEqual([
      { time: second.slice(0, -1), hr: 150 },
    ])
    expect(await target.db.readActivityStreams('c')).toBeNull()
  })

  it.each(['activities', 'activities_001'])(
    'keeps edited %s metadata and fills only missing metrics from the track',
    async (key) => {
      const engine = await createEngine()
      const track = encoder.encode(new TextDecoder().decode(gpx).replace('09:04:00', '09:00:10'))
      const metadata = {
        ...activity,
        description: 'Edited description',
        private_notes: 'Only me',
        gear_id: 'g',
        timezone: 'Asia/Shanghai',
        local_date: '2026-03-09',
        city: 'Shanghai',
        town: 'Pudong',
        country: 'CN',
        workout_feeling: 60,
        workout_rpe: 80,
        visibility: 'followers',
        strava_activity_id: '12345',
        garminconnect_activity_id: 789,
        distance: 1234,
        average_hr: 120,
      }
      const bytes = serverArchive(
        {
          gears: [{ id: 'g', gear_type: 'bike', nickname: 'Gravel' }],
          [key]: [{ ...metadata, is_hidden: true, ...flags }],
        },
        { 'activity_files/a.gpx': track },
      )
      expect(await importArchive(engine, bytes)).toEqual({ activities: 1, gears: 1 })
      const row = await engine.db.queryOne('SELECT * FROM activities')
      expect(row).toMatchObject({
        ...metadata,
        is_hidden: 1,
        has_gps: 1,
        raw_file_ext: 'gpx',
        total_elapsed_time: 10,
      })
      expect(JSON.parse(String(row?.privacy_json))).toEqual(flags)
      expect(
        Buffer.compare((await engine.db.readRawFile(String(row?.raw_file_hash), 'gpx'))!, track),
      ).toBe(0)
      expect((await engine.db.readActivityStreams('a'))?.lat_lon).toHaveLength(2)
      expect((await engine.db.query('SELECT * FROM explorer_tiles')).length).toBeGreaterThan(0)
      expect((await engine.db.query('SELECT * FROM activity_laps')).length).toBeGreaterThan(0)
      expect(await importArchive(engine, bytes)).toEqual({ activities: 0, gears: 0 })
    },
  )

  it('reassembles numeric, string and named streams across shards, including GPS, laps, bests and tiles', async () => {
    const engine = await createEngine()
    const row = (stream_type: string | number, stream_waypoints: object[], activity_id = 'a') => ({
      activity_id,
      stream_type,
      stream_waypoints,
    })
    const power = [
      { time: 0, power: 200 },
      { time: 1, power: 300 },
    ]
    const points = [
      { time: start, lat: 31.3, lon: 121.4 },
      { time: '2026-03-08T09:04:00Z', lat: 31.4, lon: 121.5, segment_start: true },
    ]
    const bytes = serverArchive({
      activities_000: [activity],
      activities_001: [{ ...activity, id: 'b' }],
      activity_streams: [row('7', points), row(1, [{ time: start, hr: 114 }])],
      activity_streams_000: [
        row('power', power),
        row(3, [{ time: start, cad: 90 }]),
        row('elevation', [{ time: start, ele: 15 }]),
      ],
      activity_streams_001: [
        row(5, [{ time: start, vel: 5 }]),
        row('6', [{ time: start, pace: 0.2 }]),
        row(8, [{ time: start, temp: 16 }]),
        row(2, power, 'b'),
      ],
      activity_laps_000: [{ id: 'l1', activity_id: 'a', start_time: start, total_distance: 250 }],
      activity_laps_001: [{ id: 'l2', activity_id: 'a', total_distance: 450 }],
      activity_power_bests_001: [{ activity_id: 'b', duration_seconds: 60, watts: 355 }],
    })
    expect(await importArchive(engine, bytes)).toEqual({ activities: 2, gears: 0 })
    const bundle = await engine.db.readActivityStreams('a')
    expect(bundle).toMatchObject({
      lat_lon: points,
      heart_rate: [{ hr: 114 }],
      power: [{ power: 200 }, { power: 300 }],
      cadence: [{ cad: 90 }],
      elevation: [{ ele: 15 }],
      speed: [{ vel: 5 }],
      pace: [{ pace: 0.2 }],
      temperature: [{ temp: 16 }],
    })
    expect(await engine.db.driver.existsFile('streams/a.gps.json.gz')).toBe(true)
    const restored = await engine.db.queryOne('SELECT * FROM activities WHERE id = ?', ['a'])
    expect(restored).toMatchObject({ has_gps: 1, stream_hash: expect.any(String) })
    const preview = JSON.parse(String(restored?.route_preview_json))
    expect(preview).toEqual({
      points: [
        [121.4, 31.3],
        [121.5, 31.4],
      ],
      breaks: [1],
    })
    const rendered = await request(engine, '/activities/heatmap/previews/a')
    expect(await rendered.json()).toEqual({ id: 'a', ...preview })
    expect(await engine.db.readActivityGpsCoordinates('a')).toEqual([
      [121.4, 31.3],
      [121.5, 31.4],
    ])
    expect((await engine.db.query('SELECT * FROM explorer_tiles')).length).toBeGreaterThan(0)
    expect(
      await engine.db.query(
        'SELECT lap_index, total_distance FROM activity_laps ORDER BY lap_index',
      ),
    ).toEqual([
      { lap_index: 0, total_distance: 250 },
      { lap_index: 1, total_distance: 450 },
    ])
    expect(
      await engine.db.query('SELECT * FROM activity_power_bests WHERE activity_id = ?', ['a']),
    ).toContainEqual({ activity_id: 'a', duration_seconds: 1, watts: 300 })
    expect(
      await engine.db.query('SELECT * FROM activity_power_bests WHERE activity_id = ?', ['b']),
    ).toEqual([{ activity_id: 'b', duration_seconds: 60, watts: 355 }])
  })

  it('keeps the device timezone when the server profile has no timezone set', async () => {
    const engine = await createEngine()
    const before = await engine.db.queryOne('SELECT timezone FROM user_profile')
    const bytes = serverArchive({ user: [{ name: 'Restored', timezone: null }] })
    expect(await importArchive(engine, bytes)).toEqual({ activities: 0, gears: 0 })
    expect(await engine.db.queryOne('SELECT name, timezone FROM user_profile')).toEqual({
      name: 'Restored',
      timezone: before!.timezone,
    })
  })

  it('keeps the break when the first GPS point of a segment has no fix', async () => {
    const target = await createEngine()
    await importArchive(
      target,
      serverArchive({
        activities: [activity],
        activity_streams: [
          {
            activity_id: 'a',
            stream_type: 7,
            stream_waypoints: [
              { time: 0, lat: 31, lon: 120 },
              { time: 1, lat: 0, lon: 0, segment_start: true },
              { time: 2, lat: 32, lon: 121 },
            ],
          },
        ],
      }),
    )
    expect((await target.db.readActivityStreams('a'))?.lat_lon?.at(-1)?.segment_start).toBe(true)
  })

  it('skips null and omitted readings and treats server timestamps without offsets as UTC', async () => {
    const engine = await createEngine()
    const bytes = serverArchive({
      activities: [{ ...activity, start_time: start.slice(0, -1) }],
      activity_streams: [
        {
          activity_id: 'a',
          stream_type: 1,
          stream_waypoints: [
            { time: 0, hr: 128 },
            { time: 1, hr: null },
            { time: 2 },
            { time: 2, hr: 130 },
          ],
        },
        {
          activity_id: 'a',
          stream_type: 'lat_lon',
          stream_waypoints: [
            { time: 0, lat: 31 },
            { time: 1, lon: 121 },
            { time: 2, lat: 31, lon: null },
          ],
        },
      ],
    })
    await importArchive(engine, bytes)
    expect(await engine.db.readActivityStreams('a')).toEqual({
      heart_rate: [
        { time: start, hr: 128 },
        { time: '2026-03-08T09:00:02Z', hr: 130, segment_start: true },
      ],
    })
  })

  it.each([
    ['heart_rate', 'null'],
    ['heart_rate', '{"time":0,"hr":"128"}'],
    ['heart_rate', '{"time":0,"hr":1e400}'],
    ['heart_rate', '{"time":"invalid","hr":null}'],
    ['heart_rate', '{"time":"invalid"}'],
    ['lat_lon', '{"time":0,"lat":31,"lon":"121"}'],
    ['lat_lon', '{"time":0,"lat":31,"lon":1e400}'],
  ])('reports an incomplete import for an invalid %s waypoint %s', async (stream, point) => {
    const engine = await createEngine()
    // Encode directly because JSON.stringify turns non-finite numbers into null.
    const bytes = serverArchive(
      { activities: [activity] },
      {
        'data/activity_streams.json': encoder.encode(
          `[{"activity_id":"a","stream_type":"${stream}","stream_waypoints":[${point}]}]`,
        ),
      },
    )
    expect(await (await upload(engine, bytes)).json()).toMatchObject({
      status: 'failed',
      error_code: 'files_incomplete',
      imported: { activities: 1, gears: 0 },
    })
  })

  it.each([
    'activity_files',
    'user_images',
    'media',
    'footprint_photo_files',
    'activity_streams_001',
    'activity_sets_001',
    'activity_workout_steps',
    'activity_exercise_titles_000',
  ])(
    'reports missing %s entries declared by server counts while preserving readable data',
    async (key) => {
      const engine = await createEngine()
      const bytes = serverArchive(
        { activities: [activity] },
        {
          'counts.json': encoder.encode(JSON.stringify([{ activities: 1, [key]: 1 }])),
        },
      )
      expect(await (await upload(engine, bytes)).json()).toMatchObject({
        status: 'failed',
        error_code: 'files_incomplete',
        imported: { activities: 1, gears: 0 },
      })
      expect(await engine.db.query('SELECT name FROM activities')).toEqual([
        { name: activity.name },
      ])
    },
  )

  it.each(['user', 'users', 'user_profile'])(
    'restores %s, settings, gear components and all health types without activities',
    async (name) => {
      const engine = await createEngine()
      const date = '2026-03-08'
      const stages = [{ stage_type: 'deep', duration_seconds: 100 }]
      const bytes = serverArchive(
        {
          [name]: [
            {
              id: 'remote',
              name: 'Rider 2',
              city: 'York',
              timezone: 'Europe/London',
              max_heart_rate: 198,
              ftp: 250,
              version: 7,
              photo_path: 'remote.jpg',
              access_type: 'admin',
            },
          ],
          user_privacy_settings: [
            {
              id: 'remote',
              version: 5,
              hide_activity_hr: true,
              default_activity_visibility: 'followers',
            },
          ],
          user_default_gear: [{ user_id: 'remote', version: 4, ride_gear_id: 'g' }],
          gears: [{ id: 'g', gear_type: 'bike', nickname: 'A' }],
          gear_components: [
            { id: 'c', gear_id: 'g', type: 'chain', brand: 'K', model: '9', active: false },
          ],
          user_goals: [
            {
              id: 'goal',
              interval: 'weekly',
              activity_type: 'bike',
              goal_type: 'distance',
              goal_distance: 332,
            },
          ],
          health_targets: [{ id: 'remote', version: 15, steps: 9375, fasting_seconds: 3600 }],
          health_weight_001: [{ id: 'weight', date, weight_kg: 74.1 }],
          health_sleep_000: [
            {
              id: 'sleep',
              date,
              total_sleep_seconds: 12345,
              awake_sleep_seconds: 120,
              avg_spo2_percent: 97,
              sleep_score_overall: 88,
              sleep_stages: stages,
            },
          ],
          health_steps_001: [{ id: 'steps', date, steps: 6500 }],
          health_water: [{ id: 'water', date, amount_ml: 1500 }],
          health_fasting: [
            {
              id: 'fast',
              fast_start_time: start,
              fast_end_time: '2026-03-08T10:00:00Z',
              status: 'completed',
              actual_duration_seconds: 3600,
            },
          ],
          health_poop_001: [
            { id: 'poop', date_time: start, bristol_type: 'type_4', color: 'brown' },
          ],
        },
        { 'user_images/remote.jpg': jpg },
      )
      expect(await importArchive(engine, bytes)).toEqual({ activities: 0, gears: 1 })
      const profile = await engine.db.queryOne('SELECT * FROM user_profile')
      expect(profile).toMatchObject({
        id: LOCAL_USER_ID,
        name: 'Rider 2',
        city: 'York',
        timezone: 'Europe/London',
        max_hr: 198,
        ftp: 250,
        version: 8,
      })
      expect(JSON.parse(String(profile?.privacy_json))).toMatchObject({
        hide_activity_hr: true,
        default_activity_visibility: 'followers',
        version: 6,
      })
      expect(JSON.parse(String(profile?.default_gear_json))).toMatchObject({
        ride_gear_id: 'g',
        user_id: LOCAL_USER_ID,
        version: 5,
      })
      expect(await engine.db.readMediaFile(String(profile?.photo_path))).toEqual(jpg)
      expect(await engine.db.queryOne('SELECT * FROM gear_components')).toMatchObject({
        gear_id: 'g',
        active: 0,
        user_id: LOCAL_USER_ID,
      })
      expect(await engine.db.queryOne('SELECT * FROM goals')).toMatchObject({ goal_distance: 332 })
      expect(await engine.db.queryOne('SELECT * FROM health_targets')).toMatchObject({
        version: 2,
        steps: 9375,
        fasting_seconds: 3600,
      })
      expect(await engine.db.queryOne('SELECT * FROM health_weight')).toMatchObject({
        weight_kg: 74.1,
        date,
      })
      expect(await engine.db.queryOne('SELECT * FROM health_sleep')).toMatchObject({
        total_sleep_seconds: 12345,
        awake_seconds: 120,
        avg_spo2: 97,
        sleep_score: 88,
        sleep_stages_json: JSON.stringify(stages),
      })
      expect(await engine.db.queryOne('SELECT * FROM health_steps')).toMatchObject({ steps: 6500 })
      expect(await engine.db.queryOne('SELECT * FROM health_water')).toMatchObject({
        amount_ml: 1500,
      })
      expect(await engine.db.queryOne('SELECT * FROM health_poop')).toMatchObject({
        bristol_type: 4,
        color: 'brown',
      })
      expect(await engine.db.queryOne('SELECT * FROM health_fasting')).toMatchObject({
        status: 'completed',
        actual_duration_seconds: 3600,
      })
      for (const path of [
        '/profile',
        '/profile/privacy',
        '/profile/default-gear',
        '/health/targets',
      ]) {
        expect((await request(engine, path, 'PATCH', '{}')).status).toBe(412)
      }
      expect(await importArchive(engine, bytes)).toEqual({ activities: 0, gears: 0 })
      expect(await engine.db.queryOne('SELECT version FROM user_profile')).toEqual({ version: 8 })
    },
  )

  it.each(['server', 'local'])(
    'repairs a lost photo from a %s backup without a second row',
    async (format) => {
      const target = await createEngine()
      const zip = serverArchive(
        { footprint_photos: [{ id: 'p', source_hash: 'original', latitude: 40, longitude: 10 }] },
        { 'footprint_photos/p.jpg': jpg },
      )
      await importArchive(target, zip)
      const complete = format === 'local' ? await exportArchive(target) : zip
      const file = String(
        (await target.db.queryOne('SELECT file_path FROM footprint_photos'))!.file_path,
      )
      await target.db.driver.deleteFile(file)
      await importArchive(target, complete)
      expect(await target.db.query('SELECT id FROM footprint_photos')).toEqual([{ id: 'p' }])
      expect(await target.db.readMediaFile(file)).toEqual(jpg)
    },
  )

  it('restores server media keys and footprint photos, preserving links and deduplicating content', async () => {
    const engine = await createEngine()
    const bytes = serverArchive(
      {
        activities: [activity],
        activity_media: [
          { id: 'm', activity_id: 'a', media_path: 'a_123.jpg', media_type: 'photo' },
        ],
        footprint_photos_001: [
          {
            id: 'p',
            activity_id: 'a',
            latitude: 30,
            longitude: 40,
            photo_path: 'owner/photo.jpg',
            source_hash: 'abc',
            width: 100,
          },
        ],
      },
      { 'activity_media/a_123.jpg': jpg, 'footprint_photos/p.jpg': jpg },
    )
    await importArchive(engine, bytes)
    await importArchive(engine, bytes)
    for (const table of ['activity_media', 'footprint_photos']) {
      const rows = await engine.db.query('SELECT * FROM ' + table)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ activity_id: 'a', mime_type: 'image/jpeg' })
      expect(await engine.db.readMediaFile(String(rows[0]?.file_path))).toEqual(jpg)
    }
    expect(await engine.db.queryOne('SELECT * FROM footprint_photos')).toMatchObject({
      latitude: 30,
      longitude: 40,
      source_hash: 'abc',
      width: 100,
    })
  })

  it.each(['server', 'local'])(
    'skips duplicate photo sources across encodings without conflating legacy photos (%s)',
    async (format) => {
      const target = await createEngine()
      const photo = { latitude: 40, longitude: 10 }
      const photos = [
        { ...photo, id: 'a', source_hash: 'present' },
        { ...photo, id: 'b', source_hash: 'new' },
        { ...photo, id: 'c', source_hash: 'new' },
        { ...photo, id: 'd', source_hash: null },
        { ...photo, id: 'e' },
        { ...photo, id: 'f', source_hash: '' },
        { ...photo, id: 'g', source_hash: '' },
      ]
      const files = Object.fromEntries(
        photos.map(({ id }, i) => ['footprint_photos/' + id + '.jpg', new Uint8Array([...jpg, i])]),
      )
      const existing = serverArchive(
        {
          footprint_photos: [{ ...photo, id: 'local', source_hash: 'present' }],
        },
        { 'footprint_photos/local.jpg': jpg },
      )
      await importArchive(target, existing)
      await importArchive(target, existing)
      let zip = serverArchive(
        {
          footprint_photos_000: photos.slice(0, 2),
          footprint_photos_001: photos.slice(2),
        },
        files,
      )
      if (format === 'local') {
        const source = await createEngine()
        await importArchive(
          source,
          serverArchive(
            {
              footprint_photos: photos.map((row) =>
                row.id === 'c' ? { ...row, source_hash: 'other' } : row,
              ),
            },
            files,
          ),
        )
        await source.db.execute("UPDATE footprint_photos SET source_hash = 'new' WHERE id = 'c'")
        zip = await exportArchive(source)
      }
      await importArchive(target, zip)
      await importArchive(target, zip)
      expect(
        (await target.db.query('SELECT id FROM footprint_photos ORDER BY id')).map((row) => row.id),
      ).toEqual(['b', 'd', 'e', 'f', 'g', 'local'])
      for (const id of ['a', 'c']) {
        const hash = await sha256Hex(files['footprint_photos/' + id + '.jpg']!)
        expect(await target.db.driver.existsFile('media/' + hash + '.jpg')).toBe(false)
      }
    },
  )

  it.each(['missing image', 'corrupt image', 'unreadable section', 'invalid row', 'corrupt track'])(
    'reports a partial restore with %s while retaining other valid sections',
    async (failure) => {
      const engine = await createEngine()
      const files: Record<string, Uint8Array> = {}
      const data: Record<string, unknown> = {
        activities: [activity],
        health_steps: [{ id: 's', date: '2026-03-08', steps: 55 }],
      }
      if (failure.endsWith('image'))
        data.activity_media = [{ id: 'm', activity_id: 'a', media_path: 'a_1.jpg' }]
      if (failure === 'corrupt image')
        files['activity_media/a_1.jpg'] = encoder.encode('not an image')
      if (failure === 'corrupt track') files['activity_files/a.gpx'] = encoder.encode('<gpx/>')
      if (failure === 'unreadable section') files['data/health_sleep.json'] = encoder.encode('[')
      if (failure === 'invalid row') data.health_weight = [{ id: 'w', weight_kg: 55 }]
      const result = await upload(engine, serverArchive(data, files))
      expect(await result.json()).toMatchObject({
        status: 'failed',
        error_code: 'files_incomplete',
        imported: { activities: 1, gears: 0 },
      })
      expect(await engine.db.query('SELECT steps FROM health_steps')).toEqual([{ steps: 55 }])
      expect(await engine.db.query('SELECT * FROM activity_media')).toEqual([])
    },
  )
})

describe('cross-device profile merge', () => {
  it('keeps the default gear and each unique match when a look-alike gains an exact ID', async () => {
    const target = await createEngine()
    const bike = { gear_type: 'bike', nickname: 'Road' }
    const component = { type: 'chain', brand: 'K', model: '9' }
    const goal = {
      interval: 'weekly',
      activity_type: 'bike',
      goal_type: 'distance',
      goal_distance: 100,
    }
    await importArchive(
      target,
      serverArchive({
        gears: [{ id: 'L', ...bike }],
        gear_components: [{ id: 'local-part', gear_id: 'L', ...component }],
        user_goals: [{ id: 'local-goal', ...goal }],
      }),
    )
    const archive = serverArchive({
      gears: ['A', 'B'].map((id) => ({ id, ...bike })),
      gear_components: ['one', 'two'].map((id) => ({ id, gear_id: 'A', ...component })),
      user_goals: ['first', 'second'].map((id) => ({ id, ...goal })),
      user_default_gear: [{ ride_gear_id: 'A' }],
    })
    expect(await importArchive(target, archive)).toEqual({ activities: 0, gears: 1 })
    const read = () =>
      Promise.all(
        ['gears', 'gear_components', 'goals', 'user_profile', 'sync_meta'].map((table) =>
          target.db.query('SELECT * FROM ' + table),
        ),
      )
    const before = await read()
    expect(await importArchive(target, archive)).toEqual({ activities: 0, gears: 0 })
    expect(await read()).toEqual(before)
    expect(await target.db.query('SELECT id FROM gears ORDER BY id')).toEqual([
      { id: 'B' },
      { id: 'L' },
    ])
    expect(await target.db.query('SELECT id, gear_id FROM gear_components ORDER BY id')).toEqual([
      { id: 'local-part', gear_id: 'L' },
      { id: 'two', gear_id: 'L' },
    ])
    expect(await target.db.query('SELECT id FROM goals ORDER BY id')).toEqual([
      { id: 'local-goal' },
      { id: 'second' },
    ])
    expect(await (await request(target, '/profile/default-gear')).json()).toMatchObject({
      ride_gear_id: 'L',
    })
  })

  it('keeps identical gear siblings separate and reserves exact IDs before unique matches', async () => {
    const source = await createEngine()
    const bike = { gear_type: 'bike', nickname: 'Road', brand: 'A', model: 'One' }
    const first = await post(source, '/gears', bike)
    const second = await post(source, '/gears', bike)
    const retired = await post(source, '/gears', { ...bike, active: false })
    const other = await post(source, '/gears', { ...bike, brand: 'B' })
    const bytes = await exportArchive(source)
    const target = await createEngine()
    expect(await importArchive(target, bytes)).toEqual({ activities: 0, gears: 4 })
    expect(await target.db.query('SELECT id FROM gears ORDER BY created_at')).toEqual(
      [first, second, retired, other].map(({ id }) => ({ id })),
    )
    expect(await importArchive(target, bytes)).toEqual({ activities: 0, gears: 0 })
    const different = await createEngine()
    const local = await post(different, '/gears', bike)
    const incoming = serverArchive({
      gears: [
        { ...bike, id: 'incoming' },
        { ...bike, id: local.id },
      ],
    })
    expect(await importArchive(different, incoming)).toEqual({ activities: 0, gears: 1 })
    expect(
      await importArchive(different, serverArchive({ gears: [{ ...bike, id: 'ambiguous' }] })),
    ).toEqual({ activities: 0, gears: 1 })
    const claimed = await createEngine()
    await post(claimed, '/gears', bike)
    expect(await importArchive(claimed, bytes)).toEqual({ activities: 0, gears: 3 })
  })

  it('deduplicates lap indices and media hashes after mapping a duplicate activity to a different ID', async () => {
    const source = await createEngine()
    const target = await createEngine()
    for (const engine of [source, target]) {
      const id = (await engine.ingestFile(gpx, 'route.gpx')).activityIds[0]!
      await attachLocalActivityMediaBytes(engine.context, id, 'photo.jpg', jpg)
      await engine.db.execute(
        'INSERT INTO activity_laps (id,activity_id,lap_index,updated_at,sync_seq) VALUES (?,?,?,?,?)',
        [engine.db.newId(), id, 100, start, 1],
      )
    }
    const before = await target.db.query('SELECT id, lap_index FROM activity_laps')
    expect(await importArchive(target, await exportArchive(source))).toEqual({
      activities: 0,
      gears: 0,
    })
    expect(await target.db.query('SELECT id, lap_index FROM activity_laps')).toEqual(before)
    expect(await target.db.query('SELECT id FROM activity_media')).toHaveLength(1)
  })

  it.each(['sqlite', 'memory'])(
    'updates all same-day values and version clocks, skipping equivalent or overlapping events (%s)',
    async (driver) => {
      const source = await createEngine()
      const target = await createEngine(
        driver === 'memory' ? new MemoryLocalSqlDriver() : new NodeSqliteDriver(),
      )
      const day = '2026-03-08'
      const daily = {
        weight: 'weight_kg',
        steps: 'steps',
        water: 'amount_ml',
        sleep: 'total_sleep_seconds',
      }
      for (const [table, key] of Object.entries(daily)) {
        await post(source, '/health/' + table, { date: day, [key]: 70 })
        await post(target, '/health/' + table, { date: day, [key]: 75 })
        await target.db.execute('UPDATE health_' + table + ' SET updated_at = ?', [start])
      }
      for (const engine of [source, target]) {
        const same = engine === source
        await post(engine, '/health/poop', {
          date_time: same ? '2026-03-08T10:00:00+01:00' : start,
          bristol_type: 'type_4',
          notes: 'same',
        })
        await post(engine, '/health/fasting', {
          fast_start_time: same ? '2026-03-08T08:00:00Z' : start,
        })
      }
      const old = await target.db.queryOne('SELECT * FROM health_steps')
      const bytes = await exportArchive(source)
      await importArchive(target, bytes)
      for (const [table, key] of Object.entries(daily)) {
        expect(await target.db.query('SELECT * FROM health_' + table)).toMatchObject([
          { date: day, [key]: 70, version: 2 },
        ])
      }
      const current = await target.db.queryOne('SELECT * FROM health_steps')
      expect(current?.id).toBe(old?.id)
      expect(current?.sync_seq).toBeGreaterThan(Number(old?.sync_seq))
      expect(current?.updated_at).not.toBe(old?.updated_at)
      expect(JSON.parse(String(current?.field_clocks_json)).steps).not.toEqual(
        JSON.parse(String(old?.field_clocks_json)).steps,
      )
      await importArchive(target, bytes)
      expect(await target.db.query('SELECT id FROM health_poop')).toHaveLength(1)
      expect(await target.db.query('SELECT id FROM health_fasting')).toHaveLength(1)
    },
  )

  it('invalidates stale local profile sub-resource editors even when versions would collide', async () => {
    const source = await createEngine()
    const target = await createEngine()
    const gear = await post(source, '/gears', { gear_type: 'bike', nickname: 'Old' })
    for (const engine of [source, target]) {
      const from = engine === source
      await request(
        engine,
        '/profile/privacy',
        'PATCH',
        JSON.stringify({ hide_activity_map: from }),
      )
      await request(
        engine,
        '/profile/default-gear',
        'PATCH',
        JSON.stringify({ ride_gear_id: from ? gear.id : null }),
      )
      await request(
        engine,
        '/health/targets',
        'PATCH',
        JSON.stringify({ steps: from ? 9000 : 5000 }),
      )
    }
    const bytes = await exportArchive(source)
    await importArchive(target, bytes)
    await importArchive(target, bytes)
    for (const path of ['/profile/privacy', '/profile/default-gear', '/health/targets']) {
      const result = await target.handleRequest(
        buildLocalRequest('http://local.velotrace/api/v1' + path, {
          method: 'PATCH',
          headers: { 'If-Match': '"2"' },
          body: '{}',
        }),
      )
      expect(result.status).toBe(412)
    }
    expect(await (await request(target, '/profile')).json()).toMatchObject({
      privacy_settings_version: 3,
      hide_activity_map: true,
    })
    expect(await (await request(target, '/profile/default-gear')).json()).toMatchObject({
      version: 3,
      ride_gear_id: gear.id,
    })
    expect(await (await request(target, '/health/targets')).json()).toMatchObject({
      version: 3,
      steps: 9000,
    })
  })
})

describe('profile restore boundaries', () => {
  it('appends out-of-order stream shards by part number and preserves other channels', async () => {
    const target = await createEngine()
    const row = (second: number) => ({
      activity_id: 'a',
      stream_type: 'heart_rate',
      stream_waypoints: [{ time: second, hr: 100 + second }],
    })
    await importArchive(
      target,
      serverArchive({
        activities: [activity],
        activity_streams_010: [row(10)],
        activity_streams_002: [row(2)],
        activity_streams_000: [
          row(0),
          {
            activity_id: 'a',
            stream_type: 'temperature',
            stream_waypoints: [{ time: 0, temp: 12 }],
          },
        ],
      }),
    )
    const streams = await target.db.readActivityStreams('a')
    expect(streams?.heart_rate?.map((point) => point.hr)).toEqual([100, 102, 110])
    expect(streams?.temperature).toEqual([{ time: start, temp: 12 }])
  })

  it('retains the main photo and reports a corrupted referenced thumbnail', async () => {
    const target = await createEngine()
    const file = 'footprint_photos/p_thumb.jpg'
    const zip = serverArchive(
      {
        footprint_photos: [
          {
            id: 'p',
            latitude: 40,
            longitude: 10,
            photo_path: 'u/im.jpg',
            thumb_path: 'u/im_thumb.jpg',
          },
        ],
      },
      { 'footprint_photos/p.jpg': jpg, [file]: jpg },
    )
    const thumb = openZipArchive(zip).getEntry(file)!
    zip[thumb.localHeaderOffset + 30 + file.length] = 0
    const response = await upload(target, zip)
    expect(await response.json()).toMatchObject({
      status: 'failed',
      error_code: 'files_incomplete',
    })
    expect(await target.db.query('SELECT id FROM footprint_photos')).toEqual([{ id: 'p' }])
  })

  it('rolls back server tracks, streams and new images while retaining pre-existing media', async () => {
    const target = await createEngine()
    const saved = await target.db.writeMediaFile(jpg, 'jpg')
    const write = vi.spyOn(target.db.driver, 'writeFile')
    vi.spyOn(target.db, 'executeBatch').mockRejectedValueOnce(new Error('write failed'))
    const response = await upload(
      target,
      serverArchive(
        {
          user: [{ name: 'Restored' }],
          activities: [activity],
          activity_media: [{ id: 'm', activity_id: 'a', media_path: 'a_abc.jpg' }],
        },
        {
          'activity_media/a_abc.jpg': new Uint8Array([...jpg, 7]),
          'activity_files/a.gpx': gpx,
          'user_images/u.jpg': jpg,
        },
      ),
    )
    expect(await response.json()).toMatchObject({
      status: 'failed',
      error_code: 'processing_failed',
    })
    expect(await target.db.query('SELECT id FROM activities')).toHaveLength(0)
    expect(await target.db.query('SELECT name FROM user_profile')).toEqual([{ name: 'Rider' }])
    expect(write).toHaveBeenCalledTimes(4)
    for (const [path] of write.mock.calls)
      expect(await target.db.driver.existsFile(path)).toBe(false)
    expect(await target.db.readMediaFile(saved.path)).toEqual(jpg)
  })

  it('skips overlapping ended fasts across devices, including overlaps within a single shard', async () => {
    const target = await createEngine()
    const interval = (id: string, from: number, to: number) => ({
      id,
      fast_start_time: new Date(Date.parse(start) + from * 3600000).toISOString(),
      fast_end_time: new Date(Date.parse(start) + to * 3600000).toISOString(),
      status: 'completed',
    })
    await importArchive(target, serverArchive({ health_fasting: [interval('existing', -1, 1)] }))
    const zip = serverArchive({
      health_fasting_001: [
        interval('overlap', 0, 2),
        interval('touch', 1, 3),
        interval('nested', 1.5, 2),
      ],
    })
    await importArchive(target, zip)
    await importArchive(target, zip)
    expect(await target.db.query('SELECT id FROM health_fasting ORDER BY fast_start_time')).toEqual(
      [{ id: 'existing' }, { id: 'touch' }],
    )
  })
})

describe('restoring health history', () => {
  it('preserves body composition in server and v4-v5 backups and accepts v2 and v3 weight rows', async () => {
    const source = await createEngine()
    const weight = { id: 'weight', date: '2026-03-08', weight_kg: 68 }
    const composition = { physique_rating: 0, visceral_fat: 10.5, metabolic_age: 120 }
    await importArchive(source, serverArchive({ health_weight: [{ ...weight, ...composition }] }))
    const bytes = await exportArchive(source)
    const snapshot = JSON.parse(
      new TextDecoder().decode((await openZipArchive(bytes).readEntry(manifest))!),
    )
    expect(snapshot.schemaVersion).toBe(5)
    expect(snapshot.tables.health_weight[0]).toMatchObject({ ...weight, ...composition })
    const target = await createEngine()
    await importArchive(target, bytes)
    expect(await target.db.queryOne('SELECT * FROM health_weight')).toMatchObject({
      ...weight,
      ...composition,
    })
    delete snapshot.tables.activity_exercise_titles
    delete snapshot.tables.activity_sets
    delete snapshot.tables.activity_workout_steps
    const v4 = await createEngine()
    const dataV4 = encoder.encode(JSON.stringify({ ...snapshot, schemaVersion: 4 }))
    await importArchive(v4, createStoredZip(new Map([[manifest, dataV4]])))
    expect(await v4.db.queryOne('SELECT * FROM health_weight')).toMatchObject(composition)
    for (const key of Object.keys(composition)) delete snapshot.tables.health_weight[0][key]
    for (const schemaVersion of [2, 3]) {
      const legacy = await createEngine()
      const data = encoder.encode(JSON.stringify({ ...snapshot, schemaVersion }))
      await importArchive(legacy, createStoredZip(new Map([[manifest, data]])))
      expect(await legacy.db.queryOne('SELECT * FROM health_weight')).toMatchObject({
        ...weight,
        physique_rating: null,
        visceral_fat: null,
        metabolic_age: null,
      })
      await importArchive(target, createStoredZip(new Map([[manifest, data]])))
      expect(await target.db.queryOne('SELECT * FROM health_weight')).toMatchObject(composition)
    }
    await importArchive(
      target,
      serverArchive({ health_weight: [{ ...weight, metabolic_age: null }] }),
    )
    expect(await target.db.queryOne('SELECT * FROM health_weight')).toMatchObject({
      ...composition,
      metabolic_age: null,
    })
  })

  it('rejects invalid body composition in both archive formats', async () => {
    const target = await createEngine()
    const source = await createEngine()
    await post(source, '/health/weight', { date: '2026-03-08', weight_kg: 68 })
    const zip = openZipArchive(await exportArchive(source))
    const text = new TextDecoder().decode((await zip.readEntry(manifest))!)
    for (const invalid of [
      { physique_rating: 1.1 },
      { metabolic_age: 121 },
      { visceral_fat: -1 },
      { visceral_fat: true },
    ]) {
      const data = JSON.parse(text)
      const weight = Object.assign(data.tables.health_weight[0], invalid)
      const local = createStoredZip(new Map([[manifest, encoder.encode(JSON.stringify(data))]]))
      expect((await upload(target, serverArchive({ health_weight: [weight] }))).status).toBe(400)
      expect((await upload(target, local)).status).toBe(400)
    }
    expect(await target.db.query('SELECT * FROM health_weight')).toEqual([])
  })

  it.each(['server', 'local'])(
    'reserves all daily IDs before reusing dates or swapping days (%s)',
    async (format) => {
      const target = await createEngine()
      const tables = {
        health_steps: 'steps',
        health_water: 'amount_ml',
        health_sleep: 'total_sleep_seconds',
        health_weight: 'weight_kg',
      }
      const build = (...ids: string[]) =>
        serverArchive(
          Object.fromEntries(
            Object.entries(tables).map(([table, field]) => [
              table,
              ids.map((id, index) => ({
                id,
                date: '2026-02-0' + (index + 1),
                [field]: id === 'A' ? 70 : 80,
              })),
            ]),
          ),
        )
      await importArchive(target, build('A'))
      const read = () =>
        Promise.all(
          [...Object.keys(tables), 'sync_meta'].map((table) =>
            target.db.query('SELECT * FROM ' + table),
          ),
        )
      for (const [index, ids] of [
        ['C', 'A'],
        ['A', 'C'],
      ].entries()) {
        let bytes = build(...ids)
        if (format === 'local') {
          const source = await createEngine()
          await importArchive(source, bytes)
          bytes = await exportArchive(source)
        }
        await importArchive(target, bytes)
        for (const [table, field] of Object.entries(tables)) {
          expect(await target.db.query('SELECT * FROM ' + table + ' ORDER BY date')).toMatchObject(
            ids.map((id, i) => ({
              id,
              date: '2026-02-0' + (i + 1),
              [field]: id === 'A' ? 70 : 80,
              version: (id === 'A' ? 2 : 1) + index,
            })),
          )
        }
        const before = await read()
        await importArchive(target, bytes)
        expect(await read()).toEqual(before)
      }
    },
  )

  it.each(['local', 'server'])(
    'closes the existing fast before matching earlier rows in the %s archive',
    async (format) => {
      const target = await createEngine()
      const current = { id: 'A', fast_start_time: start, status: 'in_progress' }
      await importArchive(target, serverArchive({ health_fasting: [current] }))
      const completed = {
        ...current,
        fast_end_time: '2026-03-08T10:00:00Z',
        status: 'completed',
        notes: 'Done',
      }
      const next = { ...current, id: 'B', fast_start_time: '2026-03-09T09:00:00Z' }
      let bytes = serverArchive({ health_fasting: [next, completed] })
      if (format === 'local') {
        const source = await createEngine()
        await importArchive(source, bytes)
        bytes = await exportArchive(source)
      }
      await importArchive(target, bytes)
      const read = () => target.db.query('SELECT * FROM health_fasting ORDER BY id')
      const restored = await read()
      expect(restored).toMatchObject([
        { id: 'A', status: 'completed', notes: 'Done', actual_duration_seconds: 3600, version: 2 },
        { id: 'B', status: 'in_progress', version: 1 },
      ])
      await importArchive(target, bytes)
      expect(await read()).toEqual(restored)
      await importArchive(
        target,
        serverArchive({ health_fasting: [{ ...next, fast_start_time: start }] }),
      )
      expect(await read()).toEqual(restored)
    },
  )

  it('matches pre-existing events once, reserving IDs before comparing full event values', async () => {
    const target = await createEngine()
    const movement = { date_time: start, bristol_type: 'type_4', color: 'brown', notes: 'first' }
    const cancelled = { fast_start_time: start, fast_end_time: null, status: 'cancelled' }
    await importArchive(
      target,
      serverArchive({
        health_poop: [
          { ...movement, id: 'exact' },
          { ...movement, id: 'local' },
        ],
        health_fasting: [{ ...cancelled, id: 'previous' }],
      }),
    )
    const archive = serverArchive({
      health_poop: [
        { ...movement, id: 'equivalent' },
        { ...movement, id: 'additional' },
        { ...movement, id: 'exact' },
        { ...movement, id: 'different', notes: 'second' },
        { ...movement, id: 'different', notes: 'third' },
      ],
      health_fasting: [
        { ...cancelled, id: 'equivalent' },
        { ...cancelled, id: 'additional' },
        { ...cancelled, id: 'instant', fast_end_time: start },
        { id: 'restart', fast_start_time: start, status: 'in_progress' },
      ],
    })
    for (const engine of [target, await createEngine()]) {
      await importArchive(engine, archive)
      await importArchive(engine, archive)
      expect(await engine.db.query('SELECT id, notes FROM health_poop ORDER BY id')).toEqual([
        { id: 'additional', notes: 'first' },
        { id: 'different', notes: 'second' },
        ...(engine === target ? [] : [{ id: 'equivalent', notes: 'first' }]),
        { id: 'exact', notes: 'first' },
        ...(engine === target ? [{ id: 'local', notes: 'first' }] : []),
      ])
      expect(await engine.db.query('SELECT id FROM health_fasting ORDER BY id')).toEqual([
        { id: 'additional' },
        ...(engine === target ? [] : [{ id: 'equivalent' }]),
        { id: 'instant' },
        ...(engine === target ? [{ id: 'previous' }] : []),
        { id: 'restart' },
      ])
    }
  })

  it.each(['sqlite', 'memory'])(
    'moves daily records by ID and resolves occupied days (%s)',
    async (driver) => {
      const target = await createEngine(
        driver === 'sqlite' ? new NodeSqliteDriver() : new MemoryLocalSqlDriver(),
      )
      const tables = {
        health_steps: 'steps',
        health_water: 'amount_ml',
        health_sleep: 'total_sleep_seconds',
        health_weight: 'weight_kg',
      }
      const build = (date: string, occupied = false) =>
        serverArchive(
          Object.fromEntries(
            Object.entries(tables).map(([table, field]) => [
              table,
              [
                { id: 'record', date, [field]: 70 },
                ...(occupied ? [{ id: 'other', date: '2026-12-03', [field]: 65 }] : []),
              ],
            ]),
          ),
        )
      await importArchive(target, build('2026-12-01', true))
      const original = await target.db.queryOne('SELECT * FROM health_steps WHERE id = ?', [
        'record',
      ])
      await importArchive(target, build('2026-12-02'))
      const moved = await target.db.queryOne('SELECT * FROM health_steps WHERE id = ?', ['record'])
      expect(moved).toMatchObject({ version: 2, date: '2026-12-02' })
      const before = JSON.parse(String(original?.field_clocks_json))
      const after = JSON.parse(String(moved?.field_clocks_json))
      expect(after.date).not.toEqual(before.date)
      expect(after).toEqual({ ...before, date: after.date })
      await importArchive(target, build('2026-12-03'))
      for (const [table, field] of Object.entries(tables)) {
        expect(await target.db.query('SELECT * FROM ' + table)).toMatchObject([
          { id: 'record', date: '2026-12-03', version: 3, [field]: 70 },
        ])
      }
    },
  )

  it('preserves versions, sync metadata and clocks on an unchanged server or local restore', async () => {
    const target = await createEngine()
    const date = '2026-03-08'
    const archive = serverArchive({
      user: [{ name: 'Test rider', version: 5 }],
      user_privacy_settings: [{ hide_activity_hr: true }],
      user_default_gear: [{ ride_gear_id: 'g' }],
      gears: [{ id: 'g', nickname: 'Bike', gear_type: 'bike' }],
      health_targets: [{ steps: 13000 }],
      health_steps: [{ date, steps: 8000 }],
      health_water: [{ date, amount_ml: 2000 }],
      health_weight: [{ date, weight_kg: 70 }],
      health_sleep: [{ date, awake_sleep_seconds: 120, sleep_score_quality: 'GOOD' }],
    })
    await importArchive(target, archive)
    const readRows = () =>
      Promise.all(
        [
          'user_profile',
          'health_targets',
          'health_steps',
          'health_water',
          'health_weight',
          'health_sleep',
          'sync_meta',
        ].map((table) => target.db.query('SELECT * FROM ' + table)),
      )
    const before = await readRows()
    const snapshot = await exportArchive(target)
    await importArchive(target, archive)
    expect(await readRows()).toEqual(before)
    await importArchive(target, snapshot)
    expect(await readRows()).toEqual(before)
  })
})

describe('archive validation and stream recovery', () => {
  it('recovers missing stream metadata without rewriting healthy files and replaces a corrupt GPS cache', async () => {
    const target = await createEngine()
    const id = (await target.ingestFile(gpx, 'ride.gpx')).activityIds[0]!
    const original = await target.db.queryOne(
      'SELECT stream_hash, has_gps, route_preview_json FROM activities',
    )
    const bytes = await exportArchive(target)
    await target.db.execute(
      'UPDATE activities SET stream_hash = NULL, has_gps = 0, route_preview_json = NULL',
    )
    const write = vi.spyOn(target.db.driver, 'writeFile')
    await importArchive(target, bytes)
    expect(write).not.toHaveBeenCalled()
    expect(
      await target.db.queryOne('SELECT stream_hash, has_gps, route_preview_json FROM activities'),
    ).toEqual(original)
    const gps = `streams/${id}.gps.json.gz`
    await target.db.driver.writeFile(gps, new Uint8Array([0x1f, 0x8b, 8]))
    await importArchive(target, bytes)
    expect(await target.db.readActivityGpsCoordinates(id)).toEqual([
      [121.4, 31.3],
      [121.5, 31.4],
    ])
  })

  it('backfills a file key only for the original attached to the existing ride', async () => {
    const target = await createEngine()
    const id = (await target.ingestFile(gpx, 'local.gpx')).activityIds[0]!
    await target.db.execute('UPDATE activities SET dedup_key = NULL WHERE id = ?', [id])
    const original = await target.db.queryOne('SELECT * FROM activities')
    const restore = (track: Uint8Array) =>
      importArchive(
        target,
        serverArchive(
          { activities: [{ ...activity, id }] },
          { [`activity_files/${id}.gpx`]: track },
        ),
      )
    await restore(encoder.encode(new TextDecoder().decode(gpx).replace('31.4', '31.8')))
    expect(await target.db.queryOne('SELECT * FROM activities')).toEqual(original)
    await restore(gpx)
    expect(await target.ingestFile(gpx, 'again.gpx')).toEqual({
      activityIds: [],
      duplicateIds: [id],
    })
  })

  it.each(['local', 'backup'])(
    'merges local backups by channel and timestamp with GPS in the %s bundle',
    async (gpsOwner) => {
      const target = await createEngine()
      const source = await createEngine()
      const channel = (stream_type: string, stream_waypoints: object[]) => ({
        activity_id: 'a',
        stream_type,
        stream_waypoints,
      })
      const gps = channel('lat_lon', [
        { time: 0, lat: 31, lon: 121 },
        { time: 2, lat: 31.2, lon: 121.2 },
      ])
      const local = [
        channel('heart_rate', [
          { time: 0, hr: 160 },
          { time: 2, hr: 166 },
        ]),
        channel('power', [
          { time: 0, power: 200 },
          { time: 2, power: 300 },
        ]),
      ]
      const backup = [
        channel('cadence', [{ time: 2, cad: 82 }]),
        channel('heart_rate', [
          { time: '2026-03-08T10:00:00+01:00', hr: 50 },
          { time: 1, hr: 163 },
        ]),
        channel('power', [
          { time: 0, power: 990 },
          { time: 1, power: 390 },
        ]),
      ]
      if (gpsOwner === 'local') local.push(gps)
      else backup.push(gps)
      await importArchive(
        target,
        serverArchive({ activities: [activity], activity_streams: local }),
      )
      await importArchive(
        source,
        serverArchive({ activities: [activity], activity_streams: backup }),
      )
      const bytes = await exportArchive(source)
      const previous = await target.db.queryOne('SELECT * FROM activities')
      await importArchive(target, bytes)
      const merged = await target.db.readActivityStreams('a')
      expect(merged).toMatchObject({
        lat_lon: [
          { lat: 31, lon: 121 },
          { lat: 31.2, lon: 121.2 },
        ],
        heart_rate: [{ hr: 160 }, { hr: 163 }, { hr: 166 }],
        cadence: [{ cad: 82 }],
        power: [{ power: 200 }, { power: 390 }, { power: 300 }],
      })
      const row = await target.db.queryOne('SELECT * FROM activities')
      expect(row).toMatchObject({
        stream_hash: await sha256Hex(encoder.encode(JSON.stringify(merged))),
        has_gps: 1,
        route_preview_json: expect.any(String),
        version: previous!.version,
      })
      expect(
        await target.db.query('SELECT watts FROM activity_power_bests WHERE duration_seconds = 1'),
      ).toEqual([{ watts: 390 }])
      expect(await target.db.query('SELECT * FROM explorer_tiles')).not.toHaveLength(0)
      const seq = target.db.getCurrentSyncSeq()
      const write = vi.spyOn(target.db.driver, 'writeFile')
      await importArchive(target, bytes)
      expect(write).not.toHaveBeenCalled()
      expect(await target.db.queryOne('SELECT * FROM activities')).toEqual(row)
      expect(target.db.getCurrentSyncSeq()).toBe(seq)
      await target.db.driver.writeFile('streams/a.gps.json.gz', encoder.encode('[[1,2],[3,4]]'))
      await importArchive(target, bytes)
      expect(await target.db.readActivityGpsCoordinates('a')).toEqual([
        [121, 31],
        [121.2, 31.2],
      ])
      expect(await target.db.readActivityStreams('a')).toEqual(merged)
    },
  )

  it.each(['local', 'profile.json', 'server'])(
    'backfills raw files, missing samples and dedup keys on stream-only rides from a %s archive',
    async (format) => {
      const target = await createEngine()
      const source = await createEngine()
      const id = (await source.ingestFile(gpx, 'source.gpx')).activityIds[0]!
      const row = { ...activity, id }
      const archive =
        format === 'server'
          ? serverArchive({ activities: [row] }, { [`activity_files/${id}.gpx`]: gpx })
          : format === 'local'
            ? await exportArchive(source)
            : await profileJsonArchive(source)
      await importArchive(
        target,
        serverArchive({
          activities: [{ ...row, name: 'My local ride', private_notes: 'Edited' }],
          activity_streams: [
            {
              activity_id: id,
              stream_type: 'heart_rate',
              stream_waypoints: [{ time: 0, hr: 140 }],
            },
          ],
        }),
      )
      const hash = await sha256Hex(gpx)
      await importArchive(target, archive)
      const restored = await target.db.queryOne('SELECT * FROM activities')
      expect(restored).toMatchObject({
        name: 'My local ride',
        private_notes: 'Edited',
        raw_file_hash: hash,
        raw_file_ext: 'gpx',
        raw_file_name: format === 'server' ? id + '.gpx' : 'source.gpx',
        dedup_key: 'file:' + hash,
        has_gps: 1,
      })
      expect(await target.db.readActivityStreams(id)).toMatchObject({
        heart_rate: [{ time: start, hr: 140 }],
        lat_lon: [{ lat: 31.3 }, { lat: 31.4 }],
      })
      const download = () => request(target, '/activities/' + id + '/file')
      const file = await download()
      expect(file.status).toBe(200)
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(gpx))
      expect(await target.db.deleteRawFile(hash, 'gpx')).toBe(true)
      await importArchive(target, archive)
      expect((await download()).status).toBe(200)
      const write = vi.spyOn(target.db.driver, 'writeFile')
      const seq = target.db.getCurrentSyncSeq()
      await importArchive(target, archive)
      expect(write).not.toHaveBeenCalled()
      expect(await target.db.query('SELECT * FROM activities')).toEqual([restored])
      expect(target.db.getCurrentSyncSeq()).toBe(seq)
      expect(await target.ingestFile(gpx, 'again.gpx')).toEqual({
        activityIds: [],
        duplicateIds: [id],
      })
    },
  )

  it.each(['local', 'server'])(
    'preserves a shared raw file and its owner on %s archive rollback',
    async (format) => {
      const target = await createEngine()
      const source = await createEngine()
      const owner = (await target.ingestFile(gpx, 'owner.gpx')).activityIds[0]!
      const id = (await source.ingestFile(gpx, 'source.gpx')).activityIds[0]!
      const row = { ...activity, id }
      await importArchive(target, serverArchive({ activities: [row] }))
      const hash = await sha256Hex(gpx)
      await target.db.deleteRawFile(hash, 'gpx')
      const bytes =
        format === 'local'
          ? await exportArchive(source)
          : serverArchive({ activities: [row] }, { [`activity_files/${id}.gpx`]: gpx })
      vi.spyOn(target.db, 'executeBatch').mockRejectedValueOnce(new Error('SQL failure'))
      expect(await target.importProfileBackup(bytes, 'archive.zip')).toMatchObject({
        error_code: 'processing_failed',
      })
      expect(await target.db.readRawFile(hash, 'gpx')).toEqual(new Uint8Array(gpx))
      expect(await target.db.readActivityStreams(id)).toBeNull()
      expect(await target.db.driver.existsFile(`streams/${id}.gps.json.gz`)).toBe(false)
      await importArchive(target, bytes)
      expect(
        await target.db.queryOne('SELECT dedup_key FROM activities WHERE id = ?', [id]),
      ).toEqual({ dedup_key: null })
      expect(await target.ingestFile(gpx, 'again.gpx')).toEqual({
        activityIds: [],
        duplicateIds: [owner],
      })
    },
  )

  it.each(['id', 'dedup_key'])(
    'repairs local files, indexes and metadata by %s without changing edits',
    async (match) => {
      const source = await createEngine()
      const id = (await source.ingestFile(gpx, 'original.gpx')).activityIds[0]!
      const streams = {
        ...(await source.db.readActivityStreams(id)),
        power: [
          { time: start, power: 220 },
          { time: '2026-03-08T09:00:01Z', power: 370 },
        ],
      }
      const { hash } = await source.db.writeActivityStreams(id, streams)
      // The source itself lacks the cached preview and derived rows.
      await source.db.execute(
        'UPDATE activities SET stream_hash = ?, route_preview_json = ? WHERE id = ?',
        [hash, null, id],
      )
      await source.db.execute('DELETE FROM explorer_tiles WHERE activity_id = ?', [id])
      const original = await source.db.queryOne('SELECT * FROM activities')
      const bytes = await exportArchive(source)
      const target = await createEngine()
      const localId = match === 'id' ? id : 'other'
      const edits = {
        name: 'Local ride',
        description: 'Edited',
        private_notes: 'Private',
        activity_type: 'mtb_ride',
        gear_id: 'local-gear',
        visibility: 'followers',
        is_hidden: 1,
      }
      await importArchive(
        target,
        serverArchive({
          activities: [
            { ...activity, ...edits, id: localId, dedup_key: original?.dedup_key, hide_map: true },
          ],
        }),
      )
      const before = await target.db.queryOne('SELECT * FROM activities')
      expect(await importArchive(target, bytes)).toEqual({ activities: 0, gears: 0 })
      const restored = await target.db.queryOne('SELECT * FROM activities')
      expect(restored).toMatchObject({
        ...edits,
        id: localId,
        privacy_json: before?.privacy_json,
        version: before?.version,
        stream_hash: hash,
        has_gps: 1,
        route_preview_json: expect.any(String),
        raw_file_hash: original?.raw_file_hash,
        raw_file_ext: 'gpx',
        raw_file_name: 'original.gpx',
      })
      const raw = await target.db.readRawFile(String(restored?.raw_file_hash), 'gpx')
      expect(Buffer.compare(raw!, gpx)).toBe(0)
      expect(await target.db.readActivityStreams(localId)).toEqual(streams)
      expect(await target.db.driver.existsFile(`streams/${id}.json.gz`)).toBe(id === localId)
      expect(await target.db.driver.existsFile(`streams/${id}.gps.json.gz`)).toBe(id === localId)
      expect(await target.db.query('SELECT * FROM activity_power_bests')).toContainEqual({
        activity_id: localId,
        duration_seconds: 1,
        watts: 370,
      })
      expect(
        await target.db.query('SELECT * FROM explorer_tiles WHERE activity_id = ?', [localId]),
      ).not.toHaveLength(0)
      const gpsPath = 'streams/' + localId + '.gps.json.gz'
      expect(await target.db.driver.deleteFile(gpsPath)).toBe(true)
      await importArchive(target, bytes)
      expect(await target.db.driver.existsFile(gpsPath)).toBe(true)
      const write = vi.spyOn(target.db.driver, 'writeFile')
      const seq = target.db.getCurrentSyncSeq()
      await importArchive(target, bytes)
      expect(write).not.toHaveBeenCalled()
      expect(await target.db.query('SELECT * FROM activities')).toEqual([restored])
      expect(target.db.getCurrentSyncSeq()).toBe(seq)
    },
  )

  it('fills a missing raw file name without replacing the local stream or its indexes', async () => {
    const source = await createEngine()
    await source.ingestFile(gpx, 'ride.gpx')
    const target = await createEngine()
    const id = (await target.ingestFile(gpx, 'local.gpx')).activityIds[0]!
    await target.db.execute('UPDATE activities SET raw_file_name = ? WHERE id = ?', [null, id])
    await target.db.execute(
      'INSERT INTO activity_power_bests (activity_id, duration_seconds, watts) VALUES (?, ?, ?)',
      [id, 60, 250],
    )
    const previous = await target.db.queryOne('SELECT * FROM activities')
    const bytes = await exportArchive(source)
    const write = vi.spyOn(target.db.driver, 'writeFile')
    await importArchive(target, bytes)
    expect(await target.db.queryOne('SELECT * FROM activities')).toMatchObject({
      id,
      raw_file_name: 'ride.gpx',
      stream_hash: previous?.stream_hash,
      route_preview_json: previous?.route_preview_json,
    })
    expect(await target.db.query('SELECT * FROM activity_power_bests')).toEqual([
      { activity_id: id, duration_seconds: 60, watts: 250 },
    ])
    expect(write).not.toHaveBeenCalled()
  })

  it.each(['recorded', 'missing'])(
    'repairs invalid positions and keeps the other channels with a %s hash',
    async (state) => {
      const target = await createEngine()
      await importArchive(target, serverArchive({ activities: [activity] }))
      const heart_rate = [{ time: start, hr: 140 }]
      const { hash } = await target.db.writeActivityStreams('a', {
        heart_rate,
        lat_lon: [{ time: start, lat: 0, lon: 0 }],
      })
      if (state === 'recorded')
        await target.db.execute('UPDATE activities SET stream_hash = ? WHERE id = ?', [hash, 'a'])
      const gps = [
        { time: start, lat: 31, lon: 121 },
        { time: '2026-03-08T09:00:01Z', lat: 31.1, lon: 121.1 },
      ]
      const zip = serverArchive({
        activity_streams: [{ activity_id: 'a', stream_type: 'lat_lon', stream_waypoints: gps }],
      })
      await importArchive(target, zip)
      expect(await target.db.readActivityStreams('a')).toEqual({ heart_rate, lat_lon: gps })
      const row = await target.db.queryOne('SELECT * FROM activities')
      expect(row).toMatchObject({ stream_hash: expect.any(String), has_gps: 1 })
      const write = vi.spyOn(target.db.driver, 'writeFile')
      await importArchive(target, zip)
      expect(write).not.toHaveBeenCalled()
      expect(await target.db.queryOne('SELECT * FROM activities')).toEqual(row)
    },
  )

  it('merges valid channels and missing samples into a partially imported server activity exactly once', async () => {
    const target = await createEngine()
    const shard = (stream_type: string, stream_waypoints: object[]) => ({
      activity_id: 'a',
      stream_type,
      stream_waypoints,
    })
    const hr = shard('heart_rate', [
      { time: 0, hr: 122 },
      { time: 2, hr: 136 },
    ])
    const partial = serverArchive(
      {
        activities: [activity],
        activity_streams_000: [hr],
        activity_streams_002: [shard('temperature', [{ time: 1, temp: 22 }])],
      },
      { 'data/activity_streams_001.json': encoder.encode('[') },
    )
    expect(await (await upload(target, partial)).json()).toMatchObject({
      error_code: 'files_incomplete',
    })
    const initial = await target.db.queryOne('SELECT * FROM activities')
    expect(initial?.stream_hash).toBeTruthy()
    const complete = serverArchive({
      activities: [activity],
      activity_streams_000: [hr, shard('heart_rate', [{ time: 1, hr: 129 }])],
      activity_streams_001: [
        shard('lat_lon', [
          { time: 0, lat: 31, lon: 121 },
          { time: 1, lat: 31.1, lon: 121.1 },
        ]),
        shard('power', [
          { time: 0, power: 205 },
          { time: 1, power: 310 },
        ]),
        shard('cadence', [{ time: 0, cad: 80 }]),
        shard('elevation', [{ time: 0, ele: 10 }]),
      ],
    })
    await importArchive(target, complete)
    const repaired = await target.db.queryOne('SELECT * FROM activities')
    expect(repaired).toMatchObject({
      has_gps: 1,
      route_preview_json: expect.any(String),
      version: initial?.version,
    })
    expect(repaired?.stream_hash).not.toEqual(initial?.stream_hash)
    const streams = await target.db.readActivityStreams('a')
    expect(streams).toMatchObject({
      temperature: [{ temp: 22 }],
      cadence: [{ cad: 80 }],
      elevation: [{ ele: 10 }],
      heart_rate: [{ hr: 122 }, { hr: 129 }, { hr: 136 }],
      power: [{ power: 205 }, { power: 310 }],
    })
    expect(await target.db.driver.existsFile('streams/a.gps.json.gz')).toBe(true)
    expect(await target.db.readActivityGpsCoordinates('a')).toEqual([
      [121, 31],
      [121.1, 31.1],
    ])
    expect(await target.db.query('SELECT * FROM activity_power_bests')).toContainEqual({
      activity_id: 'a',
      duration_seconds: 1,
      watts: 310,
    })
    expect(await target.db.query('SELECT * FROM explorer_tiles')).not.toHaveLength(0)
    const write = vi.spyOn(target.db.driver, 'writeFile')
    const seq = target.db.getCurrentSyncSeq()
    await importArchive(target, complete)
    expect(write).not.toHaveBeenCalled()
    expect(await target.db.queryOne('SELECT * FROM activities')).toEqual(repaired)
    expect(await target.db.readActivityStreams('a')).toEqual(streams)
    expect(target.db.getCurrentSyncSeq()).toBe(seq)
  })

  it('rejects NULL in required snapshot columns before writing parent or child records', async () => {
    const source = await createEngine()
    const id = (await source.ingestFile(gpx, 'ride.gpx')).activityIds[0]!
    await source.db.execute(
      'INSERT INTO activity_laps (id, activity_id, lap_index, updated_at) VALUES (?, ?, ?, ?)',
      ['lap', id, 0, start],
    )
    await importArchive(
      source,
      serverArchive({
        activity_exercise_titles: [
          { exercise_category: 1, exercise_name: 2, wkt_step_name: 'Bench' },
        ],
        activity_sets: [{ activity_id: id, set_type: 'active', duration: 30 }],
        activity_workout_steps: [{ activity_id: id, message_index: 0, duration_type: 'time' }],
      }),
    )
    await post(source, '/gears', { gear_type: 'bike', nickname: 'test' })
    await post(source, '/health/weight', { weight_kg: 72 })
    const zip = openZipArchive(await exportArchive(source))
    const files = new Map<string, Uint8Array>()
    for (const entry of zip.entries) files.set(entry.name, (await zip.readEntry(entry))!)
    const text = new TextDecoder().decode(files.get(manifest))
    const target = await createEngine()
    for (const [table, fields] of Object.entries({
      activities: ['name', 'activity_type', 'visibility', 'start_time', 'timezone', 'local_date'],
      gears: ['gear_type', 'nickname'],
      health_weight: ['weight_kg'],
      activity_laps: ['activity_id', 'lap_index'],
      activity_exercise_titles: ['id', 'exercise_category', 'exercise_name', 'wkt_step_name'],
      activity_sets: ['activity_id', 'duration', 'set_type'],
      activity_workout_steps: ['activity_id', 'message_index', 'duration_type'],
      health_targets: ['version'],
    })) {
      for (const field of fields) {
        const data = JSON.parse(text)
        data.tables[table][0][field] = null
        files.set(manifest, encoder.encode(JSON.stringify(data)))
        expect((await upload(target, createStoredZip(files))).status).toBe(400)
      }
    }
    expect(await target.db.query('SELECT * FROM activities')).toEqual([])
    expect(await target.db.query('SELECT * FROM activity_laps')).toEqual([])
    expect(await target.db.driver.existsFile('streams/' + id + '.json.gz')).toBe(false)
  })

  it('skips all children of a rejected server activity even if a matching raw file exists', async () => {
    const target = await createEngine()
    const zip = serverArchive(
      {
        activities: [{ ...activity, name: null }],
        activity_laps: [{ activity_id: 'a', id: 'lap', lap_index: 0 }],
        activity_sets: [{ activity_id: 'a', set_type: 'active', duration: 30 }],
        activity_workout_steps: [{ activity_id: 'a', message_index: 0, duration_type: 'time' }],
        activity_media: [{ activity_id: 'a', id: 'image', media_path: 'a_1.jpg' }],
        activity_streams: [
          { activity_id: 'a', stream_type: 1, stream_waypoints: [{ time: 0, hr: 120 }] },
        ],
        health_steps: [{ date: '2026-03-08', steps: 20 }],
      },
      { 'activity_files/a.gpx': gpx, 'activity_media/a_1.jpg': jpg },
    )
    expect(await (await upload(target, zip)).json()).toMatchObject({
      error_code: 'files_incomplete',
      imported: { activities: 0, gears: 0 },
    })
    for (const table of [
      'activities',
      'activity_laps',
      'activity_media',
      'activity_sets',
      'activity_workout_steps',
    ])
      expect(await target.db.query('SELECT * FROM ' + table)).toEqual([])
    expect(await target.db.driver.existsFile('streams/a.json.gz')).toBe(false)
    expect(await target.db.query('SELECT steps FROM health_steps')).toEqual([{ steps: 20 }])
  })

  it('rejects archives without a single valid entity and records invalid_file on the job', async () => {
    const target = await createEngine()
    for (const zip of [
      serverArchive({}, { 'data/health_sleep.json': encoder.encode('[') }),
      serverArchive({ activities: [{ ...activity, name: null }], health_steps: [{}] }),
      serverArchive({ user: [{}], health_targets: [{}], user_default_gear: [{}] }),
      serverArchive({ user: [{ photo_path: 'missing.jpg' }] }),
      serverArchive({ health_sleep: [{ date: '2026-03-08', sleep_stages: [null] }] }),
    ]) {
      const response = await upload(target, zip)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        type: 'urn:velotrace:error:invalid-input',
        detail: 'Archive contains no valid profile data',
      })
      expect([...target.context.jobs.values()].at(-1)).toMatchObject({
        status: 'failed',
        error_code: 'invalid_file',
      })
    }
  })

  it('rolls back the whole batch on an unexpected SQLite constraint and preserves existing stream files', async () => {
    const target = await createEngine()
    await importArchive(target, serverArchive({ activities: [activity] }))
    await target.db.execute('CREATE UNIQUE INDEX test_unique_name ON activities (name)')
    const previous = { heart_rate: [{ time: start, hr: 112 }] }
    await target.db.writeActivityStreams('a', previous)
    const response = await upload(
      target,
      serverArchive({
        gears: [{ id: 'gear', gear_type: 'bike', nickname: 'Road' }],
        activities: [activity, { ...activity, id: 'b' }],
        activity_laps: [{ id: 'lap', activity_id: 'b', lap_index: 0 }],
        activity_streams: [
          { activity_id: 'a', stream_type: 1, stream_waypoints: [{ time: 0, hr: 130 }] },
        ],
      }),
    )
    expect(await response.json()).toMatchObject({
      status: 'failed',
      error_code: 'processing_failed',
    })
    expect(await target.db.query('SELECT id, stream_hash FROM activities')).toEqual([
      { id: 'a', stream_hash: null },
    ])
    expect(await target.db.query('SELECT * FROM gears')).toEqual([])
    expect(await target.db.query('SELECT * FROM activity_laps')).toEqual([])
    expect(await target.db.readActivityStreams('a')).toEqual(previous)
  })

  it.each(['shards', 'raw file'])(
    'backfills missing streams from %s without overwriting a healthy activity',
    async (format) => {
      const target = await createEngine()
      const broken = serverArchive(
        { activities: [activity] },
        { 'data/activity_streams.json': encoder.encode('[') },
      )
      expect(await (await upload(target, broken)).json()).toMatchObject({
        error_code: 'files_incomplete',
        imported: { activities: 1 },
      })
      await target.db.execute('UPDATE activities SET name = ? WHERE id = ?', ['Local edit', 'a'])
      const gps = {
        activity_id: 'a',
        stream_type: 7,
        stream_waypoints: [
          { time: 0, lat: 31.3, lon: 121.4 },
          { time: 240, lat: 31.4, lon: 121.5 },
        ],
      }
      const power = {
        activity_id: 'a',
        stream_type: 2,
        stream_waypoints: [
          { time: 0, power: 250 },
          { time: 1, power: 350 },
        ],
      }
      const complete =
        format === 'shards'
          ? serverArchive({
              activities: [activity],
              activity_streams_001: [gps],
              activity_streams_002: [power],
            })
          : serverArchive({ activities: [activity] }, { 'activity_files/a.gpx': gpx })
      for (const missing of ['hash', 'file']) {
        if (missing === 'file') await target.db.driver.deleteFile('streams/a.json.gz')
        expect(await importArchive(target, complete)).toEqual({ activities: 0, gears: 0 })
        const record = await target.db.queryOne('SELECT * FROM activities')
        expect(record).toMatchObject({
          name: 'Local edit',
          has_gps: 1,
          route_preview_json: expect.any(String),
          stream_hash: expect.any(String),
        })
        expect((await target.db.readActivityStreams('a'))?.lat_lon).toHaveLength(2)
        expect((await target.db.query('SELECT * FROM explorer_tiles')).length).toBeGreaterThan(0)
        const bests = await target.db.query('SELECT * FROM activity_power_bests')
        expect(bests.length > 0).toBe(format === 'shards')
      }
      const original = await target.db.readActivityStreams('a')
      await importArchive(
        target,
        serverArchive({ activities: [activity], activity_streams: [power] }),
      )
      expect(await target.db.readActivityStreams('a')).toEqual({
        ...original,
        power: [
          { time: start, power: 250 },
          { time: '2026-03-08T09:00:01Z', power: 350 },
        ],
      })
    },
  )
})

describe('sleep wire contract', () => {
  const night = {
    date: '2026-03-08',
    sleep_start_time_local: '2026-03-07T22:00:00',
    sleep_end_time_local: '2026-03-08T06:00:00',
    sleep_start_time_gmt: '2026-03-07T21:00:00Z',
    sleep_end_time_gmt: '2026-03-08T05:00:00Z',
    total_sleep_seconds: 28700,
    awake_sleep_seconds: 100,
    avg_spo2_percent: 97.5,
    sleep_score_overall: 88,
    avg_heart_rate: 62,
    min_heart_rate: 45,
    max_heart_rate: 81,
    lowest_spo2_percent: 95,
    highest_spo2_percent: 99,
    lowest_respiration: 12,
    highest_respiration: 18,
    avg_sleep_stress: 30,
    awake_count: 4,
    awake_count_score: 'GOOD',
    sleep_score_duration: 'EXCELLENT',
    sleep_score_quality: 'FAIR',
    deep_percentage_score: 'GOOD',
    light_percentage_score: 'GOOD',
    rem_percentage_score: 'POOR',
    sleep_stress_score: 'GOOD',
    nap_time_seconds: 300,
    restless_moments_count: 2,
    avg_stress_level: 5,
    unmeasurable_sleep_seconds: 120,
    sleep_stages: [{ stage_type: 'deep', duration_seconds: 1200 }],
  } satisfies Schemas['HealthSleepCreate']

  afterEach(() => {
    uninstallLocalMobile()
    vi.unstubAllEnvs()
  })

  it.each(['POST', 'server backup', 'local backup'])(
    'round-trips sleep metrics through the local %s and client service',
    async (via) => {
      vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
      const driver = new NodeSqliteDriver()
      drivers.push(driver)
      const target = await installLocalMobile({ driver })
      let id: string
      let created: Schemas['HealthSleepRead'] | undefined
      if (via === 'server backup') {
        id = 'sleep'
        await importArchive(
          target,
          serverArchive({
            health_sleep: [{ ...night, id, source: 'garmin', garminconnect_sleep_id: '1234' }],
          }),
        )
      } else if (via === 'local backup') {
        const source = await createEngine()
        id = (await post(source, '/health/sleep', night)).id
        await importArchive(target, await exportArchive(source))
      } else {
        created = (await (
          await request(target, '/health/sleep', 'POST', JSON.stringify(night))
        ).json()) as Schemas['HealthSleepRead']
        id = created.id
      }
      const details = await (await request(target, '/health/sleep/' + id)).json()
      for (const response of created ? [created, details] : [details]) {
        expect(response).toMatchObject({
          ...night,
          source: via === 'server backup' ? 'garmin' : 'manual',
          garminconnect_sleep_id: via === 'server backup' ? '1234' : null,
        })
      }
      const list = await (await request(target, '/health/sleep')).json()
      const { sleep_stages, ...fields } = night
      expect(list.items).toMatchObject([{ ...fields, has_sleep_stages: true }])
      expect(list.items[0]).not.toHaveProperty('sleep_stages')
      expect(details).not.toHaveProperty('has_sleep_stages')
      for (const row of [details, list.items[0]]) {
        for (const field of [
          'sync_seq',
          'field_clocks_json',
          'sleep_stages_json',
          'sleep_extra_json',
          'awake_seconds',
          'sleep_score',
          'avg_spo2',
        ])
          expect(row).not.toHaveProperty(field)
      }
      const mapped = {
        awakeSleepSeconds: 100,
        avgSpo2: 97.5,
        sleepScoreOverall: 88,
        avgHeartRate: 62,
      }
      expect(
        await fetchSleepEntries({ page: 1, numRecords: 25, interval: 'all_time' }),
      ).toMatchObject({
        records: [{ ...mapped, hasSleepStages: true }],
        total: 1,
      })
      expect(await fetchSleepEntry(id)).toMatchObject({
        ...mapped,
        sleepStages: [{ stageType: sleep_stages[0]!.stage_type, durationSeconds: 1200 }],
      })
      const patch = {
        awake_sleep_seconds: 0,
        avg_spo2_percent: null,
        sleep_score_overall: 91,
        awake_count: 0,
        sleep_stages: [],
      }
      const updated = await request(target, '/health/sleep/' + id, 'PATCH', JSON.stringify(patch))
      expect(await updated.json()).toMatchObject({ ...night, ...patch, version: 2 })
      expect(
        await fetchSleepEntries({ page: 1, numRecords: 25, interval: 'all_time' }),
      ).toMatchObject({
        records: [
          { awakeSleepSeconds: 0, avgSpo2: null, sleepScoreOverall: 91, hasSleepStages: false },
        ],
      })
      expect((await fetchSleepEntry(id)).sleepStages).toEqual([])
    },
  )

  it('keeps the legacy input aliases and imports v2 sleep rows without the extra column', async () => {
    const source = await createEngine(new MemoryLocalSqlDriver())
    const { id } = await post(source, '/health/sleep', {
      date: night.date,
      awake_seconds: 1,
      avg_spo2: 96,
      sleep_score: 86,
    })
    const path = '/health/sleep/' + id
    expect(await (await request(source, path)).json()).toMatchObject({
      awake_sleep_seconds: 1,
      avg_spo2_percent: 96,
      sleep_score_overall: 86,
    })
    await request(
      source,
      path,
      'PATCH',
      JSON.stringify({ awake_seconds: 2, avg_spo2: 95, sleep_score: 87 }),
    )
    const zip = openZipArchive(await exportArchive(source))
    const data = JSON.parse(new TextDecoder().decode((await zip.readEntry(manifest))!))
    data.schemaVersion = 2
    delete data.tables.health_sleep[0].sleep_extra_json
    const target = await createEngine()
    await importArchive(
      target,
      createStoredZip(new Map([[manifest, encoder.encode(JSON.stringify(data))]])),
    )
    expect(await (await request(target, path)).json()).toMatchObject({
      awake_sleep_seconds: 2,
      avg_spo2_percent: 95,
      sleep_score_overall: 87,
      sleep_stages: [],
    })
  })
})
