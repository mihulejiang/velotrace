/**
 * Training analysis service: the DTO ↔ domain boundary for training load, power curves and personal records.
 * DTO shapes are aliases of the generated schemas and never leave this module.
 */

import { apiFetch } from '@/services/http'
import { fetchAllPages } from '@/services/pagination'
import type { Schemas } from '@/types'

import type {
  PersonalRecord,
  PersonalRecords,
  PowerBest,
  PowerCurve,
  TrainingLoad,
} from '@/features/training/types'

/** An inclusive window of local dates; an absent bound is open. */
export interface DateWindow {
  startDate?: string | null
  endDate?: string | null
}

function windowQuery(window: DateWindow): string {
  const params = new URLSearchParams()
  if (window.startDate) params.set('start_date', window.startDate)
  if (window.endDate) params.set('end_date', window.endDate)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

function mapRecord(dto: Schemas['PersonalRecord'] | null | undefined): PersonalRecord | null {
  if (!dto) return null
  return { activityId: dto.activity_id, name: dto.name ?? null, date: dto.date, value: dto.value }
}

/**
 * Lists the day's non-hidden rides including those for which a load could not be calculated.
 *
 * @param date - The selected local calendar day.
 * @param signal - Optional abort signal.
 * @returns Ride identifiers and titles, matching the training list's naming.
 * @throws {HttpError} When the activity list cannot be loaded.
 */
export async function fetchTrainingDayRides(date: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ start_date: date, end_date: date, is_hidden: 'false' })
  const rides = await fetchAllPages<Schemas['ActivitySummaryRead']>('/activities', params, {
    signal,
  })
  return rides.map((ride) => ({ activityId: ride.id, name: ride.name ?? null }))
}

/**
 * Fetches the caller's daily training load, fitness, fatigue and form over a window.
 *
 * @param window - Local dates to cover; the server defaults to the 90 days ending today.
 * @param signal - Optional abort signal.
 * @returns The training load.
 */
export async function fetchTrainingLoad(
  window: DateWindow,
  signal?: AbortSignal,
): Promise<TrainingLoad> {
  const dto = await apiFetch<Schemas['TrainingLoadResponse']>(
    `/activities/summaries/training-load${windowQuery(window)}`,
    { signal },
  )
  return {
    startDate: dto.start_date,
    endDate: dto.end_date,
    ftpWatts: dto.ftp_watts ?? null,
    maxHeartRate: dto.max_heart_rate_bpm ?? null,
    maxHeartRateEstimated: dto.max_heart_rate_estimated ?? false,
    restingHeartRate: dto.resting_heart_rate_bpm,
    hasMeasuredRestingHeartRate: dto.has_measured_resting_heart_rate,
    ridesWithoutLoad: dto.rides_without_load ?? 0,
    days: (dto.days ?? []).map((day) => ({
      date: day.date,
      load: day.load,
      fitness: day.fitness,
      fatigue: day.fatigue,
      form: day.form,
    })),
    rides: (dto.rides ?? []).map((ride) => ({
      activityId: ride.activity_id,
      name: ride.name ?? null,
      date: ride.date,
      load: ride.load,
      intensityFactor: ride.intensity_factor ?? null,
      source: ride.source,
    })),
  }
}

/**
 * Fetches the caller's all-time longest, highest-climbing and longest-moving ride.
 *
 * @param signal - Optional abort signal.
 * @returns The record rides.
 */
export async function fetchPersonalRecords(signal?: AbortSignal): Promise<PersonalRecords> {
  const dto = await apiFetch<Schemas['PersonalRecordsResponse']>(
    '/activities/summaries/personal-records',
    {
      signal,
    },
  )
  return {
    longestDistance: mapRecord(dto.longest_distance),
    mostElevationGain: mapRecord(dto.most_elevation_gain),
    longestMovingTime: mapRecord(dto.longest_moving_time),
  }
}

/**
 * Fetches the caller's best average power per duration over a window of their rides.
 *
 * @param window - Local dates to cover; without a start date the curve covers all time.
 * @param signal - Optional abort signal.
 * @returns The power curve.
 */
export async function fetchPowerCurve(
  window: DateWindow,
  signal?: AbortSignal,
): Promise<PowerCurve> {
  const dto = await apiFetch<Schemas['PowerCurveResponse']>(
    `/activities/power-curve${windowQuery(window)}`,
    {
      signal,
    },
  )
  return {
    ridesWithPower: dto.rides_with_power ?? 0,
    points: (dto.points ?? []).map((point) => ({
      durationSeconds: point.duration_seconds,
      watts: point.watts,
      activityId: point.activity_id,
      name: point.name ?? null,
      date: point.date,
    })),
  }
}

/**
 * Fetches one ride's power curve; empty when the ride has no power or hides it from the caller.
 *
 * @param activityId - The ride.
 * @param signal - Optional abort signal.
 * @returns Best average power per duration, shortest first.
 */
export async function fetchActivityPowerCurve(
  activityId: string,
  signal?: AbortSignal,
): Promise<PowerBest[]> {
  const dto = await apiFetch<Schemas['ActivityPowerCurve']>(
    `/activities/${encodeURIComponent(activityId)}/power-curve`,
    { signal },
  )
  return (dto.points ?? []).map((point) => ({
    durationSeconds: point.duration_seconds,
    watts: point.watts,
  }))
}
