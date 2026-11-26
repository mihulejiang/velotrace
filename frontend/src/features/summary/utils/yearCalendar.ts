import type { Schemas } from '@/types'
import type { Units } from '@/features/activities/utils/format'
import type { SummaryDailyRow } from '@/features/summary/types'

import { parseIsoDate, todayIsoDate, toIsoDate, weekEnd, weekStart } from '@/utils/datetime'

const MS_PER_DAY = 86_400_000

const WEEKDAY_MONDAY_INDEX: Record<Schemas['WeekDay'], number> = {
  monday: 0,
  tuesday: 1,
  wednesday: 2,
  thursday: 3,
  friday: 4,
  saturday: 5,
  sunday: 6,
}

/** Metric options selectable on the annual activity calendar grid. */
export type CalendarMetric = 'distance' | 'elevation' | 'duration' | 'count'

/** Metric options supported by cumulative curves. */
export type CumulativeMetric = CalendarMetric | 'calories'

/** Discrete cell intensity level (0 = no activity, 1..4 = quartile intensity). */
export type CalendarIntensity = 0 | 1 | 2 | 3 | 4

export interface CalendarCell {
  iso: string
  inYear: boolean
  day: number
  activityCount: number
  totalDistance: number
  totalDuration: number
  totalElevationGain: number
  totalCalories: number
  level: CalendarIntensity
}

export interface CalendarMonthLabel {
  /** 1-based month number (`1` = Jan … `12` = Dec). */
  month: number
  /** Zero-based week column index where the 1st of this month sits. */
  weekIndex: number
}

export interface YearCalendarGrid {
  weeks: CalendarCell[][]
  monthLabels: CalendarMonthLabel[]
  /** Seven Monday-based day indices (`0` = Monday … `6` = Sunday) matching row order. */
  weekdayIndices: number[]
  activeDays: number
  longestStreak: number
}

export interface CumulativePoint {
  date: string
  value: number
}

function pickMetricRaw(row: SummaryDailyRow, metric: CumulativeMetric): number {
  switch (metric) {
    case 'distance':
      return row.totalDistance
    case 'elevation':
      return row.totalElevationGain
    case 'duration':
      return row.totalDuration
    case 'calories':
      return row.totalCalories
    case 'count':
      return row.activityCount
  }
}

function convertMetricTotal(raw: number, metric: CumulativeMetric, units: Units): number {
  switch (metric) {
    case 'distance':
      return Number((raw / (units === 'imperial' ? 1609.34 : 1000)).toFixed(1))
    case 'elevation':
      return Math.round(units === 'imperial' ? raw * 3.28084 : raw)
    case 'duration':
      return Number((raw / 3600).toFixed(2))
    case 'calories':
      return Math.round(raw)
    case 'count':
      return Math.round(raw)
  }
}

