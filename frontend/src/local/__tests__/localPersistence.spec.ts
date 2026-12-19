import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { gzipCompress, gzipDecompress } from '@/local/db/crypto'
import { LocalDatabase } from '@/local/db/database'
import { MemoryLocalSqlDriver, PROFILE_EXPORT_PATH } from '@/local/db/driver'
import { compareHlc, parseFieldClocks } from '@/local/db/hlc'
import { buildLocalRequest, todayLocalDate } from '@/local/handlers/httpHelpers'
import { getLocalProfileRow } from '@/local/handlers/profile'
import { LocalApiEngine } from '@/local/router'
import type { Schemas } from '@/types'

import { NodeSqliteDriver } from './nodeSqliteDriver'

const ride = new TextEncoder().encode(
  '<gpx version="1.1"><trk><type>cycling</type><trkseg>' +
    '<trkpt lat="30" lon="120"><time>2026-01-01T00:00:00Z</time></trkpt>' +
    '<trkpt lat="30.1" lon="120.1"><time>2026-01-01T00:01:00Z</time></trkpt>' +
    '</trkseg></trk></gpx>',
)

describe('browser preview persistence', () => {
  const persistKey = 'preview-test'
  const path = 'raw/ride.gpx'
  const bytes = new Uint8Array([1, 2, 3, 4])

  async function openDriver() {
    const driver = new MemoryLocalSqlDriver({ persistKey })
    await driver.open()
    return driver
  }

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.removeItem(persistKey)
  })

  it('keeps streamed and regular exports in memory across durable writes without persisting them', async () => {
    const driver = await openDriver()
    const write = vi.spyOn(Storage.prototype, 'setItem')
    await driver.writeFile('/exports/other.zip', bytes)
    await driver.writeFileStream(PROFILE_EXPORT_PATH, async (chunk) => {
      await chunk(bytes.subarray(0, 2), false)
      await chunk(bytes.subarray(2), true)
    })
    expect(write).not.toHaveBeenCalled()
    await driver.writeFile(path, bytes)
    expect(write).toHaveBeenCalledTimes(1)
    expect(Object.keys(JSON.parse(localStorage.getItem(persistKey)!).files)).toEqual([path])
    const reopened = await openDriver()
    expect(await reopened.readFile(path)).toEqual(bytes)
    for (const name of [PROFILE_EXPORT_PATH, 'exports/other.zip']) {
      expect(await reopened.existsFile(name)).toBe(false)
      expect(await driver.readFile(name)).toEqual(bytes)
      expect(await driver.deleteFile(name)).toBe(true)
    }
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('ignores exports left in older snapshots and removes them on the next durable write', async () => {
    localStorage.setItem(
      persistKey,
      JSON.stringify({ files: { [PROFILE_EXPORT_PATH]: 'AQ==', [path]: 'Ag==' } }),
    )
    const driver = await openDriver()
    expect(await driver.existsFile(PROFILE_EXPORT_PATH)).toBe(false)
    expect(await driver.readFile(path)).toEqual(new Uint8Array([2]))
    await driver.setSecret('key', 'saved')
    expect(JSON.parse(localStorage.getItem(persistKey)!).files).toEqual({ [path]: 'Ag==' })
  })

  it('propagates quota errors and rolls back tables, files and secrets before further saves', async () => {
    const driver = await openDriver()
    await driver.execute('CREATE TABLE rides (id INTEGER PRIMARY KEY)')
    await driver.execute('INSERT INTO rides (id) VALUES (?)', [1])
    await driver.writeFile(path, bytes)
    await driver.setSecret('key', 'saved')
    await driver.writeFile(PROFILE_EXPORT_PATH, bytes)
    const quota = new DOMException('Storage is full', 'QuotaExceededError')
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw quota
    })
    await expect(driver.execute('UPDATE rides SET id = ?', [2])).rejects.toBe(quota)
    await expect(driver.execute('ALTER TABLE rides ADD COLUMN name TEXT')).rejects.toBe(quota)
    await expect(
      driver.executeBatch([
        { sql: 'DELETE FROM rides' },
        { sql: 'INSERT INTO rides (id) VALUES (?)', params: [3] },
      ]),
    ).rejects.toBe(quota)
    await expect(driver.writeFile(path, new Uint8Array([1]))).rejects.toBe(quota)
    await expect(
      driver.writeFileStream('raw/new.gpx', (chunk) => chunk(bytes, false)),
    ).rejects.toBe(quota)
    await expect(driver.deleteFile(path)).rejects.toBe(quota)
    await expect(driver.setSecret('key', 'lost')).rejects.toBe(quota)
    await expect(driver.deleteSecret('key')).rejects.toBe(quota)
    expect(await driver.readFile(PROFILE_EXPORT_PATH)).toEqual(bytes)
    write.mockRestore()
    await driver.setSecret('other', 'next')
    for (const current of [driver, await openDriver()]) {
      expect(await current.query('SELECT * FROM rides')).toEqual([{ id: 1 }])
      expect(await current.readFile(path)).toEqual(bytes)
      expect(await current.existsFile('raw/new.gpx')).toBe(false)
      expect(await current.getSecret('key')).toBe('saved')
      expect(await current.getSecret('other')).toBe('next')
    }
  })
})

