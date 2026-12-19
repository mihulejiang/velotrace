/**
 * Activity summary service — the DTO ↔ domain boundary for the `/summary` view.
 *
 * The backend exposes `GET /activities/summaries?period=<view>` returning one of
 * four response shapes (week/month/year/lifetime), each carrying period totals,
 * a sub-period `breakdown`, and an optional per-type `type_breakdown`. The DTOs
 * are aliases of the generated schemas and are mapped to the clean
 * {@link ActivitySummary} model; the DTO shapes never leave this module.
 */

import { rideBests } from '@/features/summary/utils/dashboard'
import { apiFetch } from '@/services/http'
import type { Schemas } from '@/types'

import type { ActivityType } from '@/features/activities/types'
import type {
  ActivitySummary,
  SummaryBreakdownRow,
  SummaryDailyRow,
  SummaryRide,
  SummaryTotals,
  SummaryTypeBreakdownRow,
  SummaryViewType,
  Eddington,
  EddingtonScore,
} from '@/features/summary/types'

/** The metric fields shared by every summary response and breakdown row. */
type SummaryMetricsDto = Omit<Schemas['DaySummary'], 'day_of_week'>

/** Week-view daily breakdown row (`day_of_week`: 0 = Monday … 6 = Sunday). */
type DaySummaryDto = Schemas['DaySummary']

/** Month-view weekly breakdown row (`week_number`: configured calendar week). */
type WeekSummaryDto = Schemas['WeekSummary']

/** Year-view monthly breakdown row (`month_number`: 1–12). */
type MonthSummaryDto = Schemas['MonthSummary']

/** Lifetime-view yearly breakdown row (`year_number`: calendar year). */
type YearlyPeriodSummaryDto = Schemas['YearlyPeriodSummary']

/** The union of breakdown row shapes across the four view types. */
type BreakdownItemDto = DaySummaryDto | WeekSummaryDto | MonthSummaryDto | YearlyPeriodSummaryDto

/** Any of the four summary responses (each carries its own breakdown shape). */
type SummaryResponseDto =
  | Schemas['WeeklySummaryRead']
  | Schemas['MonthlySummaryRead']
  | Schemas['YearlySummaryRead']
  | Schemas['LifetimeSummaryRead']

/** Filter inputs for a summary request; which apply depends on the view type. */
export interface ActivitySummaryParams {
  /** ISO `YYYY-MM-DD` date within the target week/month (week & month views). */
  date?: string | null
  /** Target calendar year (year view). */
  year?: number | null
  /** Activity-type filter, or null for all types. */
  type?: ActivityType | null
}

/** Extracts the view-type-specific sub-period index from a breakdown row. */
function bucketOf(viewType: SummaryViewType, row: BreakdownItemDto): number {
  switch (viewType) {
    case 'week':
      return (row as DaySummaryDto).day_of_week
    case 'month':
      return (row as WeekSummaryDto).week_number
    case 'year':
      return (row as MonthSummaryDto).month_number
    case 'lifetime':
      return (row as YearlyPeriodSummaryDto).year_number
  }
}

/** Maps the shared metric fields, defaulting any missing value to zero. */
function mapTotals(dto: SummaryMetricsDto): SummaryTotals {
  return {
    totalDistance: dto.total_distance ?? 0,
    totalDuration: dto.total_duration ?? 0,
    totalElevationGain: dto.total_elevation_gain ?? 0,
    totalCalories: dto.total_calories ?? 0,
    activityCount: dto.activity_count ?? 0,
  }
}

/**
 * Maps a raw summary response to the clean {@link ActivitySummary} model,
 * resolving each breakdown row's `bucket` from the view type.
 *
 * @param viewType - The requested view type (drives the breakdown bucket).
 * @param dto - The raw backend response.
 * @returns The normalized summary.
 */
export function mapActivitySummary(
  viewType: SummaryViewType,
  dto: SummaryResponseDto,
): ActivitySummary {
  const breakdown: SummaryBreakdownRow[] = (dto.breakdown ?? []).map((row) => ({
    ...mapTotals(row),
    bucket: bucketOf(viewType, row),
  }))
  // The lifetime endpoint returns newest first. Trends and comparison rows use chronological order.
  if (viewType === 'lifetime') breakdown.sort((a, b) => a.bucket - b.bucket)
  const rawDaily = viewType === 'year' ? ((dto as Schemas['YearlySummaryRead']).daily ?? []) : []
  const daily: SummaryDailyRow[] = rawDaily.map((row) => ({
    ...mapTotals(row),
    date: row.date,
  }))
  const typeBreakdown: SummaryTypeBreakdownRow[] = (dto.type_breakdown ?? []).map((row) => ({
    ...mapTotals(row),
    activityType: row.activity_type,
  }))
  return { totals: mapTotals(dto), breakdown, daily, typeBreakdown }
}

