/** Date windows the training charts ask for. */

import { parseIsoDate, todayIsoDate, toIsoDate } from '@/utils/datetime'

/**
 * First local date of a window of `days` days ending today.
 *
 * @param days - Window length in days, today included.
 * @param today - Today's local date, `YYYY-MM-DD`.
 * @returns The window's first date, `YYYY-MM-DD`.
 */
export function windowStart(days: number, today: string = todayIsoDate()): string {
  const date = parseIsoDate(today)
  date.setUTCDate(date.getUTCDate() - (days - 1))
  return toIsoDate(date)
}

/**
 * The days either side of the date a ride's start time is written in. Whatever offset that is, the ride's own
 * local date is within a day of it, so the window holds it.
 *
 * @param startTime - The ride's start, an ISO date-time.
 * @returns The first and last date of the window, `YYYY-MM-DD`.
 */
export function rideDateWindow(startTime: string): { startDate: string; endDate: string } {
  const date = parseIsoDate(startTime.slice(0, 10))
  date.setUTCDate(date.getUTCDate() - 1)
  const startDate = toIsoDate(date)
  date.setUTCDate(date.getUTCDate() + 2)
  return { startDate, endDate: toIsoDate(date) }
}
