/**
 * Calendar period math for the summary view. Every function works on date-only
 * strings (`YYYY-MM-DD`) or month strings (`YYYY-MM`) and computes purely
 * calendrical results in UTC, so the output never drifts with the viewer's
 * timezone (the classic `new Date('YYYY-MM-DD')` off-by-one trap).
 *
 * Period ranges return an **inclusive** end date to match the activities list
 * endpoint, whose date filter is `date(start_time) BETWEEN start AND end`
 * inclusive on both bounds. Week boundaries use the viewer's configured first
 * day of the week.
 */

import type { SummaryViewType } from '@/features/summary/types'
import type { Schemas } from '@/types'

import {
  parseIsoDate,
  shiftWeeks,
  todayIsoDate,
  toIsoDate,
  weekEnd,
  weekStart,
} from '@/utils/datetime'

export { shiftWeeks, weekEnd, weekStart }

/** An inclusive `[startDate, endDate]` range as `YYYY-MM-DD` strings. */
export interface PeriodRange {
  /** Inclusive first day of the period. */
  startDate: string
  /** Inclusive last day of the period. */
  endDate: string
}

/** Parses a `YYYY-MM` string into its numeric year and 1-based month. */
function parseMonth(month: string): { year: number; month: number } {
  const parts = month.split('-')
  return { year: Number(parts[0]), month: Number(parts[1] ?? 1) }
}

/** Today's date as `YYYY-MM-DD` (the default week anchor). */
export function currentWeekAnchor(): string {
  return todayIsoDate()
}

/** The current month as `YYYY-MM` (the default month anchor). */
export function currentMonth(): string {
  return todayIsoDate().slice(0, 7)
}

/** The current calendar year (the default year anchor). */
export function currentYear(): number {
  return Number(todayIsoDate().slice(0, 4))
}

/**
 * The first day of the given month.
 *
 * @param month - The target month as `YYYY-MM`.
 * @returns The first day as `YYYY-MM-DD`.
 */
export function monthStart(month: string): string {
  const { year, month: monthNumber } = parseMonth(month)
  return `${year}-${String(monthNumber).padStart(2, '0')}-01`
}

/**
 * The last day of the given month (inclusive).
 *
 * @param month - The target month as `YYYY-MM`.
 * @returns The last day as `YYYY-MM-DD`.
 */
export function monthEnd(month: string): string {
  const { year, month: monthNumber } = parseMonth(month)
  // Day 0 of the next month rolls back to the last day of this month.
  return toIsoDate(new Date(Date.UTC(year, monthNumber, 0)))
}

/**
 * Shifts a month by whole months, rolling over years as needed.
 *
 * @param month - The `YYYY-MM` anchor month.
 * @param delta - Number of months to add (negative to subtract).
 * @returns The shifted month as `YYYY-MM`.
 */
export function shiftMonths(month: string, delta: number): string {
  const { year, month: monthNumber } = parseMonth(month)
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + delta, 1))
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`
}

/**
 * The inclusive date range spanning a calendar year.
 *
 * @param year - The target calendar year.
 * @returns The `Jan 1 … Dec 31` range as `YYYY-MM-DD` strings.
 */
export function yearRange(year: number): PeriodRange {
  return { startDate: `${year}-01-01`, endDate: `${year}-12-31` }
}

/**
 * Resolve an API breakdown bucket to the local dates it counts. Monthly rows
 * can skip empty weeks, and the first and last weeks may be partial.
 * @param viewType - Granularity of the parent period.
 * @param periodStart - First day of the parent period.
 * @param bucket - Weekday (Monday = 0), week number, month number, or year.
 * @param firstDayOfWeek - Rider's configured week boundary.
 * @returns Inclusive dates within the parent period.
 */
export function bucketRange(
  viewType: SummaryViewType,
  periodStart: string,
  bucket: number,
  firstDayOfWeek: Schemas['WeekDay'],
): PeriodRange {
  if (viewType === 'lifetime') return yearRange(bucket)
  if (viewType === 'year') {
    const month = periodStart.slice(0, 5) + String(bucket).padStart(2, '0')
    return { startDate: monthStart(month), endDate: monthEnd(month) }
  }
  if (viewType === 'month') {
    const start = shiftWeeks(weekStart(periodStart, firstDayOfWeek), bucket - 1)
    const end = weekEnd(start, firstDayOfWeek)
    const last = monthEnd(periodStart.slice(0, 7))
    return {
      startDate: start < periodStart ? periodStart : start,
      endDate: end > last ? last : end,
    }
  }
  const day = parseIsoDate(periodStart)
  const weekday = (day.getUTCDay() + 6) % 7
  day.setUTCDate(day.getUTCDate() + ((bucket - weekday + 7) % 7))
  const iso = toIsoDate(day)
  return { startDate: iso, endDate: iso }
}

/**
 * Formats a date-only string as a localized medium date, pinned to UTC so the
 * day never shifts with the viewer's timezone.
 *
 * @param iso - The `YYYY-MM-DD` date.
 * @param locale - BCP-47 locale tag.
 * @returns The localized medium-style date (e.g. "Jun 15, 2026").
 */
export function formatPeriodDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    parseIsoDate(iso),
  )
}

/**
 * Formats a date-only string as a localized "month year" label, pinned to UTC.
 *
 * @param iso - Any `YYYY-MM-DD` date within the target month.
 * @param locale - BCP-47 locale tag.
 * @returns The localized label (e.g. "June 2026").
 */
export function monthLabel(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parseIsoDate(iso))
}

/**
 * The localized full weekday name for a Monday-based day index.
 *
 * @param dayIndex - `0` = Monday … `6` = Sunday.
 * @param locale - BCP-47 locale tag.
 * @returns The localized weekday name (e.g. "Monday").
 */
export function weekdayLabel(
  dayIndex: number,
  locale: string,
  width: 'long' | 'short' = 'long',
): string {
  // 2024-01-01 is a Monday; add the index to land on the right weekday.
  const date = new Date(Date.UTC(2024, 0, 1 + dayIndex))
  return new Intl.DateTimeFormat(locale, { weekday: width, timeZone: 'UTC' }).format(date)
}

/**
 * The localized full month name for a 1-based month number.
 *
 * @param monthNumber - `1` = January … `12` = December.
 * @param locale - BCP-47 locale tag.
 * @returns The localized month name (e.g. "January").
 */
export function monthNameLabel(
  monthNumber: number,
  locale: string,
  width: 'long' | 'short' = 'long',
): string {
  const date = new Date(Date.UTC(2024, monthNumber - 1, 1))
  return new Intl.DateTimeFormat(locale, { month: width, timeZone: 'UTC' }).format(date)
}

/**
 * The label of a breakdown bucket: a weekday (week view), a week of the month
 * (month view), a month (year view) or a year (lifetime view).
 *
 * @param viewType - The summary period granularity.
 * @param bucket - The row's bucket (see `SummaryBreakdownRow`).
 * @param locale - BCP-47 locale tag.
 * @param weekLabel - Localized "week N" label, for the month view.
 * @param width - Long or short weekday and month names.
 * @returns The label.
 */
export function bucketLabel(
  viewType: SummaryViewType,
  bucket: number,
  locale: string,
  weekLabel: (n: number) => string,
  width: 'long' | 'short' = 'long',
): string {
  switch (viewType) {
    case 'week':
      return weekdayLabel(bucket, locale, width)
    case 'month':
      return weekLabel(bucket)
    case 'year':
      return monthNameLabel(bucket, locale, width)
    case 'lifetime':
      return String(bucket)
  }
}
