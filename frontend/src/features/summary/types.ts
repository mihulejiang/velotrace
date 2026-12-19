import type { Schemas } from '@/types'
import type { ActivitySummary as ActivityRecord, ActivityType } from '@/features/activities/types'

/**
 * Domain models for the activity summary feature (the `/summary` view). These
 * are the clean, camel-cased shapes the views and components consume; the
 * snake-cased backend DTOs live in `services/summary.ts` and never escape it.
 */

/** The summary period granularity, matching the backend `view_type` path param. */
export type SummaryViewType = Schemas['SummaryPeriod']

/** Narrow ride data shared by the period charts and highlights. */
export type SummaryRide = Pick<
  ActivityRecord,
  | 'id'
  | 'name'
  | 'startTime'
  | 'timezone'
  | 'distance'
  | 'totalTimerTime'
  | 'totalElapsedTime'
  | 'elevationGain'
  | 'averageSpeed'
  | 'averageHr'
  | 'maxHr'
  | 'averagePower'
  | 'maxPower'
  | 'averageCadence'
  | 'maxCadence'
>

/**
 * Aggregated totals for a summary period. All quantities are stored in SI base
 * units (metres, seconds); formatting to the user's unit system happens in the
 * components via the summary formatters.
 */
export interface SummaryTotals {
  /** Total distance, in metres. */
  totalDistance: number
  /** Total moving/timer duration, in seconds. */
  totalDuration: number
  /** Total elevation gain, in metres. */
  totalElevationGain: number
  /** Total calories burned. */
  totalCalories: number
  /** Number of activities in the period. */
  activityCount: number
}

/**
 * One row of a period breakdown. The meaning of {@link SummaryBreakdownRow.bucket}
 * depends on the view type:
 * - `week` → day of week, `0` = Monday … `6` = Sunday
 * - `month` → configured calendar week number within the month
 * - `year` → month number, `1` = January … `12` = December
 * - `lifetime` → calendar year
 */
export interface SummaryBreakdownRow extends SummaryTotals {
  /** Sub-period index; its meaning depends on the view type (see above). */
  bucket: number
}

/** One row of the per-activity-type breakdown. */
export interface SummaryTypeBreakdownRow extends SummaryTotals {
  /** The activity type the row is for. */
  activityType: ActivityType
}

/** One active day in the yearly calendar breakdown (`date` is `YYYY-MM-DD`). */
export interface SummaryDailyRow extends SummaryTotals {
  /** Local calendar date (`YYYY-MM-DD`). */
  date: string
}

/** A complete activity summary for one view type, period, and optional type filter. */
export interface ActivitySummary {
  /** The totals across the whole period. */
  totals: SummaryTotals
  /** Sub-period breakdown rows, in chronological order. */
  breakdown: SummaryBreakdownRow[]
  /** Daily totals for active days in the year view (empty for other views). */
  daily: SummaryDailyRow[]
  /**
   * Per-activity-type breakdown, ordered by activity count descending. Empty
   * when the summary is already filtered to a single activity type.
   */
  typeBreakdown: SummaryTypeBreakdownRow[]
}

/** The Eddington number in one distance unit. */
export interface EddingtonScore {
  unit: 'km' | 'mi'
  /** E: there are at least E days with at least E units ridden. */
  number: number
  nextTarget: number
  /** Days already at or above `nextTarget`. */
  daysAtNext: number
  /** More such days needed to reach `nextTarget`. */
  daysNeeded: number
  /** Days with at least n units ridden; index 0 is n = 1. */
  daysAtLeast: number[]
}

/** The Eddington number over all ride days, in kilometres and miles. */
export interface Eddington {
  rideDays: number
  km: EddingtonScore
  mi: EddingtonScore
}
