import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Schemas } from '@/types'
import { LOCAL_USER_ID, LocalDatabase } from '@/local/db/database'
import { type LocalSqlDriver, MemoryLocalSqlDriver } from '@/local/db/driver'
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

async function openLegacyDatabase(driver: LocalSqlDriver, schemaVersion: number) {
  await driver.open()
  for (const { version, statements } of LOCAL_MIGRATIONS.slice(0, schemaVersion)) {
    await driver.executeBatch(statements.map((sql) => ({ sql })))
    await driver.execute('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
      version,
      now,
    ])
  }
}

it('migrates an existing v1 database without losing its records and persists both new tables', async () => {
  const driver = new NodeSqliteDriver()
  try {
    await openLegacyDatabase(driver, 1)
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
    expect(LOCAL_SCHEMA_VERSION).toBe(5)
    expect(await reopened.query('SELECT version FROM schema_migrations ORDER BY version')).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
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

it('adds the workout tables to a v4 database and keeps exercise titles unique across reopens', async () => {
  const driver = new NodeSqliteDriver()
  try {
    await openLegacyDatabase(driver, 4)
    const db = new LocalDatabase(driver)
    await db.init()
    const insert =
      'INSERT INTO activity_exercise_titles (exercise_category, exercise_name, wkt_step_name) VALUES (?, ?, ?)'
    await db.execute(insert, [1, 2, 'Bench'])
    await expect(db.execute(insert, [1, 2, 'Other'])).rejects.toThrow(/UNIQUE/)
    driver.close()
    const reopened = new LocalDatabase(driver)
    await reopened.init()
    expect(await reopened.query('SELECT id, wkt_step_name FROM activity_exercise_titles')).toEqual([
      { id: 1, wkt_step_name: 'Bench' },
    ])
    expect(await reopened.query('SELECT * FROM activity_sets')).toEqual([])
    expect(await reopened.query('SELECT * FROM activity_workout_steps')).toEqual([])
  } finally {
    driver.cleanup()
  }
})

it.each(['sqlite', 'memory'])(
  'adds sleep metrics to populated v2 rows without losing stages (%s)',
  async (type) => {
    const driver = type === 'sqlite' ? new NodeSqliteDriver() : new MemoryLocalSqlDriver()
    try {
      await openLegacyDatabase(driver, 2)
      const stages = JSON.stringify([{ stage_type: 'rem', duration_seconds: 150 }])
      await driver.execute(
        'INSERT INTO health_sleep (id, user_id, date, sleep_stages_json, updated_at, field_clocks_json) VALUES (?, ?, ?, ?, ?, ?)',
        ['old', LOCAL_USER_ID, '2026-12-14', stages, now, '{}'],
      )
      const db = new LocalDatabase(driver)
      await db.init()
      expect(await db.queryOne('SELECT * FROM health_sleep')).toMatchObject({
        id: 'old',
        sleep_stages_json: stages,
        sleep_extra_json: null,
      })
    } finally {
      if (driver instanceof NodeSqliteDriver) driver.cleanup()
    }
  },
)

it.each(['sqlite', 'memory'])(
  'migrates populated v3 weight records with nullable body composition (%s)',
  async (type) => {
    const driver = type === 'sqlite' ? new NodeSqliteDriver() : new MemoryLocalSqlDriver()
    try {
      await openLegacyDatabase(driver, 3)
      await driver.execute(
        'INSERT INTO health_weight (id, user_id, date, weight_kg, updated_at, field_clocks_json) VALUES (?, ?, ?, ?, ?, ?)',
        ['old', LOCAL_USER_ID, '2026-12-14', 68.5, now, '{}'],
      )
      const db = new LocalDatabase(driver)
      await db.init()
      expect(await db.queryOne('SELECT * FROM health_weight')).toMatchObject({
        id: 'old',
        weight_kg: 68.5,
        physique_rating: null,
        visceral_fat: null,
        metabolic_age: null,
      })
    } finally {
      if (driver instanceof NodeSqliteDriver) driver.cleanup()
    }
  },
)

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

  it.each([
    ['weight', 'A weight', { weight_kg: 72 }],
    ['sleep', 'A sleep record', { total_sleep_seconds: 28800 }],
    ['steps', 'A steps record', { steps: 1234 }],
    ['water', 'A water intake', { amount_ml: 250 }],
  ] as const)(
    'checks %s against the profile day on create and edit',
    async (path, label, fields) => {
      const created = await read<{ id: string }>(request(path, 'POST', fields), 201, 1)
      expect(created).toMatchObject({ date: '2026-12-14' })
      const currentPage = await read(request(path))
      const before = engine.db.getCurrentSyncSeq()
      const future = { ...fields, date: '2026-12-15' }
      const expected = {
        type: 'urn:velotrace:error:invalid-input',
        detail: label + ' cannot be dated in the future',
      }
      expect(await read(request(path, 'POST', future), 400)).toMatchObject(expected)
      expect(await read(request(path + '/' + created.id, 'PATCH', future, 1), 400)).toMatchObject(
        expected,
      )
      expect(engine.db.getCurrentSyncSeq()).toBe(before)
      expect(await read(request(path))).toEqual(currentPage)
    },
  )

  it.each([
    ['poop', 'A bowel movement', 'date_time'],
    ['fasting', 'A fasting session', 'fast_start_time'],
  ] as const)(
    'allows %s later today but rejects local midnight on create and edit',
    async (path, label, field) => {
      const today = { [field]: '2026-12-15T07:59:59Z' }
      const future = { [field]: '2026-12-15T08:00:00Z' }
      const expected = {
        type: 'urn:velotrace:error:invalid-input',
        detail: label + ' cannot be dated in the future',
      }
      expect(await read(request(path, 'POST', future), 400)).toMatchObject(expected)
      const created = await read<{ id: string }>(request(path, 'POST', today), 201, 1)
      const before = engine.db.getCurrentSyncSeq()
      const url = path + '/' + created.id
      expect(await read(request(url, 'PATCH', future, 1), 400)).toMatchObject(expected)
      expect(engine.db.getCurrentSyncSeq()).toBe(before)
      expect(await read(request(url), 200, 1)).toEqual(created)
    },
  )

  it('checks the fast end day on creation, patch and completion', async () => {
    const end = { status: 'completed', fast_end_time: '2026-12-15T08:00:00Z' }
    const start = { fast_start_time: now }
    const expected = {
      type: 'urn:velotrace:error:invalid-input',
      detail: 'A fasting session cannot be dated in the future',
    }
    expect(await read(request('fasting', 'POST', { ...start, ...end }), 400)).toMatchObject(
      expected,
    )
    const fast = await read<Fast>(request('fasting', 'POST', start), 201, 1)
    const before = engine.db.getCurrentSyncSeq()
    const path = 'fasting/' + fast.id
    expect(await read(request(path, 'PATCH', end, 1), 400)).toMatchObject(expected)
    expect(await read(request(path + '/complete', 'POST', end, 1), 400)).toMatchObject(expected)
    expect(engine.db.getCurrentSyncSeq()).toBe(before)
    expect(await read(request('fasting/active'), 200, 1)).toEqual(fast)
  })

  it('round-trips weight composition, retaining omitted fields and clearing explicit nulls', async () => {
    const input: Schemas['HealthWeightCreate'] = {
      weight_kg: 61.5,
      physique_rating: 0,
      visceral_fat: 12.5,
      metabolic_age: 120,
    }
    const created = await read<Schemas['HealthWeightRead']>(
      request('weight', 'POST', input),
      201,
      1,
    )
    expect(created).toMatchObject(input)
    const path = 'weight/' + created.id
    const patch = { physique_rating: 7, metabolic_age: null }
    const edited = await read(request(path, 'PATCH', patch, 1), 200, 2)
    expect(edited).toMatchObject({ ...input, ...patch })
    expect(await read(request(path), 200, 2)).toEqual(edited)
    expect(await read(request('weight'))).toMatchObject({ total: 1, items: [edited] })
    const limits = { physique_rating: null, visceral_fat: 100, metabolic_age: 0 }
    expect(await read(request(path, 'PATCH', limits, 2), 200, 3)).toMatchObject(limits)
    expect((await request(path, 'DELETE', undefined, 3)).status).toBe(204)
    expect(await read(request('weight'))).toEqual({ total: 0, items: [] })
  })

  it('rejects invalid weight composition before creating or updating records', async () => {
    const created = await read<Schemas['HealthWeightRead']>(
      request('weight', 'POST', { weight_kg: 61.5, visceral_fat: 0 }),
      201,
      1,
    )
    const before = engine.db.getCurrentSyncSeq()
    for (const invalid of [
      { physique_rating: -1 },
      { physique_rating: 1.5 },
      { visceral_fat: -0.1 },
      { visceral_fat: 100.1 },
      { visceral_fat: '5' },
      { metabolic_age: -1 },
      { metabolic_age: 121 },
      { metabolic_age: 35.5 },
    ]) {
      const input = { weight_kg: 61.5, date: '2026-12-13', ...invalid }
      expect((await request('weight', 'POST', input)).status).toBe(422)
      expect((await request('weight/' + created.id, 'PATCH', invalid, 1)).status).toBe(422)
    }
    expect(engine.db.getCurrentSyncSeq()).toBe(before)
    expect(await read(request('weight'))).toMatchObject({ total: 1, items: [created] })
  })

  it('groups multiple movements by local day, then filters and pages newest first', async () => {
    expect(await read(request('stats/daily'))).toMatchObject({ poop: null, fasting: null })
    for (const date_time of [
      '2026-12-07T07:59:59Z', // Dec 6, just before the inclusive Dec 7 cutoff
      '2026-12-07T08:00:00Z',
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
        { date: '2026-12-07', value: 1 },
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

  it.each(['completed', 'broken'])(
    'requires an end on %s fasts, including partial edits',
    async (status) => {
      const start = { fast_start_time: now, status }
      const missingEnd = {
        type: 'urn:velotrace:error:invalid-input',
        detail: 'A completed or broken fasting session needs an end time',
      }
      for (const body of [start, { ...start, fast_end_time: null }]) {
        expect(await read(request('fasting', 'POST', body), 400)).toMatchObject(missingEnd)
      }
      const fast = await read<Fast>(
        request('fasting', 'POST', { ...start, fast_end_time: now }),
        201,
        1,
      )
      const path = 'fasting/' + fast.id
      expect(await read(request(path, 'PATCH', { fast_end_time: null }, 1), 400)).toMatchObject(
        missingEnd,
      )
      expect(await read(request(path), 200, 1)).toEqual(fast)
    },
  )

  it.each(['completed', 'broken', 'cancelled'])(
    'accepts equal timestamps on %s fasts and validates partial edits',
    async (status) => {
      const start = { fast_start_time: now, status }
      const invalid = { type: 'urn:velotrace:error:invalid-input' }
      const fast = await read<Fast>(
        request('fasting', 'POST', { ...start, fast_end_time: '2026-12-14T20:00:00-08:00' }),
        201,
        1,
      )
      expect(fast).toMatchObject({ ...start, fast_end_time: now, actual_duration_seconds: 0 })
      const path = 'fasting/' + fast.id
      for (const patch of [
        { status: 'in_progress' },
        { fast_start_time: '2026-12-15T04:00:00.001Z' },
      ]) {
        expect(await read(request(path, 'PATCH', patch, 1), 400)).toMatchObject(invalid)
      }
      expect(await read(request(path), 200, 1)).toEqual(fast)
    },
  )

  it('only counts cancelled fasts with an end time in overlap checks', async () => {
    const cancelled = {
      fast_start_time: '2026-12-15T03:00:00.000Z',
      fast_end_time: null,
      status: 'cancelled',
    }
    const fast = await read<Fast>(request('fasting', 'POST', cancelled), 201, 1)
    expect(fast).toMatchObject({ ...cancelled, actual_duration_seconds: null })
    const enclosing = {
      fast_start_time: '2026-12-15T02:00:00.000Z',
      fast_end_time: now,
      status: 'cancelled',
    }
    expect(await read(request('fasting', 'POST', enclosing), 201, 1)).toMatchObject({
      ...enclosing,
      actual_duration_seconds: 7200,
    })
    const path = 'fasting/' + fast.id
    expect(await read(request(path, 'PATCH', { fast_end_time: now }, 1), 409)).toMatchObject({
      type: 'urn:velotrace:error:conflict',
    })
  })

  it('validates fast timestamps separately from status and duration before writing', async () => {
    const start = { fast_start_time: now }
    const malformed = { type: 'urn:velotrace:error:validation-failed' }
    const invalid = { type: 'urn:velotrace:error:invalid-input' }
    const reversed = { fast_end_time: '2026-12-15T03:59:59.999Z', status: 'completed' }
    const badEnd = { fast_end_time: '2026-02-29T12:00:00Z' }
    expect(await read(request('fasting', 'POST', { ...start, ...badEnd }), 422)).toMatchObject(
      malformed,
    )
    for (const fields of [
      { ...start, ...reversed },
      { ...start, fast_end_time: now },
      { fast_start_time: '1950-01-01T00:00:00Z', fast_end_time: now, status: 'completed' },
    ]) {
      expect(await read(request('fasting', 'POST', fields), 400)).toMatchObject(invalid)
    }
    const fast = await read<Fast>(request('fasting', 'POST', start), 201, 1)
    const path = 'fasting/' + fast.id
    const before = engine.db.getCurrentSyncSeq()
    expect(await read(request(path, 'PATCH', { fast_end_time: now }, 1), 400)).toMatchObject(
      invalid,
    )
    expect(await read(request(path, 'PATCH', { status: 'broken' }, 1), 400)).toMatchObject(invalid)
    const cancel = { status: 'cancelled' }
    for (const body of [cancel, { ...cancel, fast_end_time: null }]) {
      expect(await read(request(path + '/complete', 'POST', body, 1), 422)).toMatchObject(malformed)
    }
    for (const [url, method] of [
      [path, 'PATCH'],
      [path + '/complete', 'POST'],
    ] as const) {
      expect(await read(request(url, method, badEnd, 1), 422)).toMatchObject(malformed)
      expect(await read(request(url, method, reversed, 1), 400)).toMatchObject(invalid)
    }
    expect(engine.db.getCurrentSyncSeq()).toBe(before)
    expect(await read(request(path), 200, 1)).toEqual(fast)
  })

  it('uses elapsed whole seconds at the database duration limit', async () => {
    const end = new Date(Date.parse(now) - 1).toISOString()
    const value = {
      fast_start_time: new Date(Date.parse(end) - 2147483647999).toISOString(),
      fast_end_time: end,
      status: 'completed',
    }
    const created = await read<Fast>(request('fasting', 'POST', value), 201, 1)
    expect(created.actual_duration_seconds).toBe(2147483647)
    const overflow = new Date(Date.parse(end) + 1).toISOString()
    expect(
      await read(request('fasting/' + created.id, 'PATCH', { fast_end_time: overflow }, 1), 400),
    ).toMatchObject({ type: 'urn:velotrace:error:invalid-input' })
  })

  it('serializes overlap checks, allows touching endpoints and excludes the edited fast', async () => {
    const first = {
      fast_start_time: '2026-12-14T00:00:00Z',
      fast_end_time: '2026-12-14T01:00:00Z',
      status: 'cancelled',
    }
    const creates = await Promise.all([
      request('fasting', 'POST', first),
      request('fasting', 'POST', first),
    ])
    expect(creates.map((r) => r.status).sort()).toEqual([201, 409])
    const conflict = { type: 'urn:velotrace:error:conflict' }
    const overlaps = { fast_start_time: '2026-12-13T16:59:59-08:00' }
    expect(await read(request('fasting', 'POST', overlaps), 409)).toMatchObject(conflict)
    const second = await read<Fast>(
      request('fasting', 'POST', {
        fast_start_time: first.fast_end_time,
        fast_end_time: '2026-12-14T02:00:00Z',
        status: 'completed',
      }),
      201,
      1,
    )
    const path = 'fasting/' + second.id
    expect(await read(request(path, 'PATCH', overlaps, 1), 409)).toMatchObject(conflict)
    await read(request(path, 'PATCH', { notes: 'edited' }, 1), 200, 2)
    const active = await read<Fast>(
      request('fasting', 'POST', { fast_start_time: second.fast_end_time }),
      201,
      1,
    )
    expect(await read(request(path, 'PATCH', { fast_end_time: now }, 2), 409)).toMatchObject(
      conflict,
    )
    // A legacy record can have been saved across the active interval.
    await engine.db.execute('UPDATE health_fasting SET fast_end_time = ? WHERE id = ?', [
      now,
      second.id,
    ])
    const complete = request(
      'fasting/' + active.id + '/complete',
      'POST',
      { fast_end_time: now },
      1,
    )
    expect(await read(complete, 409)).toMatchObject(conflict)
    const cancelled = { status: 'cancelled', fast_end_time: null }
    expect(await read(request(path, 'PATCH', cancelled, 2), 200, 3)).toMatchObject({
      ...cancelled,
      actual_duration_seconds: null,
    })
    await read(
      request('fasting/' + active.id + '/complete', 'POST', { fast_end_time: now }, 1),
      200,
      2,
    )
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
    expect(done).toMatchObject({ ...edit, ...complete, actual_duration_seconds: 57600, version: 3 })
    expect(await read(request('fasting/active'))).toBeNull()
    expect(await read(request('stats/daily'))).toMatchObject({
      fasting: {
        fast_start_time: edit.fast_start_time,
        status: 'completed',
        actual_duration_seconds: 57600,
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
      total: 8, // Both Dec 7 records are exactly seven calendar days old.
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
