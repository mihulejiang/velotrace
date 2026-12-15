import type { Schemas } from '@/types'
import type { SqlRow } from '../db/driver'

const numericColumns = [
  'total_sleep_seconds',
  'deep_sleep_seconds',
  'light_sleep_seconds',
  'rem_sleep_seconds',
  'awake_seconds',
  'resting_heart_rate',
  'avg_spo2',
  'avg_respiration',
  'avg_skin_temp_deviation',
  'sleep_score',
] as const
const wireNames: Partial<
  Record<(typeof numericColumns)[number], keyof Schemas['HealthSleepCreate']>
> = {
  awake_seconds: 'awake_sleep_seconds',
  avg_spo2: 'avg_spo2_percent',
  sleep_score: 'sleep_score_overall',
}

// The original schema has dedicated columns for the dashboard and chart metrics.
const extraMetrics = {
  sleep_start_time_local: 'string',
  sleep_end_time_local: 'string',
  sleep_start_time_gmt: 'string',
  sleep_end_time_gmt: 'string',
  avg_heart_rate: 'number',
  min_heart_rate: 'number',
  max_heart_rate: 'number',
  lowest_spo2_percent: 'number',
  highest_spo2_percent: 'number',
  lowest_respiration: 'number',
  highest_respiration: 'number',
  avg_sleep_stress: 'number',
  avg_stress_level: 'number',
  awake_count: 'number',
  restless_moments_count: 'number',
  nap_time_seconds: 'number',
  unmeasurable_sleep_seconds: 'number',
  sleep_score_duration: 'string',
  sleep_score_quality: 'string',
  deep_percentage_score: 'string',
  light_percentage_score: 'string',
  rem_percentage_score: 'string',
  awake_count_score: 'string',
  sleep_stress_score: 'string',
  garminconnect_sleep_id: 'string',
} as const satisfies Partial<Record<keyof Schemas['HealthSleepRead'], string>>

type SleepExtras = Pick<Schemas['HealthSleepRead'], keyof typeof extraMetrics>

export function sleepExtras(json: string | null): SleepExtras {
  const data = json ? JSON.parse(json) : {}
  return Object.fromEntries(Object.keys(extraMetrics).map((key) => [key, data[key] ?? null]))
}

export function validSleepStages(stages: unknown): boolean {
  return (
    Array.isArray(stages) &&
    stages.every((stage) => stage !== null && typeof stage === 'object' && !Array.isArray(stage))
  )
}

/** Maps both archive and HTTP sleep fields. Missing PATCH fields retain their previous values. */
export function sleepFields(input: Record<string, unknown>, previous?: SqlRow): SqlRow | null {
  const fields: SqlRow = {}
  for (const column of numericColumns) {
    const wire = wireNames[column] ?? column
    const value = wire in input ? input[wire] : column in input ? input[column] : previous?.[column]
    if (value != null && typeof value !== 'number') return null
    fields[column] = value ?? null
  }
  const hrv = 'hrv_status' in input ? input.hrv_status : previous?.hrv_status
  if (hrv != null && typeof hrv !== 'string') return null
  fields.hrv_status = hrv ?? null
  const stages = input.sleep_stages
  if (stages != null && !validSleepStages(stages)) return null
  fields.sleep_stages_json =
    stages === undefined
      ? (previous?.sleep_stages_json ?? null)
      : stages === null
        ? null
        : JSON.stringify(stages)

  const stored = previous?.sleep_extra_json
  const previousMetrics: SqlRow = typeof stored === 'string' ? JSON.parse(stored) : {}
  const extra: SqlRow = {}
  for (const [key, type] of Object.entries(extraMetrics)) {
    const value = key in input ? input[key] : previousMetrics[key]
    if (value == null) continue
    if (type === 'number' ? typeof value !== 'number' : typeof value !== 'string') return null
    extra[key] = value as number | string
  }
  fields.sleep_extra_json = Object.keys(extra).length ? JSON.stringify(extra) : null
  return fields
}
