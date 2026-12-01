/**
 * Derived figures for the summary dashboard: the context line under each headline
 * number, the trend chart's focus and insights, the period's bests and when the
 * rides start. Pure functions over the summary rows and the period's activities.
 */

import type { ActivitySummary as ActivityRecord } from '@/features/activities/types'
import type { SummaryBreakdownRow, SummaryTotals } from '@/features/summary/types'

/** Length of a marathon, in metres. */
export const MARATHON_M = 42_195
/** Height of Everest, in metres. */
export const EVEREST_M = 8_849

const DAY_MS = 86_400_000

/**
 * Days the period has run so far: from its first day to its last, or to today when
 * the period is still going. `null` without a start (the lifetime view).
 *
 * @param startDate - First day, `YYYY-MM-DD`.
 * @param endDate - Last day, `YYYY-MM-DD`.
 * @param today - Today, `YYYY-MM-DD`.
 * @returns Whole days, at least 1.
 */
export function elapsedDays(
  startDate: string | null,
  endDate: string | null,
  today: string,
): number | null {
  if (!startDate || !endDate) return null
  const end = endDate < today ? endDate : today
  if (end < startDate) return null
  const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / DAY_MS
  return Math.max(1, Math.round(days) + 1)
}

/**
 * The bucket the dashboard opens on: the last one with any distance, or the last
 * bucket when none has.
 *
 * @param rows - Breakdown rows in chronological order.
 * @returns An index into `rows`, or `-1` when there are none.
 */
export function defaultFocusIndex(rows: readonly SummaryBreakdownRow[]): number {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i]!.totalDistance > 0) return i
  }
  return rows.length - 1
}

export interface TrendInsights {
  /** Mean distance over the buckets that have any, in metres (0 when none). */
  averageM: number
  /** Index of the bucket with the most distance, or `-1`. */
  peak: number
  /** Index of the bucket with the least non-zero distance, or `-1`. */
  low: number
  /** Share of the period's distance in the peak bucket (0–1). */
  peakShare: number
}

/**
 * Average, peak and low of the distance per bucket, counting only buckets ridden.
 *
 * @param rows - Breakdown rows.
 * @returns The insights; indexes are `-1` when no bucket has distance.
 */
export function trendInsights(rows: readonly SummaryBreakdownRow[]): TrendInsights {
  let total = 0
  let count = 0
  let peak = -1
  let low = -1
  rows.forEach((r, i) => {
    if (r.totalDistance <= 0) return
    total += r.totalDistance
    count += 1
    if (peak < 0 || r.totalDistance > rows[peak]!.totalDistance) peak = i
    if (low < 0 || r.totalDistance < rows[low]!.totalDistance) low = i
  })
  return {
    averageM: count > 0 ? total / count : 0,
    peak,
    low,
    peakShare: peak >= 0 && total > 0 ? rows[peak]!.totalDistance / total : 0,
  }
}

/** Relative change from `before` to `now`, or `null` when `before` is not positive. */
export function relativeChange(now: number, before: number): number | null {
  return before > 0 ? (now - before) / before : null
}

/** Average speed over a set of totals in km/h, or `null` without time. */
export function averageSpeedKmh(totals: SummaryTotals): number | null {
  return totals.totalDuration > 0 ? (totals.totalDistance / totals.totalDuration) * 3.6 : null
}

export interface RideBests {
  longest: ActivityRecord | null
  fastest: ActivityRecord | null
  climbiest: ActivityRecord | null
  longestTime: ActivityRecord | null
}

function best(
  activities: readonly ActivityRecord[],
  pick: (a: ActivityRecord) => number | null,
): ActivityRecord | null {
  let out: ActivityRecord | null = null
  let top = 0
  for (const a of activities) {
    const v = pick(a)
    if (v !== null && v > top) {
      top = v
      out = a
    }
  }
  return out
}

