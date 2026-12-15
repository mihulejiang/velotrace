import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Schemas } from '@/types'

import { LocalDatabase, LOCAL_USER_ID } from '../db/database'
import { addDaysIsoDate } from '../handlers/httpHelpers'
import { LocalApiEngine } from '../router'
import { NodeSqliteDriver } from './nodeSqliteDriver'

const now = '2025-01-04T03:00:00Z' // January 3 in Los Angeles.
const lists = ['weight', 'sleep', 'steps', 'water', 'poop', 'fasting']
const charts = ['weight', 'steps', 'water', 'sleep', 'poop', 'sleep/chart/resting-heart-rate']
let driver: NodeSqliteDriver
let engine: LocalApiEngine

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  driver = new NodeSqliteDriver()
  const db = new LocalDatabase(driver)
  await db.init()
  await db.execute('UPDATE user_profile SET timezone = ? WHERE id = ?', [
    'America/Los_Angeles',
    LOCAL_USER_ID,
  ])
  engine = new LocalApiEngine(db)
})

afterEach(() => {
  vi.useRealTimers()
  driver.cleanup()
})

function seed(dates: string[]) {
  return engine.db.executeBatch(
    dates.flatMap((date, i) => {
      const instant = addDaysIsoDate(date, 1) + 'T00:30:00Z'
      const common = [date, LOCAL_USER_ID, now, '{}']
      function insert(table: string, columns: string, ...fields: (string | number | null)[]) {
        const params = [...common, ...fields]
        return {
          sql: `INSERT INTO health_${table} (id, user_id, updated_at, field_clocks_json, ${columns})
              VALUES (${params.map(() => '?').join(', ')})`,
          params,
        }
      }
      return [
        insert('weight', 'date, weight_kg', date, i + 60),
        insert('water', 'date, amount_ml', date, i + 1000),
        insert('steps', 'date, steps', date, i + 5000),
        insert('sleep', 'date, total_sleep_seconds, resting_heart_rate', date, i + 24000, i + 50),
        insert('poop', 'date_time', instant),
        insert('fasting', 'fast_start_time, status', instant, 'cancelled'),
      ]
    }),
  )
}

async function get(path: string, status = 200) {
  const response = await engine.handleRequest(
    new Request('http://local.velotrace/api/v1/health/' + path),
  )
  expect(response.status).toBe(status)
  return response.json()
}

function chartPath(path: string) {
  return path.includes('/chart') ? path : path + '/chart'
}

function chart(path: string, params = ''): Promise<Schemas['HealthChartSeries']> {
  return get(chartPath(path) + params)
}

const days = ['2024-12-26', '2024-12-27', '2025-01-03', '2025-01-04']

it.each([...lists, ...charts.map(chartPath)])(
  'validates the explicit date range for %s',
  async (path) => {
    for (const query of [
      'start_date=2025-1-01',
      'end_date=2025-02-29',
      'start_date=1899-12-31',
      'end_date=1899-12-31',
      'start_date=9999-01-01',
      'end_date=9999-01-01',
    ]) {
      expect(await get(path + '?' + query, 422)).toMatchObject({
        type: 'urn:velotrace:error:validation-failed',
        detail: 'Invalid date',
      })
    }
    for (const date of ['1900-01-01', '2024-02-29', '9998-12-31']) {
      await get(path + '?start_date=' + date + '&end_date=' + date, 200)
    }
    expect(await get(path + '?start_date=2025-01-04&end_date=2025-01-03', 422)).toMatchObject({
      type: 'urn:velotrace:error:validation-failed',
      detail: 'end_date must not be before start_date',
    })
  },
)

it.each(lists)(
  'uses both inclusive bounds instead of the interval before paging %s',
  async (path) => {
    await seed(days)
    expect(await get(path)).toMatchObject({ total: 4 })
    expect(await get(path + '?interval=last_7_days')).toMatchObject({ total: 3 })
    expect(await get(path + '?interval=last_7_days&end_date=2024-12-26')).toMatchObject({
      total: 1,
      items: [{ id: '2024-12-26' }],
    })
    expect(await get(path + '?start_date=2025-01-03')).toMatchObject({ total: 2 })
    expect(
      await get(path + '?start_date=2024-12-26&end_date=2024-12-27&num_records=1&page_number=2'),
    ).toMatchObject({
      total: 2,
      items: [{ id: '2024-12-26' }],
    })
  },
)