/** An all-zero summary response, returned when the backend yields no body. */
const EMPTY_RESPONSE: SummaryResponseDto = {
  total_distance: 0,
  total_duration: 0,
  total_elevation_gain: 0,
  total_calories: 0,
  activity_count: 0,
  breakdown: [],
  type_breakdown: [],
}

/**
 * Fetches an aggregated activity summary for the authenticated user. The query
 * parameters carried depend on the view type: `date` for week/month, `year` for
 * year, and an optional `type` filter for all views.
 *
 * @param viewType - The period granularity (`week`/`month`/`year`/`lifetime`).
 * @param params - The date/year anchor and optional type-name filter.
 * @param signal - Optional abort signal for cancellation.
 * @returns The normalized summary for the period.
 * @throws {HttpError} When the request fails.
 */
export async function fetchActivitySummary(
  viewType: SummaryViewType,
  params: ActivitySummaryParams = {},
  signal?: AbortSignal,
): Promise<ActivitySummary> {
  const search = new URLSearchParams()
  search.set('period', viewType)
  if ((viewType === 'week' || viewType === 'month') && params.date) {
    search.set('date', params.date)
  }
  if (viewType === 'year' && params.year !== null && params.year !== undefined) {
    search.set('year', String(params.year))
  }
  if (params.type) {
    search.set('type', params.type)
  }

  const path = `/activities/summaries?${search.toString()}`

  const dto = await apiFetch<SummaryResponseDto | null>(path, { signal })
  return mapActivitySummary(viewType, dto ?? EMPTY_RESPONSE)
}

/** Read the complete chart series independently of the activity list's page and sort. */
export async function fetchSummaryPerformance(
  startDate: string,
  endDate: string,
  type: ActivityType | null,
  signal?: AbortSignal,
) {
  const search = new URLSearchParams({ start_date: startDate, end_date: endDate })
  if (type) search.set('type', type)
  const response = await apiFetch<Schemas['SummaryPerformanceResponse']>(
    `/activities/summaries/performance?${search}`,
    { signal },
  )
  const rides: SummaryRide[] = response.rides.map((row) => ({
    id: row.id,
    name: row.name ?? '',
    startTime: row.start_time,
    timezone: row.timezone,
    distance: row.distance,
    totalTimerTime: row.total_timer_time,
    totalElapsedTime: row.total_elapsed_time,
    elevationGain: row.elevation_gain,
    averageSpeed: row.average_speed,
    averageHr: row.average_hr,
    maxHr: row.max_hr,
    averagePower: row.average_power,
    maxPower: row.max_power,
    averageCadence: row.average_cad,
    maxCadence: row.max_cad,
  }))
  // Demo data and the in-memory browser preview have no database ranking.
  const ranking = response.ranking
  if (!ranking)
    return {
      rides,
      bests: rideBests(rides),
      ranked: [...rides].sort((a, b) => b.distance - a.distance).slice(0, 6),
    }
  const index = new Map(rides.map((ride) => [ride.id, ride]))
  const find = (id?: string | null) => (id ? (index.get(id) ?? null) : null)
  const ranked = (ranking.distance ?? []).map(find).filter((ride) => ride !== null)
  return {
    rides,
    ranked,
    bests: {
      longest: ranked[0] && ranked[0].distance > 0 ? ranked[0] : null,
      fastest: find(ranking.fastest),
      climbiest: find(ranking.climbiest),
      longestTime: find(ranking.longest_time),
    },
  }
}

function mapEddingtonScore(dto: Schemas['EddingtonScore']): EddingtonScore {
  return {
    unit: dto.unit,
    number: dto.number,
    nextTarget: dto.next_target,
    daysAtNext: dto.days_at_next,
    daysNeeded: dto.days_needed,
    daysAtLeast: dto.days_at_least ?? [],
  }
}

/**
 * Fetches the Eddington number over all of the user's ride days.
 *
 * @param type - Optional single ride type; omitted counts every ride type.
 * @param signal - Optional abort signal from TanStack Query.
 */
export async function fetchEddington(
  type: ActivityType | null,
  signal?: AbortSignal,
): Promise<Eddington> {
  const qs = type ? `?type=${encodeURIComponent(type)}` : ''
  const dto = await apiFetch<Schemas['EddingtonResponse']>(`/activities/summaries/eddington${qs}`, {
    signal,
  })
  return {
    rideDays: dto.ride_days ?? 0,
    km: mapEddingtonScore(dto.km),
    mi: mapEddingtonScore(dto.mi),
  }
}
