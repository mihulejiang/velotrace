import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Schemas } from '@/types'
import { LOCAL_USER_ID, LocalDatabase } from '@/local/db/database'
import { MemoryLocalSqlDriver } from '@/local/db/driver'
import { parseFieldClocks } from '@/local/db/hlc'
import { LOCAL_MIGRATIONS, LOCAL_SCHEMA_VERSION } from '@/local/db/schema'
import { LocalApiEngine } from '@/local/router'
import { ifMatchHeaders } from '@/services/ifMatch'

import { NodeSqliteDriver } from './nodeSqliteDriver'

const now = '2026-12-15T04:00:00.000Z' // December 14, 20:00 in Los Angeles.
type Fast = Schemas['HealthFastingRead']
type Poop = Schemas['HealthPoopRead']

let engine: LocalApiEngine

async function request(path: string, method = 'GET', body?: object, version?: number) {
  return engine.handleRequest(
    new Request(`http://local.velotrace/api/v1/health/${path}`, {
      method,
      body: body && JSON.stringify(body),
      headers: version === undefined ? undefined : ifMatchHeaders(version),
    }),
  )
}

async function read<T>(response: Promise<Response>, status = 200, version?: number): Promise<T> {
  const res = await response
  expect(res.status).toBe(status)
  expect(res.headers.get('etag')).toBe(version === undefined ? null : `"${version}"`)
  return res.json()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
})

afterEach(() => {
  vi.useRealTimers()
})

it('migrates an existing v1 database without losing its records and persists both new tables', async () => {
  const driver = new NodeSqliteDriver()
  try {
    await driver.open()
    await driver.executeBatch(LOCAL_MIGRATIONS[0]!.statements.map((sql) => ({ sql })))
    await driver.execute('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
      1,
      now,
    ])
    await driver.execute(
      'INSERT INTO health_steps (id, user_id, date, steps, updated_at, field_clocks_json) VALUES (?, ?, ?, ?, ?, ?)',
      ['old', LOCAL_USER_ID, '2026-12-14', 5432, now, '{}'],
    )
    const db = new LocalDatabase(driver)
    await db.init()
    engine = new LocalApiEngine(db)
    await read(request('poop', 'POST', { bristol_type: 'type_3' }), 201, 1)
    await read(request('fasting', 'POST', { fast_start_time: now }), 201, 1)
    driver.close()

    const reopened = new LocalDatabase(driver)
    await reopened.init()
    expect(LOCAL_SCHEMA_VERSION).toBe(2)
    expect(await reopened.query('SELECT version FROM schema_migrations ORDER BY version')).toEqual([
      { version: 1 },
      { version: 2 },
    ])
    expect(await reopened.queryOne('SELECT steps FROM health_steps')).toEqual({ steps: 5432 })
    expect(await reopened.queryOne('SELECT bristol_type FROM health_poop')).toEqual({
      bristol_type: 3,
    })
    expect(await reopened.queryOne('SELECT status FROM health_fasting')).toEqual({
      status: 'in_progress',
    })
  } finally {
    driver.cleanup()
  }
})