/**
 * The period's standout rides: farthest, fastest on average, most climbing and
 * longest moving time. Each is `null` when no ride has that figure.
 *
 * @param activities - The period's rides.
 * @returns The rides holding each best.
 */
export function rideBests(activities: readonly ActivityRecord[]): RideBests {
  return {
    longest: best(activities, (a) => a.distance),
    fastest: best(activities, (a) => a.averageSpeed),
    climbiest: best(activities, (a) => a.elevationGain),
    longestTime: best(activities, (a) => a.totalTimerTime ?? a.totalElapsedTime),
  }
}

/**
 * Minute of the day (0–1439) a ride started, in the timezone it was recorded in.
 *
 * @param startTime - UTC instant (ISO 8601), or `null`.
 * @param timezone - IANA timezone of the ride, or `null` for the viewer's.
 * @returns Minutes since local midnight, or `null` without a start.
 */
export function localStartMinute(startTime: string | null, timezone: string | null): number | null {
  if (!startTime) return null
  const date = new Date(startTime)
  if (Number.isNaN(date.getTime())) return null
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: timezone ?? undefined,
    }).formatToParts(date)
  } catch {
    return null
  }
  const hour = Number(parts.find((p) => p.type === 'hour')?.value)
  const minute = Number(parts.find((p) => p.type === 'minute')?.value)
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null
}

/**
 * The shortest stretch of the 24-hour clock that holds every start: the clock
 * minus its widest empty gap, so starts around midnight wrap instead of spanning
 * the whole day.
 *
 * @param minutes - Start minutes (0–1439).
 * @returns First and last minute of the stretch, or `null` without starts.
 */
export function startWindow(minutes: readonly number[]): { from: number; to: number } | null {
  if (minutes.length === 0) return null
  const sorted = [...minutes].sort((a, b) => a - b)
  let gap = -1
  let after = 0
  for (let i = 0; i < sorted.length; i += 1) {
    const next = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + 1440
    if (next - sorted[i]! > gap) {
      gap = next - sorted[i]!
      after = i
    }
  }
  return { from: sorted[(after + 1) % sorted.length]!, to: sorted[after]! }
}

/** `HH:MM` for a minute of the day. */
export function clockLabel(minute: number): string {
  const m = ((Math.round(minute) % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/**
 * Short `MM/DD HH:MM` stamp of a ride's start, in the timezone it was recorded in.
 *
 * @param startTime - UTC instant (ISO 8601), or `null`.
 * @param timezone - IANA timezone of the ride, or `null` for the viewer's.
 * @returns The stamp, or an empty string without a start.
 */
export function rideStamp(startTime: string | null, timezone: string | null): string {
  if (!startTime) return ''
  const date = new Date(startTime)
  if (Number.isNaN(date.getTime())) return ''
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: timezone ?? undefined,
    }).formatToParts(date)
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
    return `${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`
  } catch {
    return ''
  }
}

/**
 * Indexes of the buckets the trend chart shows: from the first ridden bucket to
 * the last, widened backwards (then forwards) to at least `minCount`, so empty
 * stretches before the first ride and after the last do not fill the chart.
 *
 * @param rows - Breakdown rows in chronological order.
 * @param minCount - Fewest buckets shown when there are that many.
 * @returns Ascending indexes into `rows`; every index when none is ridden.
 */
export function visibleBuckets(rows: readonly SummaryBreakdownRow[], minCount = 6): number[] {
  let lo = rows.findIndex((r) => r.totalDistance > 0)
  if (lo < 0) return rows.map((_, i) => i)
  let hi = rows.length - 1
  while (hi > lo && rows[hi]!.totalDistance <= 0) hi -= 1
  while (hi - lo + 1 < minCount && lo > 0) lo -= 1
  while (hi - lo + 1 < minCount && hi < rows.length - 1) hi += 1
  return Array.from({ length: hi - lo + 1 }, (_, k) => lo + k)
}
