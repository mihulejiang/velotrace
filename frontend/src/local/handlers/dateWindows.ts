import type { Schemas } from '@/types'

import { roundHalfEven } from '../compute/metrics'
import { addDaysIsoDate, problemResponse, startOfWeekIso } from './httpHelpers'

const MAX_TRAINING_LOAD_DAYS = 2 * 366

export function validWindowDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '9998-12-31') {
    return false
  }
  // Date.parse can silently carry invalid days (such as February 30) into the next month.
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

/** Check only explicit bounds before applying a route's defaults. */
function requestedDateRange(search: URLSearchParams) {
  const startDate = search.get('start_date')
  const endDate = search.get('end_date')
  for (const date of [startDate, endDate]) {
    if (date !== null && !validWindowDate(date)) {
      return problemResponse(422, 'validation-failed', 'Invalid date')
    }
  }
  if (startDate !== null && endDate !== null && startDate > endDate) {
    return problemResponse(422, 'validation-failed', 'end_date must not be before start_date')
  }
  return { startDate, endDate }
}

/** Performance charts require a complete week, month or year range. */
export function performanceWindow(search: URLSearchParams) {
  const requested = requestedDateRange(search)
  if (requested instanceof Response) return requested
  const { startDate, endDate } = requested
  if (!startDate || !endDate) {
    return problemResponse(422, 'validation-failed', 'start_date and end_date are required')
  }
  if ((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 >= 366) {
    return problemResponse(400, 'invalid-input', 'The window may span at most 366 days')
  }
  return { startDate, endDate }
}

/** Resolves the inclusive training chart window before reading or computing any loads. */
export function trainingLoadWindow(
  search: URLSearchParams,
  today: string,
): { startDate: string; endDate: string } | Response {
  const requested = requestedDateRange(search)
  if (requested instanceof Response) return requested
  const endDate = requested.endDate ?? today
  const startDate = requested.startDate ?? addDaysIsoDate(endDate, -89)
  const days = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1
  if (days > MAX_TRAINING_LOAD_DAYS) {
    return problemResponse(
      400,
      'invalid-input',
      `The window may span at most ${MAX_TRAINING_LOAD_DAYS} days`,
    )
  }
  return { startDate, endDate }
}

/** First local day included by the requested health history interval. */
export function healthIntervalCutoff(interval: string | null, today: string): string | null {
  switch (interval) {
    case 'last_7_days':
      return addDaysIsoDate(today, -7)
    case 'last_30_days':
      return addDaysIsoDate(today, -30)
    case 'last_90_days':
      return addDaysIsoDate(today, -90)
    case 'last_year':
      return addDaysIsoDate(today, -365)
    case 'all_time':
    default:
      return null
  }
}

interface HealthWindow {
  startDate: string | null
  endDate: string | null
  today: string
  includes: (date: string) => boolean
}

/** Either explicit bound replaces the whole rolling interval, including the chart default. */
export function healthWindow(
  search: URLSearchParams,
  today: string,
  kind: 'list' | 'chart',
): HealthWindow | Response {
  const requested = requestedDateRange(search)
  if (requested instanceof Response) return requested
  let startDate = requested.startDate
  const endDate = requested.endDate
  if (!startDate && !endDate) {
    const interval = search.get('interval') ?? (kind === 'chart' ? 'last_7_days' : null)
    startDate = healthIntervalCutoff(interval, today)
  }
  return {
    startDate,
    endDate,
    today,
    includes: (date) => (!startDate || date >= startDate) && (!endDate || date <= endDate),
  }
}

const MAX_CHART_POINTS = 366

function bucketDays(
  naturalStart: string,
  label: string,
  bucket: Schemas['ChartBucket'],
  endDate: string,
): number {
  if (bucket === 'day') return 1
  const naturalEnd = new Date(naturalStart)
  if (bucket === 'week') naturalEnd.setUTCDate(naturalEnd.getUTCDate() + 6)
  else naturalEnd.setUTCMonth(naturalEnd.getUTCMonth() + 1, 0)
  const end = Math.min(naturalEnd.getTime(), Date.parse(endDate))
  return Math.max(1, (end - Date.parse(label)) / 86_400_000 + 1)
}

function bucketStart(date: string, bucket: Schemas['ChartBucket']) {
  if (bucket === 'week') return startOfWeekIso(date, 'monday')
  if (bucket === 'month') return date.slice(0, 7) + '-01'
  return date
}

/** Match the server's finest bucket with at most 366 populated points, or months for longer histories. */
export function healthChart(
  rows: { date: string; value: number | null }[],
  window: HealthWindow,
  metric: 'mean' | 'daily-rate',
): Schemas['HealthChartSeries'] {
  const points = rows
    .filter(
      (row): row is Schemas['HealthChartPoint'] => row.value !== null && window.includes(row.date),
    )
    .sort((a, b) => a.date.localeCompare(b.date))
  const since = window.startDate ?? (metric === 'daily-rate' ? points[0]?.date : null)
  const until = window.endDate && window.endDate < window.today ? window.endDate : window.today
  const sums = new Map<string, { sum: number; count: number }>()
  let bucket: Schemas['ChartBucket'] = 'day'
  for (const span of ['day', 'week', 'month'] as const) {
    bucket = span
    sums.clear()
    for (const { date, value } of points) {
      const naturalStart = bucketStart(date, bucket)
      const group = sums.get(naturalStart) ?? { sum: 0, count: 0 }
      group.sum += value
      group.count++
      sums.set(naturalStart, group)
    }
    if (sums.size <= MAX_CHART_POINTS) break
  }
  return {
    bucket,
    points: Array.from(sums, ([naturalStart, { sum, count }]) => {
      const label = since && naturalStart < since ? since : naturalStart
      const value =
        metric === 'mean'
          ? sum / count
          : roundHalfEven((sum / bucketDays(naturalStart, label, bucket, until)) * 100) / 100
      return { date: label, value }
    }),
  }
}