describe('local persistence and versioned writes', () => {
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

  function request(path: string, method = 'GET', body?: object, tag?: string) {
    return engine.handleRequest(
      buildLocalRequest('http://local.velotrace/api/v1' + path, {
        method,
        body: body instanceof FormData ? body : JSON.stringify(body),
        headers: tag === undefined ? undefined : { 'If-Match': tag },
      }),
    )
  }

  it('keeps GPS only, backfills a v1 stream once and removes obsolete coordinates', async () => {
    const path = 'streams/track.gps.json.gz'
    const time = '2026-01-01T00:00:00Z'
    const bundle = {
      lat_lon: [
        { time, lon: 98, lat: -2 },
        { time, lon: 190, lat: 10 },
        { time, lon: 0, lat: 0 },
        { time, lon: 97, lat: 0 },
      ],
      power: [{ time, power: 200 }],
    }
    const expected = [
      [98, -2],
      [97, 0],
    ]
    await db.writeActivityStreams('track', bundle)
    const readStream = vi.spyOn(db, 'readActivityStreams')
    const raw = await driver.readFile(path)
    expect(raw).not.toBeNull()
    expect(JSON.parse(new TextDecoder().decode(await gzipDecompress(raw!)))).toEqual({
      points: expected,
      breaks: [],
    })
    expect(await db.readActivityGpsCoordinates('track')).toEqual(expected)
    expect(readStream).not.toHaveBeenCalled()
    // A v1 cache can contain the correct points, yet lack breaks from the source stream.
    await driver.writeFile(
      path,
      await gzipCompress(new TextEncoder().encode(JSON.stringify(expected))),
    )
    const simultaneous = await Promise.all([
      db.readActivityGpsCoordinates('track'),
      db.readActivityGpsCoordinates('track'),
    ])
    expect(simultaneous).toEqual([expected, expected])
    expect(await driver.existsFile(path)).toBe(true)
    expect(await db.readActivityGpsCoordinates('track')).toEqual(expected)
    expect(readStream).toHaveBeenCalledTimes(1)
    await db.writeActivityStreams('track', { lat_lon: bundle.lat_lon.slice(0, 1) })
    expect(await driver.existsFile(path)).toBe(false)
    expect(await db.withWriteLock(() => db.readActivityGpsCoordinates('track'))).toEqual([[98, -2]])
    expect(await driver.existsFile(path)).toBe(false)
    await db.writeActivityStreams('track', bundle)
    expect(await db.deleteActivityStreams('track')).toBe(true)
    expect(await driver.existsFile(path)).toBe(false)
    expect(await db.readActivityStreams('track')).toBeNull()
  })

  it.each(['write', 'restore'] as const)(
    'restores both original stream files when a GPS update fails during %s',
    async (operation) => {
      const time = '2026-01-01T00:00:00Z'
      const lat_lon = [
        { time, lat: 30, lon: 120 },
        { time, lat: 31, lon: 121 },
      ]
      await db.writeActivityStreams('track', { lat_lon })
      const main = 'streams/track.json.gz'
      const gps = 'streams/track.gps.json.gz'
      const previous = [await driver.readFile(main), await driver.readFile(gps)]
      const quota = new DOMException('Storage is full', 'QuotaExceededError')
      const write = driver.writeFile.bind(driver)
      const update = vi.spyOn(driver, 'writeFile').mockImplementation(async (path, bytes) => {
        if (path !== gps) return write(path, bytes)
        // A native chunked write may have replaced the first bytes before failing.
        await write(path, bytes.subarray(0, 2))
        update.mockRestore()
        throw quota
      })
      const store = (bundle: { lat_lon: typeof lat_lon }) =>
        operation === 'write'
          ? db.writeActivityStreams('track', bundle)
          : db.restoreActivityStreams('track', new TextEncoder().encode(JSON.stringify(bundle)))
      await expect(store({ lat_lon: lat_lon.toReversed() })).rejects.toBe(quota)
      expect([await driver.readFile(main), await driver.readFile(gps)]).toEqual(previous)

      vi.spyOn(driver, 'deleteFile').mockRejectedValueOnce(quota)
      await expect(store({ lat_lon: [] })).rejects.toBe(quota)
      expect([await driver.readFile(main), await driver.readFile(gps)]).toEqual(previous)

      vi.spyOn(driver, 'deleteFile').mockResolvedValueOnce(false)
      await expect(store({ lat_lon: [] })).rejects.toThrow('Could not remove the stale GPS file')
      expect([await driver.readFile(main), await driver.readFile(gps)]).toEqual(previous)
    },
  )

  it.each(['raw', 'streams', 'gps'])(
    'removes new files after a partial %s write exceeds quota',
    async (stage) => {
      const quota = new DOMException('Storage is full', 'QuotaExceededError')
      const write = driver.writeFile.bind(driver)
      const writes = vi.spyOn(driver, 'writeFile').mockImplementation(async (path, bytes) => {
        const kind = path.startsWith('raw/')
          ? 'raw'
          : path.endsWith('.gps.json.gz')
            ? 'gps'
            : 'streams'
        if (kind !== stage) return write(path, bytes)
        await write(path, bytes.subarray(0, 2))
        throw quota
      })
      await expect(engine.ingestFile(ride, 'track.gpx')).rejects.toBe(quota)
      expect(await db.query('SELECT id FROM activities')).toEqual([])
      for (const [path] of writes.mock.calls) expect(await driver.existsFile(path)).toBe(false)
    },
  )

  it.each(['new', 'pre-existing', 'referenced'])(
    'rolls back failed SQLite ingestion with a %s raw file',
    async (raw) => {
      if (raw === 'referenced') {
        await engine.ingestFile(ride, 'original.gpx')
        await db.execute('UPDATE activities SET dedup_key = NULL')
      }
      const { path } = await db.writeRawFile(ride, 'gpx')
      if (raw !== 'pre-existing') await driver.deleteFile(path)
      const original = await db.query('SELECT id, raw_file_hash FROM activities')
      await db.execute(`CREATE TRIGGER reject_insert BEFORE INSERT ON activities
        BEGIN SELECT RAISE(ABORT, 'failed insert'); END`)
      const writes = vi.spyOn(driver, 'writeFile')
      await expect(engine.ingestFile(ride, 'track.gpx')).rejects.toThrow('failed insert')
      expect(await db.query('SELECT id, raw_file_hash FROM activities')).toEqual(original)
      const streams = writes.mock.calls
        .map(([file]) => file)
        .filter((file) => file.startsWith('streams/'))
      expect(streams).toHaveLength(2)
      for (const file of streams) expect(await driver.existsFile(file)).toBe(false)
      expect(await driver.readFile(path)).toEqual(raw === 'new' ? null : new Uint8Array(ride))
    },
  )

  it('orders async writers FIFO, releases after an exception and allows metadata writes inside', async () => {
    const order: number[] = []
    const first = db.withWriteLock(async () => {
      order.push(1)
      await db.tickHlc()
      order.push(2)
      throw new Error('failed transaction')
    })
    const second = db.withWriteLock(async () => {
      order.push(3)
      const seq = await db.nextSyncSeq()
      order.push(4)
      return seq
    })
    const third = db.withWriteLock(async () => order.push(5))
    await expect(first).rejects.toThrow('failed transaction')
    expect(await second).toBe(1)
    await third
    expect(order).toEqual([1, 2, 3, 4, 5])
  })

  it('resolves two concurrent ingestions and preserves both bulk edits', async () => {
    const results = await Promise.all([
      engine.ingestFile(ride, 'a.gpx'),
      engine.ingestFile(ride, 'b.gpx'),
    ])
    const ids = results.flatMap((r) => r.activityIds)
    expect(ids).toHaveLength(1)
    expect(results.flatMap((r) => r.duplicateIds)).toEqual(ids)
    const edits = await Promise.all([
      request('/activities', 'PATCH', { activity_ids: ids, visibility: 'public' }),
      request('/activities', 'PATCH', { activity_ids: ids, activity_type: 'gravel_ride' }),
    ])
    expect(edits.map((r) => r.status)).toEqual([202, 202])
    expect(await db.query('SELECT activity_type, visibility, version FROM activities')).toEqual([
      { activity_type: 'gravel_ride', visibility: 'public', version: 3 },
    ])
  })

  it('serializes the read and insert or update of same-day steps', async () => {
    const writes = await Promise.all(
      [10, 20, 30].map((steps) => request('/health/steps', 'POST', { date: '2026-01-01', steps })),
    )
    expect(writes.map((r) => r.status)).toEqual([201, 200, 200])
    expect(await db.query('SELECT steps, version FROM health_steps')).toEqual([
      { steps: 30, version: 3 },
    ])
  })

  it('accepts only matching strong tags and distinguishes missing, invalid and stale writes', async () => {
    const id = (await engine.ingestFile(ride, 'track.gpx')).activityIds[0]!
    const path = '/activities/' + id
    for (const [tag, status, slug] of [
      [undefined, 428, 'precondition-required'],
      ['"9"', 412, 'precondition-failed'],
      ['W/"1"', 412, 'precondition-failed'],
      ['"1", *', 400, 'invalid-input'],
    ] as const) {
      const response = await request(path, 'PATCH', { name: 'changed' }, tag)
      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ type: 'urn:velotrace:error:' + slug })
    }
    const edit = await request(path, 'PATCH', { name: 'edited' }, '"4", "1"')
    expect(edit.headers.get('etag')).toBe('"2"')
    expect((await request(path, 'DELETE')).status).toBe(428)
    expect((await request(path, 'DELETE', undefined, '"1"')).status).toBe(412)
    expect((await request(path, 'DELETE', undefined, '"2"')).status).toBe(204)
    expect(await driver.existsFile('streams/' + id + '.gps.json.gz')).toBe(false)
  })

  it('advances photo and default gear clocks independently and preserves other field stamps', async () => {
    async function clocks() {
      return parseFieldClocks((await getLocalProfileRow(engine.context)).field_clocks_json)
    }
    const initial = await clocks()
    const upload = new FormData()
    upload.append('file', new File(['picture'], 'avatar.jpg'))
    expect((await request('/profile/photo', 'PUT', upload)).status).toBe(200)
    const uploaded = await clocks()
    expect(uploaded.photo_path).toBeDefined()
    expect((await request('/profile/photo', 'DELETE')).status).toBe(204)
    const removed = await clocks()
    expect(compareHlc(removed.photo_path!, uploaded.photo_path!)).toBeGreaterThan(0)
    expect(
      (await request('/profile/default-gear', 'PATCH', { ride_gear_id: 'road' }, '"1"')).status,
    ).toBe(200)
    const edited = await clocks()
    expect(compareHlc(edited.default_gear!, removed.photo_path!)).toBeGreaterThan(0)
    expect(edited.photo_path).toEqual(removed.photo_path)
    expect(edited.name).toEqual(initial.name)
  })

  it('serves version information at /about and keeps the older aliases', async () => {
    const about: Schemas['AboutResponse'] = await (await request('/about')).json()
    expect(about).toMatchObject({
      name: 'VeloTrace API',
      version: '1.0.0',
      license: { identifier: 'AGPL-3.0-or-later' },
    })
    for (const path of ['/about/version', '/version']) {
      expect(await (await request(path)).json()).toEqual({ version: '1.0.0' })
    }
  })

  it('uses the fixed-offset local calendar day for default dates', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T18:30:00Z'))
    expect(todayLocalDate('UTC+05:30')).toBe('2027-01-01')
  })
})