function linearQuantile(sortedAsc: readonly number[], q: number): number {
  const pos = (sortedAsc.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const frac = pos - lo
  return sortedAsc[lo]! * (1 - frac) + sortedAsc[hi]! * frac
}

function intensityFor(
  row: SummaryDailyRow | undefined,
  metric: CalendarMetric,
  q25: number,
  q50: number,
  q75: number,
  allEqual: boolean,
): CalendarIntensity {
  if (!row || row.activityCount <= 0) return 0
  const val = pickMetricRaw(row, metric)
  if (val <= 0) return 1
  if (allEqual) return 4
  if (val <= q25) return 1
  if (val <= q50) return 2
  if (val <= q75) return 3
  return 4
}

/**
 * Builds the 52–54 week × 7 day contribution grid for a calendar year using
 * UTC calendar arithmetic so daylight saving transitions never skip or repeat a day.
 *
 * @param year - Target calendar year.
 * @param daily - Daily totals for active days in `year`.
 * @param metric - Metric driving cell intensity.
 * @param firstDayOfWeek - Viewer's configured first weekday.
 * @returns Grid columns, month label anchors, weekday row indices, active days, and longest streak.
 */
export function buildYearCalendarGrid(
  year: number,
  daily: readonly SummaryDailyRow[],
  metric: CalendarMetric,
  firstDayOfWeek: Schemas['WeekDay'],
): YearCalendarGrid {
  const jan1 = `${year}-01-01`
  const dec31 = `${year}-12-31`
  const startIso = weekStart(jan1, firstDayOfWeek)
  const endIso = weekEnd(dec31, firstDayOfWeek)

  const byDate = new Map<string, SummaryDailyRow>()
  for (const row of daily) {
    byDate.set(row.date, row)
  }

  const positiveValues: number[] = []
  for (const row of daily) {
    if (!row.date.startsWith(`${year}-`) || row.activityCount <= 0) continue
    const val = pickMetricRaw(row, metric)
    if (val > 0) positiveValues.push(val)
  }
  positiveValues.sort((a, b) => a - b)

  const allEqual =
    positiveValues.length > 0 && positiveValues[0] === positiveValues[positiveValues.length - 1]
  const q25 = positiveValues.length > 0 ? linearQuantile(positiveValues, 0.25) : 0
  const q50 = positiveValues.length > 0 ? linearQuantile(positiveValues, 0.5) : 0
  const q75 = positiveValues.length > 0 ? linearQuantile(positiveValues, 0.75) : 0

  const weeks: CalendarCell[][] = []
  const monthLabels: CalendarMonthLabel[] = []
  let currentWeek: CalendarCell[] = []

  let activeDays = 0
  let longestStreak = 0
  let currentStreak = 0

  const startMs = parseIsoDate(startIso).getTime()
  const endMs = parseIsoDate(endIso).getTime()

  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    const dt = new Date(ms)
    const iso = toIsoDate(dt)
    const inYear = dt.getUTCFullYear() === year
    const dayOfMonth = dt.getUTCDate()

    if (inYear && dayOfMonth === 1) {
      monthLabels.push({ month: dt.getUTCMonth() + 1, weekIndex: weeks.length })
    }

    const row = inYear ? byDate.get(iso) : undefined
    const activityCount = row?.activityCount ?? 0

    if (inYear) {
      if (activityCount > 0) {
        activeDays += 1
        currentStreak += 1
        if (currentStreak > longestStreak) longestStreak = currentStreak
      } else {
        currentStreak = 0
      }
    }

    currentWeek.push({
      iso,
      inYear,
      day: dayOfMonth,
      activityCount,
      totalDistance: row?.totalDistance ?? 0,
      totalDuration: row?.totalDuration ?? 0,
      totalElevationGain: row?.totalElevationGain ?? 0,
      totalCalories: row?.totalCalories ?? 0,
      level: inYear ? intensityFor(row, metric, q25, q50, q75, allEqual) : 0,
    })

    if (currentWeek.length === 7) {
      weeks.push(currentWeek)
      currentWeek = []
    }
  }

  const firstIdx = WEEKDAY_MONDAY_INDEX[firstDayOfWeek]
  const weekdayIndices = Array.from({ length: 7 }, (_, offset) => (firstIdx + offset) % 7)

  return { weeks, monthLabels, weekdayIndices, activeDays, longestStreak }
}

/**
 * Builds a continuous daily cumulative series from Jan 1 through Dec 31 (or
 * `todayIso` when `year` is the current year). Sums raw SI values before unit
 * conversion so rounding never drifts across days.
 *
 * @param year - Target calendar year.
 * @param daily - Daily totals for active days in `year`.
 * @param metric - Metric to accumulate.
 * @param units - Viewer's unit system.
 * @param todayIso - Reference local date (`YYYY-MM-DD`), injectable for tests.
 * @returns Chronological cumulative points.
 */
export function buildYearCumulativeSeries(
  year: number,
  daily: readonly SummaryDailyRow[],
  metric: CumulativeMetric,
  units: Units,
  todayIso: string = todayIsoDate(),
): CumulativePoint[] {
  const startIso = `${year}-01-01`
  const dec31Iso = `${year}-12-31`
  if (todayIso < startIso) return []
  const endIso = todayIso < dec31Iso ? todayIso : dec31Iso

  const byDate = new Map<string, SummaryDailyRow>()
  for (const row of daily) {
    byDate.set(row.date, row)
  }

  const startMs = parseIsoDate(startIso).getTime()
  const endMs = parseIsoDate(endIso).getTime()
  const out: CumulativePoint[] = []
  let runningRaw = 0

  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    const iso = toIsoDate(new Date(ms))
    const row = byDate.get(iso)
    if (row) {
      runningRaw += pickMetricRaw(row, metric)
    }
    out.push({
      date: iso,
      value: convertMetricTotal(runningRaw, metric, units),
    })
  }

  return out
}

/**
 * Accumulates an ordered sequence of period values into a running total.
 *
 * @param values - Period values in chronological order.
 * @returns Running sums rounded to 2 decimal places.
 */
export function accumulateValues(values: readonly number[]): number[] {
  let sum = 0
  return values.map((v) => {
    sum += v
    return Number(sum.toFixed(2))
  })
}
