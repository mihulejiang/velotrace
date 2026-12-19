/** Training analysis domain types: training load, power curves and personal records. */

/** What a ride's training load was computed from. */
export type TrainingLoadSource = 'power' | 'heart_rate'

/** One day of the training-load chart (all values in TSS points). */
export interface TrainingLoadDay {
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string
  load: number
  /** Chronic training load (42-day average). */
  fitness: number
  /** Acute training load (7-day average). */
  fatigue: number
  /** Fitness minus fatigue at the start of the day. */
  form: number
}

/** The training load of one ride. */
export interface TrainingLoadRide {
  activityId: string
  name: string | null
  date: string
  load: number
  /** Normalized power over FTP, for a load computed from power. */
  intensityFactor: number | null
  source: TrainingLoadSource
}

/** Training load over a window, with the references it was computed against. */
export interface TrainingLoad {
  startDate: string
  endDate: string
  ftpWatts: number | null
  maxHeartRate: number | null
  maxHeartRateEstimated: boolean
  restingHeartRate: number
  hasMeasuredRestingHeartRate: boolean
  ridesWithoutLoad: number
  days: TrainingLoadDay[]
  rides: TrainingLoadRide[]
}

/** The ride that holds one record. */
export interface PersonalRecord {
  activityId: string
  name: string | null
  date: string
  value: number
}

/** All-time ride records (distance and elevation in metres, moving time in seconds). */
export interface PersonalRecords {
  longestDistance: PersonalRecord | null
  mostElevationGain: PersonalRecord | null
  longestMovingTime: PersonalRecord | null
}

/** Best average power over one duration. */
export interface PowerBest {
  durationSeconds: number
  watts: number
}

/** A power-curve point across rides, with the ride that set it. */
export interface PowerCurvePoint extends PowerBest {
  activityId: string
  name: string | null
  date: string
}

/** The caller's power curve over a window. */
export interface PowerCurve {
  ridesWithPower: number
  points: PowerCurvePoint[]
}