describe.each(['sqlite', 'memory'])('local health events (%s)', (driverType) => {
  let driver: NodeSqliteDriver | MemoryLocalSqlDriver

  beforeEach(async () => {
    driver = driverType === 'sqlite' ? new NodeSqliteDriver() : new MemoryLocalSqlDriver()
    const db = new LocalDatabase(driver)
    await db.init()
    await db.execute('UPDATE user_profile SET timezone = ? WHERE id = ?', [
      'America/Los_Angeles',
      LOCAL_USER_ID,
    ])
    engine = new LocalApiEngine(db)
  })

  afterEach(() => {
    if (driver instanceof NodeSqliteDriver) driver.cleanup()
  })

  it('groups multiple movements by local day, then filters and pages newest first', async () => {
    expect(await read(request('stats/daily'))).toMatchObject({ poop: null, fasting: null })
    for (const date_time of [
      '2026-12-08T07:59:59Z', // Dec 7, outside the last 7 days
      '2026-12-08T08:00:00Z',
      '2026-12-14T18:00:00Z',
      '2026-12-15T03:00:00Z',
    ]) {
      await read(request('poop', 'POST', { date_time }), 201, 1)
    }
    const page = await read<{ total: number; items: Poop[] }>(
      request('poop?interval=last_7_days&page_number=2&num_records=1'),
    )
    expect(page.total).toBe(3)
    expect(page.items).toHaveLength(1)
    expect(Date.parse(page.items[0]!.date_time)).toBe(Date.parse('2026-12-14T18:00:00Z'))
    expect(await read(request('poop?interval=all_time'))).toMatchObject({ total: 4 })
    expect(await read(request('poop/chart?interval=last_7_days'))).toEqual({
      bucket: 'day',
      points: [
        { date: '2026-12-08', value: 1 },
        { date: '2026-12-14', value: 2 },
      ],
    })
    expect(await read(request('stats/daily'))).toMatchObject({ poop: { count: 2 } })
  })

  it('stores Bristol numbers, serves the wire enum, and tracks versions, clocks and deletion', async () => {
    const created = await read<Poop>(
      request('poop', 'POST', { bristol_type: 4, color: 'brown', notes: 'first' }),
      201,
      1,
    )
    expect(created).toMatchObject({
      user_id: LOCAL_USER_ID,
      version: 1,
      date_time: now,
      bristol_type: 'type_4',
      color: 'brown',
      notes: 'first',
      source: 'manual',
    })
    expect(created).not.toHaveProperty('field_clocks_json')
    expect(created).not.toHaveProperty('sync_seq')
    const path = `poop/${created.id}`
    expect(await read(request(path), 200, 1)).toEqual(created)
    expect((await request(path, 'DELETE')).status).toBe(428)
    const first = await engine.db.queryOne<{ sync_seq: number; field_clocks_json: string }>(
      'SELECT sync_seq, field_clocks_json FROM health_poop',
    )
    expect(first!.sync_seq).toBeGreaterThan(0)
    expect((await request(path, 'PATCH', { notes: 'stale' }, 2)).status).toBe(412)
    const edited = await read<Poop>(
      request(path, 'PATCH', { bristol_type: 'type_6', notes: null }, 1),
      200,
      2,
    )
    expect(edited).toMatchObject({
      version: 2,
      bristol_type: 'type_6',
      color: 'brown',
      notes: null,
    })
    const row = await engine.db.queryOne<{ sync_seq: number; field_clocks_json: string }>(
      'SELECT sync_seq, field_clocks_json FROM health_poop',
    )
    expect(row!.sync_seq).toBeGreaterThan(first!.sync_seq)
    const clocks = parseFieldClocks(row!.field_clocks_json)
    expect(clocks.notes!.c).toBeGreaterThan(clocks.color!.c)
    expect(clocks.color).toEqual(parseFieldClocks(first!.field_clocks_json).color)
    const cleared = await read<Poop>(
      request(
        path,
        'PATCH',
        { date_time: '2026-12-13T12:00:00Z', bristol_type: null, color: null },
        2,
      ),
      200,
      3,
    )
    expect(cleared).toMatchObject({ bristol_type: null, color: null, notes: null })
    expect(await read(request('stats/daily'))).toMatchObject({ poop: null })
    expect((await request(path, 'DELETE', undefined, 2)).status).toBe(412)
    expect((await request(path, 'DELETE', undefined, 3)).status).toBe(204)
    expect((await request(path, 'DELETE', undefined, 3)).status).toBe(404)
    expect(await read(request('poop'))).toEqual({ total: 0, items: [] })
    expect(await engine.db.queryOne('SELECT * FROM sync_tombstones')).toMatchObject({
      entity_type: 'health_poop',
      entity_id: created.id,
    })
  })

  it('rejects invalid event fields without inserting records', async () => {
    for (const invalid of [
      { date_time: 'invalid' },
      { date_time: '2026-02-30T08:00:00Z' },
      { date_time: null },
      { bristol_type: 8 },
      { bristol_type: 3.5 },
      { bristol_type: 'type_0' },
      { color: 1 },
      { notes: false },
    ]) {
      expect((await request('poop', 'POST', invalid)).status).toBe(422)
    }
    for (const invalid of [
      { fast_start_time: 'invalid' },
      { target_duration_seconds: -1 },
      { fasting_type: 'bad' },
    ]) {
      expect((await request('fasting', 'POST', { fast_start_time: now, ...invalid })).status).toBe(
        422,
      )
    }
    expect(await read(request('poop/chart'))).toEqual({ bucket: 'day', points: [] })
    expect(await read(request('fasting/active'))).toBeNull()
  })

  it('keeps one active fast when starts race and rejects simultaneous stale edits', async () => {
    const start = { fast_start_time: '2026-12-14T19:00:00-08:00' }
    const starts = await Promise.all([
      request('fasting', 'POST', start),
      request('fasting', 'POST', start),
    ])
    expect(starts.map((r) => r.status).sort()).toEqual([201, 409])
    const active = await read<Fast>(request('fasting/active'), 200, 1)
    expect(active.fast_start_time).toBe('2026-12-15T03:00:00.000Z')
    const path = `fasting/${active.id}`
    const edits = await Promise.all([
      request(path, 'PATCH', { notes: 'a' }, 1),
      request(path, 'PATCH', { notes: 'b' }, 1),
    ])
    expect(edits.map((r) => r.status).sort()).toEqual([200, 412])
    expect(await read(request('fasting'))).toMatchObject({ total: 1, items: [{ version: 2 }] })
  })

  it('versions fasting edits, completion and deletion, and keeps today’s ended fast on the dashboard', async () => {
    const start: Schemas['HealthFastingCreate'] = {
      fast_start_time: '2026-12-14T03:00:00.000Z',
      fasting_type: '16:8',
      target_duration_seconds: 57600,
      notes: 'first',
    }
    const fast = await read<Fast>(request('fasting', 'POST', start), 201, 1)
    expect(fast).toMatchObject({
      ...start,
      user_id: LOCAL_USER_ID,
      status: 'in_progress',
      source: 'manual',
      fast_end_time: null,
      actual_duration_seconds: null,
    })
    expect(await read(request('fasting/active'), 200, 1)).toEqual(fast)
    const beforeConflict = engine.db.getCurrentSyncSeq()
    expect(await read(request('fasting', 'POST', start), 409)).toMatchObject({
      type: 'urn:velotrace:error:conflict',
      detail: 'An active fasting session already exists',
    })
    expect(engine.db.getCurrentSyncSeq()).toBe(beforeConflict)
    expect(await read(request('stats/daily'))).toMatchObject({
      fasting: {
        fast_start_time: start.fast_start_time,
        status: 'in_progress',
        actual_duration_seconds: null,
      },
    })
    const path = `fasting/${fast.id}`
    expect((await request(path, 'PATCH', { notes: 'stale' }, 9)).status).toBe(412)
    const edit = {
      fast_start_time: '2026-12-14T04:00:00.000Z',
      fasting_type: 'custom',
      target_duration_seconds: 60000,
      notes: null,
    }
    expect(await read(request(path, 'PATCH', edit, 1), 200, 2)).toMatchObject({
      ...edit,
      version: 2,
    })
    const complete = { fast_end_time: '2026-12-14T20:00:00.600Z', status: 'completed' }
    expect((await request(path + '/complete', 'POST', complete, 1)).status).toBe(412)
    expect((await request(path + '/complete', 'POST', { status: 'completed' }, 2)).status).toBe(422)
    const done = await read<Fast>(request(path + '/complete', 'POST', complete, 2), 200, 3)
    expect(done).toMatchObject({ ...edit, ...complete, actual_duration_seconds: 57601, version: 3 })
    expect(await read(request('fasting/active'))).toBeNull()
    expect(await read(request('stats/daily'))).toMatchObject({
      fasting: {
        fast_start_time: edit.fast_start_time,
        status: 'completed',
        actual_duration_seconds: 57601,
      },
    })
    const corrected = await read<Fast>(
      request(path, 'PATCH', { fast_end_time: now, status: 'broken' }, 3),
      200,
      4,
    )
    expect(corrected).toMatchObject({ actual_duration_seconds: 86400, status: 'broken' })
    expect(await read(request('fasting'))).toEqual({ total: 1, items: [corrected] })
    expect((await request(path, 'DELETE', undefined, 3)).status).toBe(412)
    expect((await request(path, 'DELETE', undefined, 4)).status).toBe(204)
    expect(await read(request('stats/daily'))).toMatchObject({ fasting: null })
    expect(await engine.db.queryOne('SELECT * FROM sync_tombstones')).toMatchObject({
      entity_type: 'health_fasting',
      entity_id: fast.id,
    })
  })

  it('counts completed durations and distinct local start dates, retaining a streak through yesterday', async () => {
    expect(await read(request('fasting/stats'))).toEqual({
      total_fasts: 0,
      total_fasting_seconds: 0,
      avg_duration_seconds: null,
      current_streak: 0,
      longest_streak: 0,
      completion_rate: 0,
    })
    async function record(start: string, seconds: number, status: Schemas['FastingStatus']) {
      const fast = await read<Fast>(request('fasting', 'POST', { fast_start_time: start }), 201, 1)
      await read(
        request(
          `fasting/${fast.id}/complete`,
          'POST',
          {
            fast_end_time: new Date(Date.parse(start) + seconds * 1000).toISOString(),
            status,
          },
          1,
        ),
        200,
        2,
      )
      return fast.id
    }
    await record('2026-12-07T22:00:00Z', 10, 'completed')
    await record('2026-12-08T02:00:00Z', 11, 'completed') // still Dec 7
    await record('2026-12-08T08:00:00Z', 12, 'completed')
    await record('2026-12-09T08:00:00Z', 13, 'completed')
    await record('2026-12-10T12:00:00Z', 100, 'broken')
    await record('2026-12-11T12:00:00Z', 200, 'cancelled')
    const previous = await record('2026-12-13T04:00:00Z', 14, 'completed')
    await record('2026-12-14T04:00:00Z', 15, 'completed')
    expect(
      await read(request('fasting?interval=last_7_days&page_number=2&num_records=1')),
    ).toMatchObject({
      total: 6,
      items: [{ id: previous }],
    })
    expect(await read(request('fasting/stats'))).toEqual({
      total_fasts: 6,
      total_fasting_seconds: 75,
      avg_duration_seconds: 12,
      current_streak: 2,
      longest_streak: 3,
      completion_rate: 75, // Six completed out of all eight starts, including the cancelled fast.
    })
    expect(await read(request('stats/daily'))).toMatchObject({ fasting: null })
    await read(request('fasting', 'POST', { fast_start_time: now }), 201, 1)
    expect(await read(request('fasting/stats'))).toMatchObject({ completion_rate: 66.7 })
    vi.setSystemTime(new Date('2026-12-15T08:00:00Z'))
    expect(await read(request('fasting/stats'))).toMatchObject({
      current_streak: 0,
      longest_streak: 3,
    })
  })
})