it.each(charts)(
  'defaults the %s chart to today minus seven days, with no implicit upper bound',
  async (path) => {
    await seed(days)
    expect((await chart(path)).points.map((point) => point.date)).toEqual(days.slice(1))
    const explicit = await chart(path, '?interval=last_7_days&end_date=2024-12-26')
    expect(explicit.points.map((point) => point.date)).toEqual(days.slice(0, 1))
  },
)

it.each([
  ['last_30_days', '2024-12-04'],
  ['last_90_days', '2024-10-05'],
  ['last_year', '2024-01-04'],
])('includes the full lookback from the local day for %s', async (interval, startDate) => {
  await seed([addDaysIsoDate(startDate, -1), startDate, '2025-01-03'])
  const { points } = await chart('steps', '?interval=' + interval)
  expect(points.map((point) => point.date)).toEqual([startDate, '2025-01-03'])
})

it('coarsens only above 366 nonempty days and averages measurements but computes daily event rates', async () => {
  await seed(Array.from({ length: 367 }, (_, i) => addDaysIsoDate('2024-01-03', i)))
  await engine.db.execute('UPDATE health_sleep SET resting_heart_rate = NULL WHERE date = ?', [
    '2024-01-03',
  ])
  const range = '?start_date=2024-01-03&end_date=2025-01-03'
  expect((await chart('sleep/chart/resting-heart-rate', range)).bucket).toBe('day')
  expect(await get('sleep' + range + '&has_resting_heart_rate=false')).toMatchObject({
    total: 1,
    items: [{ date: '2024-01-03' }],
  })
  for (const [path, first] of [
    ['weight', 62],
    ['water', 1002],
    ['steps', 5002],
    ['sleep', 24002],
  ] as const) {
    const series = await chart(path, range)
    expect(series.bucket).toBe('week')
    expect(series.points.slice(0, 2)).toEqual([
      { date: '2024-01-03', value: first },
      { date: '2024-01-08', value: first + 6 },
    ])
  }
  const events = await chart('poop', '?interval=all_time')
  expect(events.bucket).toBe('week')
  expect(events.points[0]).toEqual({ date: '2024-01-03', value: 1 })
  expect(events.points.at(-1)).toEqual({ date: '2024-12-30', value: 1 })
})

it('counts Wednesday through Sunday as five days for a daily event series starting midweek', async () => {
  vi.setSystemTime(new Date('2026-01-03T03:00:00Z'))
  await seed(Array.from({ length: 367 }, (_, i) => addDaysIsoDate('2025-01-01', i)))
  const series = await chart('poop', '?start_date=2025-01-01&end_date=2026-01-02')
  expect(series.bucket).toBe('week')
  expect(series.points[0]).toEqual({ date: '2025-01-01', value: 1 })
  expect(series.points[1]).toEqual({ date: '2025-01-06', value: 1 })
  expect(series.points.at(-1)).toEqual({ date: '2025-12-29', value: 1 })
})

it('coarsens 367 occupied weeks to months and respects the explicit end of a partial month', async () => {
  await seed(Array.from({ length: 367 }, (_, i) => addDaysIsoDate('2016-01-04', 7 * i)))
  const series = await chart('poop', '?end_date=2023-01-11')
  expect(series.bucket).toBe('month')
  expect(series.points[0]).toEqual({ date: '2016-01-04', value: 0.14 })
  expect(series.points.at(-1)).toEqual({ date: '2023-01-01', value: 0.18 })
  const bounded = await chart('poop', '?start_date=2016-01-02&end_date=2023-01-11')
  expect(bounded.points[0]).toEqual({ date: '2016-01-02', value: 0.13 })
})
