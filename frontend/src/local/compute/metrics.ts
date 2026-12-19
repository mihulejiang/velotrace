/**
 * Pure TypeScript activity metric, training load, power curve, explorer tile, and Eddington
 * computations aligned 1:1 with VeloTrace's Python backend:
 * - `backend/app/modules/activities/computation.py`
 * - `backend/app/modules/activities/activity_power_bests/curve.py`
 * - `backend/app/modules/activities/activity/training_service.py`
 * - `backend/app/modules/activities/activity/explorer_service.py`
 * - `backend/app/modules/activities/activity/eddington_service.py`
 * - `backend/app/modules/activities/activity/heatmap_service.py`
 * - `backend/app/modules/activities/activity_streams/hr_zones.py`
 * - `backend/app/modules/activities/activity_streams/service.py` (effort preview)
 * - `backend/app/modules/activities/activity_file_import/parser_utils.py`
 */

import type { ActivityType } from '@/features/activities/types'
import { isActivityType } from '@/features/activities/utils/activityType'
import { parseFixedUtcOffsetMinutes } from '@/utils/datetime'
import { isValidGpsPoint } from '@/utils/validation'

export const ELEVATION_MEDIAN_WINDOW = 9
export const ELEVATION_AVG_WINDOW = 21
export const ELEVATION_THRESHOLD = 0.1
export const NP_ROLLING_WINDOW_SECONDS = 30
export const SERIES_MAX_SAMPLE_GAP_SECONDS = 30
export const SERIES_MAX_RESAMPLED_SECONDS = 48 * 3600
export const PAUSE_DETECTION_THRESHOLD_SECONDS = 15.0
export const PAUSE_DETECTION_SAMPLING_FACTOR = 3.0
export const PAUSE_DETECTION_MIN_GAPS_FOR_MEDIAN = 3
export const DEFAULT_LAP_DISTANCE_KM = 1.0
export const EXPLORER_ZOOM = 14
export const ROUTE_PREVIEW_MAX_POINTS = 200
/** Points per series in an activity card's effort preview. */
export const EFFORT_PREVIEW_POINTS = 96
export const MIN_POINT_SPACING_M = 25.0
export const TRAINING_FITNESS_DAYS = 42
export const TRAINING_FATIGUE_DAYS = 7
export const TRAINING_LOAD_WARMUP_DAYS = 6 * TRAINING_FITNESS_DAYS
export const THRESHOLD_HEART_RATE_SHARE = 0.9
export const DEFAULT_RESTING_HEART_RATE = 60
export const RESTING_HEART_RATE_LOOKBACK_DAYS = 90

export const POWER_BEST_DURATIONS_SECONDS: readonly number[] = [
  1, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600,
]

export const PRODUCT_ACTIVITY_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'ride',
  'gravel_ride',
  'mtb_ride',
  'virtual_ride',
  'commuting_ride',
  'indoor_ride',
  'mixed_surface_ride',
  'ebike_ride',
  'ebike_mountain_ride',
])

export const RUNNING_CADENCE_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'run',
  'trail_run',
  'virtual_run',
  'track_run',
  'treadmill_run',
])

export const VIRTUAL_ACTIVITY_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'virtual_run',
  'virtual_ride',
])

export const ACTIVITY_TYPES_BY_SPORT: Record<string, readonly ActivityType[]> = {
  run: ['run', 'trail_run', 'virtual_run', 'track_run', 'treadmill_run'],
  bike: [
    'ride',
    'gravel_ride',
    'mtb_ride',
    'virtual_ride',
    'commuting_ride',
    'indoor_ride',
    'mixed_surface_ride',
    'ebike_ride',
    'ebike_mountain_ride',
  ],
  swim: ['lap_swimming', 'open_water_swimming'],
  walk: ['walk', 'indoor_walk'],
  hike: ['hike'],
  rowing: ['rowing'],
  snow_ski: ['alpine_ski', 'nordic_ski'],
  snowboard: ['snowboard'],
  windsurf: ['windsurf'],
  stand_up_paddling: ['stand_up_paddling'],
  surf: ['surf'],
  kayaking: ['kayaking'],
  sailing: ['sailing'],
  snow_shoeing: ['snow_shoeing'],
  inline_skating: ['inline_skating'],
}

const ACTIVITY_ALIASES: Record<string, ActivityType> = {
  running: 'run',
  run: 'run',
  'trail running': 'trail_run',
  trail_running: 'trail_run',
  trailrun: 'trail_run',
  trail: 'trail_run',
  virtualrun: 'virtual_run',
  virtual_running: 'virtual_run',
  cycling: 'ride',
  biking: 'ride',
  road: 'ride',
  road_biking: 'ride',
  road_cycling: 'ride',
  ride: 'ride',
  bike: 'ride',
  gravel: 'gravel_ride',
  gravel_cycling: 'gravel_ride',
  gravel_biking: 'gravel_ride',
  mountain: 'mtb_ride',
  mountain_biking: 'mtb_ride',
  mtb: 'mtb_ride',
  virtual_activity: 'virtual_ride',
  virtualride: 'virtual_ride',
  virtual_cycling: 'virtual_ride',
  indoor_cycling: 'indoor_ride',
  indoor_biking: 'indoor_ride',
  commuting: 'commuting_ride',
  mixed_surface: 'mixed_surface_ride',
  e_bike_fitness: 'ebike_ride',
  e_bike_mountain: 'ebike_mountain_ride',
  ebike: 'ebike_ride',
  swimming: 'lap_swimming',
  lap_swimming: 'lap_swimming',
  open_water: 'open_water_swimming',
  walking: 'walk',
  hiking: 'hike',
  indoor_walking: 'indoor_walk',
  treadmill: 'treadmill_run',
  track: 'track_run',
  training: 'workout',
  generic: 'workout',
  fitness_equipment: 'workout',
  strength_training: 'strength_training',
  cardio_training: 'cardio_training',
}

/** Maps a raw FIT/GPX/TCX sport label to a canonical VeloTrace `ActivityType`. */
export function defineActivityType(raw: string | null | undefined): ActivityType {
  if (!raw) return 'ride'
  const cleaned = raw.trim().toLowerCase()
  const snake = cleaned.replace(/[\s-]+/g, '_')
  if (isActivityType(snake)) return snake
  if (snake in ACTIVITY_ALIASES) return ACTIVITY_ALIASES[snake]!
  if (cleaned in ACTIVITY_ALIASES) return ACTIVITY_ALIASES[cleaned]!
  return 'workout'
}

export function isRunningCadenceType(activityType: ActivityType): boolean {
  return RUNNING_CADENCE_TYPES.has(activityType)
}

export function sportOfActivityType(activityType: ActivityType): string {
  for (const [sport, types] of Object.entries(ACTIVITY_TYPES_BY_SPORT)) {
    if (types.includes(activityType)) return sport
  }
  return 'other'
}

/** Formats a UTC millisecond timestamp as `YYYY-MM-DDTHH:MM:SS` (matching `core_timezone.format_utc`). */
export function formatUtcSecond(ms: number): string {
  const rounded = Math.floor(ms / 1000) * 1000
  return new Date(rounded).toISOString().slice(0, 19)
}

/** Formats a UTC millisecond timestamp as ISO-8601 UTC string with `Z`. */
export function formatUtcIso(ms: number): string {
  const rounded = Math.floor(ms / 1000) * 1000
  return new Date(rounded).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** Parses an ISO string (naive treated as UTC) or epoch seconds into milliseconds. */
export function parseTimestampMs(raw: string | number | Date | null | undefined): number | null {
  if (raw === null || raw === undefined) return null
  if (raw instanceof Date) {
    const t = raw.getTime()
    return Number.isFinite(t) ? t : null
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw * 1000 : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)
    const parsed = Date.parse(hasZone ? trimmed : `${trimmed}Z`)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * Converts a UTC offset in seconds (e.g. from FIT `local_timestamp` or `time_offset`) into
 * an IANA `Etc/GMT±H` zone for whole hours or `UTC±HH:MM` for sub-hour offsets.
 */
export function offsetSecondsToTimezone(offsetSeconds: number): string | null {
  if (!Number.isFinite(offsetSeconds)) return null
  const roundedMinutes = Math.round(offsetSeconds / 60)
  if (roundedMinutes < -12 * 60 || roundedMinutes > 14 * 60) return null
  if (roundedMinutes === 0) return 'UTC'
  if (roundedMinutes % 60 === 0) {
    const hours = roundedMinutes / 60
    // IANA Etc/GMT signs are inverted relative to ISO-8601 offsets (UTC+8 => Etc/GMT-8).
    return hours > 0 ? `Etc/GMT-${hours}` : `Etc/GMT+${Math.abs(hours)}`
  }
  const sign = roundedMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(roundedMinutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `UTC${sign}${hh}:${mm}`
}

/** Computes `YYYY-MM-DD` local calendar date in `timezone` for a UTC ISO timestamp. */
export function toLocalDateString(isoUtc: string, timezone: string): string {
  const ms = parseTimestampMs(isoUtc)
  if (ms === null) return isoUtc.slice(0, 10)
  const fixedMin = parseFixedUtcOffsetMinutes(timezone || 'UTC')
  if (fixedMin !== null) {
    return new Date(ms + fixedMin * 60_000).toISOString().slice(0, 10)
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(ms))
    const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
    const month = parts.find((p) => p.type === 'month')?.value ?? '01'
    const day = parts.find((p) => p.type === 'day')?.value ?? '01'
    return `${year}-${month}-${day}`
  } catch {
    return new Date(ms).toISOString().slice(0, 10)
  }
}

/** Computes wall-clock `YYYY-MM-DDTHH:MM:SS` in `timezone` for a UTC ISO timestamp. */
export function toLocalDateTimeString(isoUtc: string, timezone: string): string {
  const ms = parseTimestampMs(isoUtc)
  if (ms === null) return isoUtc.slice(0, 19)
  const fixedMin = parseFixedUtcOffsetMinutes(timezone || 'UTC')
  if (fixedMin !== null) {
    return new Date(ms + fixedMin * 60_000).toISOString().slice(0, 19)
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ms))
    const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
    const month = parts.find((p) => p.type === 'month')?.value ?? '01'
    const day = parts.find((p) => p.type === 'day')?.value ?? '01'
    const rawHour = parts.find((p) => p.type === 'hour')?.value ?? '00'
    const hour = rawHour === '24' ? '00' : rawHour.padStart(2, '0')
    const minute = (parts.find((p) => p.type === 'minute')?.value ?? '00').padStart(2, '0')
    const second = (parts.find((p) => p.type === 'second')?.value ?? '00').padStart(2, '0')
    return `${year}-${month}-${day}T${hour}:${minute}:${second}`
  } catch {
    return new Date(ms).toISOString().slice(0, 19)
  }
}

/** Returns a zone's UTC offset from its second-precision local clock at an instant. */
export function wallClockOffsetMs(local: string, instantMs: number): number {
  return Date.parse(local + 'Z') - Math.floor(instantMs / 1000) * 1000
}

/** Resolves an offset-less camera time to a verified instant during a ride, including DST folds. */
export function resolveRideWallTime(
  wallMs: number,
  start: number,
  end: number,
  timezone: string,
): string | null {
  const margin = 30 * 3_600_000
  if (wallMs < start - margin || wallMs > end + margin) return null
  const wall = formatUtcSecond(wallMs)
  // Wall times can run backwards during DST fall-back. Compare only verified UTC instants.
  for (const utc of [start, end, (start + end) / 2]) {
    const local = toLocalDateTimeString(new Date(utc).toISOString(), timezone)
    const candidate = wallMs - wallClockOffsetMs(local, utc)
    if (candidate < start || candidate > end) continue
    const iso = new Date(candidate).toISOString()
    if (toLocalDateTimeString(iso, timezone) === wall) return iso
  }
  return null
}

/**
 * Great-circle Haversine distance in metres between `(lon1, lat1)` and `(lon2, lat2)`.
 * Mirrors `heatmap_service._haversine_m`.
 */
export function haversineMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLon = (lon2 - lon1) * toRad
  const rLat1 = lat1 * toRad
  const rLat2 = lat2 * toRad
  const sinLat = Math.sin(dLat / 2)
  const sinLon = Math.sin(dLon / 2)
  const h = sinLat * sinLat + Math.cos(rLat1) * Math.cos(rLat2) * sinLon * sinLon
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * WGS-84 ellipsoid geodesic distance in metres (Vincenty inverse formula with Haversine fallback).
 * Matches `geopy.distance.geodesic` to millimeter accuracy for cycling distances.
 */
export function geodesicDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  if (lat1 === lat2 && lon1 === lon2) return 0
  const a = 6_378_137.0
  const f = 1 / 298.257223563
  const b = (1 - f) * a

  const phi1 = (lat1 * Math.PI) / 180
  const phi2 = (lat2 * Math.PI) / 180
  const L = ((lon2 - lon1) * Math.PI) / 180

  const U1 = Math.atan((1 - f) * Math.tan(phi1))
  const U2 = Math.atan((1 - f) * Math.tan(phi2))
  const sinU1 = Math.sin(U1)
  const cosU1 = Math.cos(U1)
  const sinU2 = Math.sin(U2)
  const cosU2 = Math.cos(U2)

  let lambda = L
  let sinSigma = 0
  let cosSigma = 0
  let sigma = 0
  let sinAlpha = 0
  let cos2Alpha = 0
  let cos2SigmaM = 0

  let converged = false
  for (let iter = 0; iter < 50; iter += 1) {
    const sinLambda = Math.sin(lambda)
    const cosLambda = Math.cos(lambda)
    sinSigma = Math.hypot(cosU2 * sinLambda, cosU1 * sinU2 - sinU1 * cosU2 * cosLambda)
    if (sinSigma === 0) return 0
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLambda
    sigma = Math.atan2(sinSigma, cosSigma)
    sinAlpha = (cosU1 * cosU2 * sinLambda) / sinSigma
    cos2Alpha = 1 - sinAlpha * sinAlpha
    cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cos2Alpha
    const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha))
    const prevLambda = lambda
    lambda =
      L +
      (1 - C) *
        f *
        sinAlpha *
        (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)))
    if (Math.abs(lambda - prevLambda) <= 1e-12) {
      converged = true
      break
    }
  }
  if (!converged) {
    return haversineMeters(lon1, lat1, lon2, lat2)
  }

  const uSq = (cos2Alpha * (a * a - b * b)) / (b * b)
  const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)))
  const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)))
  const deltaSigma =
    B *
    sinSigma *
    (cos2SigmaM +
      (B / 4) *
        (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
          (B / 6) *
            cos2SigmaM *
            (-3 + 4 * sinSigma * sinSigma) *
            (-3 + 4 * cos2SigmaM * cos2SigmaM)))
  return b * A * (sigma - deltaSigma)
}

export function calculateInstantSpeed(
  prevTimeMs: number | null,
  timeMs: number,
  lat: number,
  lon: number,
  prevLat: number | null,
  prevLon: number | null,
): number {
  if (prevTimeMs === null || prevLat === null || prevLon === null) return 0
  const dt = (timeMs - prevTimeMs) / 1000
  if (dt <= 0) return 0
  const dist = geodesicDistanceMeters(prevLat, prevLon, lat, lon)
  return dist / Math.max(dt, 1)
}

export function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function medianFilter(values: readonly number[], windowSize: number): number[] {
  if (windowSize < 2) return [...values]
  const half = Math.floor(windowSize / 2)
  const n = values.length
  const out: number[] = []
  for (let i = 0; i < n; i += 1) {
    out.push(medianOf(values.slice(Math.max(0, i - half), Math.min(n, i + half + 1))))
  }
  return out
}

function movingAverage(values: readonly number[], windowSize: number): number[] {
  if (windowSize < 2) return [...values]
  const half = Math.floor(windowSize / 2)
  const n = values.length
  const prefix = new Float64Array(n + 1)
  for (let i = 0; i < n; i += 1) {
    prefix[i + 1] = prefix[i]! + values[i]!
  }
  const out: number[] = []
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - half)
    const hi = Math.min(n, i + half + 1)
    out.push((prefix[hi]! - prefix[lo]!) / (hi - lo))
  }
  return out
}

function sampleIntervalSeconds(waypoints: readonly { time?: string | number | null }[]): number {
  const gaps: number[] = []
  let prevMs: number | null = null
  for (const wp of waypoints) {
    const ms = parseTimestampMs(wp.time)
    if (ms === null) return 1.0
    if (prevMs !== null) {
      const gap = (ms - prevMs) / 1000
      if (gap > 0) gaps.push(gap)
    }
    prevMs = ms
  }
  if (gaps.length === 0) return 1.0
  return Math.max(1.0, medianOf(gaps))
}

function windowForInterval(windowSize: number, intervalSeconds: number): number {
  if (windowSize < 2 || intervalSeconds <= 1.0) return windowSize
  const points = Math.max(1, Math.round(windowSize / intervalSeconds))
  return points % 2 === 1 ? points : points + 1
}

export function smoothElevationValues(
  values: readonly number[],
  intervalSeconds = 1.0,
  medianWindow = ELEVATION_MEDIAN_WINDOW,
  avgWindow = ELEVATION_AVG_WINDOW,
): number[] {
  const mw = windowForInterval(medianWindow, intervalSeconds)
  const aw = windowForInterval(avgWindow, intervalSeconds)
  return movingAverage(medianFilter(values, mw), aw)
}

export function smoothElevationStream<T extends { time?: string | number | null; ele: number }>(
  elevations: readonly T[],
  medianWindow = ELEVATION_MEDIAN_WINDOW,
  avgWindow = ELEVATION_AVG_WINDOW,
): T[] {
  if (elevations.length === 0) return []
  const values = elevations.map((w) => Number(w.ele))
  if (values.some((v) => !Number.isFinite(v))) return [...elevations]
  const interval = sampleIntervalSeconds(elevations)
  const smoothed = smoothElevationValues(values, interval, medianWindow, avgWindow)
  return elevations.map((w, i) => ({ ...w, ele: smoothed[i]! }))
}

export function sumElevationDeltas(
  elevations: readonly { ele: number }[],
  threshold = ELEVATION_THRESHOLD,
): { gain: number; loss: number } {
  let gain = 0
  let loss = 0
  for (let i = 1; i < elevations.length; i += 1) {
    const diff = elevations[i]!.ele - elevations[i - 1]!.ele
    if (diff > threshold) gain += diff
    else if (diff < -threshold) loss -= diff
  }
  return { gain, loss }
}

export function computeElevationGainAndLoss(
  elevations: readonly { time?: string | number | null; ele: number }[],
  medianWindow = ELEVATION_MEDIAN_WINDOW,
  avgWindow = ELEVATION_AVG_WINDOW,
  threshold = ELEVATION_THRESHOLD,
): { gain: number | null; loss: number | null } {
  if (elevations.length === 0) return { gain: null, loss: null }
  const values = elevations.map((w) => Number(w.ele))
  if (values.some((v) => !Number.isFinite(v))) return { gain: null, loss: null }
  const filtered = smoothElevationValues(
    values,
    sampleIntervalSeconds(elevations),
    medianWindow,
    avgWindow,
  )
  return sumElevationDeltas(
    filtered.map((ele) => ({ ele })),
    threshold,
  )
}

export function calculatePaceFromDuration(distance: number, durationSeconds: number): number {
  if (distance === 0 || durationSeconds <= 0) return 0
  return durationSeconds / distance
}

/**
 * Expands timed `(waypoint, value)` entries into a 1 Hz series matching `computation._series_1hz`.
 * Gaps `<= 30s` hold the previous value; larger gaps (pauses) hold for 1s.
 */
export function resampleSeries1Hz(
  entries: ReadonlyArray<{ time?: string | number | null; value: number }>,
): number[] {
  if (entries.length === 0) return []
  const fallback = entries.slice(0, SERIES_MAX_RESAMPLED_SECONDS).map((e) => e.value)
  const times: number[] = []
  let hasString = false
  let hasNumber = false

  for (const entry of entries) {
    if (entry.time === null || entry.time === undefined) return fallback
    if (typeof entry.time === 'number') {
      if (!Number.isFinite(entry.time)) return fallback
      hasNumber = true
      times.push(entry.time)
    } else if (typeof entry.time === 'string') {
      const ms = parseTimestampMs(entry.time)
      if (ms === null) return fallback
      hasString = true
      times.push(ms / 1000)
    } else {
      return fallback
    }
  }
  if (hasString && hasNumber) return fallback

  const ordered = entries
    .map((e, i) => ({ at: times[i]!, value: e.value }))
    .sort((a, b) => a.at - b.at)
  const start = ordered[0]!.at
  const timed = ordered.map((item) => ({ at: item.at - start, value: item.value }))
  if (timed.some((item) => !Number.isFinite(item.at))) return fallback

  const series: number[] = []
  for (let i = 0; i < timed.length - 1; i += 1) {
    const remaining = SERIES_MAX_RESAMPLED_SECONDS - series.length - 1
    if (remaining <= 0) break
    const cur = timed[i]!
    const next = timed[i + 1]!
    const gap = Math.max(Math.round(next.at) - Math.round(cur.at), 0)
    if (gap === 0) continue
    const repeat = Math.min(gap <= SERIES_MAX_SAMPLE_GAP_SECONDS ? gap : 1, remaining)
    for (let r = 0; r < repeat; r += 1) {
      series.push(cur.value)
    }
  }
  if (timed.length > 0 && series.length < SERIES_MAX_RESAMPLED_SECONDS) {
    series.push(timed[timed.length - 1]!.value)
  }
  return series
}

export function calculateAvgAndMax<T extends Record<string, unknown>>(
  data: readonly T[],
  streamType: string,
  excludeZeros = false,
): { avg: number; max: number } {
  const entries: Array<{ time?: string | number | null; value: number }> = []
  for (const wp of data) {
    const raw = wp[streamType]
    if (raw === null || raw === undefined || typeof raw === 'boolean') continue
    const value = Number(raw)
    if (!Number.isFinite(value)) return { avg: 0, max: 0 }
    entries.push({ time: wp.time as string | number | null | undefined, value })
  }
  if (entries.length === 0) return { avg: 0, max: 0 }

  let series = resampleSeries1Hz(entries)
  let values = entries.map((e) => e.value)
  if (excludeZeros || streamType === 'hr') {
    series = series.filter((v) => v !== 0)
    values = values.filter((v) => v !== 0)
  }
  const avg = series.length > 0 ? series.reduce((acc, v) => acc + v, 0) / series.length : 0
  const max = values.length > 0 ? values.reduce((m, v) => (v > m ? v : m), -Infinity) : 0
  return { avg, max }
}

export function calculateRobustMax(values: readonly number[], window = 5): number {
  if (values.length === 0) return 0
  if (values.length < window) {
    return values.reduce((m, v) => (v > m ? v : m), -Infinity)
  }
  let best = -Infinity
  for (let i = 0; i <= values.length - window; i += 1) {
    const med = medianOf(values.slice(i, i + window))
    if (med > best) best = med
  }
  return best
}

/** Coggan Normalized Power (30s rolling mean over 1Hz resampled power, 4th-power root). */
export function calculateNormalizedPower(
  data: ReadonlyArray<{ time?: string | number | null; power?: number | null }>,
): number {
  const entries: Array<{ time?: string | number | null; value: number }> = []
  for (const wp of data) {
    if (wp.power === null || wp.power === undefined) continue
    const watts = Number(wp.power)
    if (!Number.isFinite(watts)) continue
    entries.push({ time: wp.time, value: Math.max(watts, 0) })
  }
  if (entries.length === 0) return 0

  const series = resampleSeries1Hz(entries)
  if (series.length === 0) return 0
  if (series.length < NP_ROLLING_WINDOW_SECONDS) {
    return series.reduce((a, b) => a + b, 0) / series.length
  }

  const prefix = new Float64Array(series.length + 1)
  for (let i = 0; i < series.length; i += 1) {
    prefix[i + 1] = prefix[i]! + series[i]!
  }
  const w = NP_ROLLING_WINDOW_SECONDS
  let fourthSum = 0
  const count = prefix.length - w
  for (let end = w; end < prefix.length; end += 1) {
    const avg = (prefix[end]! - prefix[end - w]!) / w
    fourthSum += avg ** 4
  }
  return (fourthSum / count) ** 0.25
}

export function calculatePowerMetrics(
  powerWaypoints: ReadonlyArray<{ time?: string | number | null; power: number }>,
): { avgPower: number; maxPower: number; normalizedPower: number } {
  const { avg, max } = calculateAvgAndMax(powerWaypoints, 'power')
  const np = calculateNormalizedPower(powerWaypoints)
  return { avgPower: avg, maxPower: max, normalizedPower: np }
}

/** Best average power over standard durations (1s..3600s), matching `activity_power_bests/curve.py`. */
export function computePowerBests(
  waypoints: ReadonlyArray<{ time?: string | number | null; power?: number | null }>,
): Record<number, number> {
  const maxDuration = POWER_BEST_DURATIONS_SECONDS[POWER_BEST_DURATIONS_SECONDS.length - 1]!
  const dtPoints: Array<{ ms: number; watts: number }> = []
  const numPoints: Array<{ sec: number; watts: number }> = []

  for (const wp of waypoints) {
    if (wp.power === null || wp.power === undefined || !Number.isFinite(wp.power)) continue
    const watts = Math.max(Number(wp.power), 0)
    if (typeof wp.time === 'number' && Number.isFinite(wp.time)) {
      numPoints.push({ sec: wp.time, watts })
    } else if (typeof wp.time === 'string') {
      const ms = parseTimestampMs(wp.time)
      if (ms !== null) dtPoints.push({ ms, watts })
    }
  }

  let samples: Array<{ at: number; watts: number }> = []
  if (dtPoints.length > 0 && dtPoints.length >= numPoints.length) {
    dtPoints.sort((a, b) => a.ms - b.ms)
    const start = dtPoints[0]!.ms
    samples = dtPoints.map((p) => ({ at: (p.ms - start) / 1000, watts: p.watts }))
  } else if (numPoints.length > 0) {
    numPoints.sort((a, b) => a.sec - b.sec)
    const start = numPoints[0]!.sec
    samples = numPoints
      .map((p) => ({ at: p.sec - start, watts: p.watts }))
      .filter((p) => Number.isFinite(p.at))
  }
  if (samples.length === 0) return {}

  const seconds: number[] = []
  for (let i = 0; i < samples.length - 1; i += 1) {
    const remaining = SERIES_MAX_RESAMPLED_SECONDS - seconds.length - 1
    if (remaining <= 0) break
    const cur = samples[i]!
    const next = samples[i + 1]!
    const rawGap = Math.max(Math.round(next.at) - Math.round(cur.at), 0)
    const gap = Math.min(rawGap, maxDuration, remaining)
    const held = rawGap <= SERIES_MAX_SAMPLE_GAP_SECONDS ? gap : Math.min(gap, 1)
    for (let h = 0; h < held; h += 1) seconds.push(cur.watts)
    for (let z = held; z < gap; z += 1) seconds.push(0)
  }
  if (samples.length > 0 && seconds.length < SERIES_MAX_RESAMPLED_SECONDS) {
    seconds.push(samples[samples.length - 1]!.watts)
  }
  if (!seconds.some((v) => v > 0)) return {}

  const prefix = new Float64Array(seconds.length + 1)
  for (let i = 0; i < seconds.length; i += 1) {
    prefix[i + 1] = prefix[i]! + seconds[i]!
  }

  const bests: Record<number, number> = {}
  for (const duration of POWER_BEST_DURATIONS_SECONDS) {
    if (duration > seconds.length) break
    let best = 0
    for (let end = duration; end < prefix.length; end += 1) {
      const sum = prefix[end]! - prefix[end - duration]!
      if (sum > best) best = sum
    }
    bests[duration] = Math.round(best / duration)
  }
  return bests
}

export function doubleRunningCadence(cadence: number | null, fractional = 0): number | null {
  if (cadence === null) return null
  return Math.round((cadence + (fractional || 0)) * 2)
}

export function doubleCadenceWaypoints<T extends { cad: number }>(waypoints: readonly T[]): T[] {
  return waypoints.map((wp) => ({ ...wp, cad: Math.round(wp.cad * 2) }))
}

export function pauseThresholdSeconds(timesMs: readonly number[]): number {
  const positiveGaps: number[] = []
  for (let i = 1; i < timesMs.length; i += 1) {
    const gap = (timesMs[i]! - timesMs[i - 1]!) / 1000
    if (gap > 0) positiveGaps.push(gap)
  }
  if (positiveGaps.length < PAUSE_DETECTION_MIN_GAPS_FOR_MEDIAN) {
    return PAUSE_DETECTION_THRESHOLD_SECONDS
  }
  return Math.max(
    PAUSE_DETECTION_THRESHOLD_SECONDS,
    PAUSE_DETECTION_SAMPLING_FACTOR * medianOf(positiveGaps),
  )
}

export function computeMovingTimeFromTimes(timesMs: readonly number[]): number {
  if (timesMs.length < 2) return 0
  const threshold = pauseThresholdSeconds(timesMs)
  let moving = 0
  let baseline = timesMs[0]!
  for (let i = 1; i < timesMs.length; i += 1) {
    const t = timesMs[i]!
    const delta = (t - baseline) / 1000
    if (delta <= 0) continue
    if (delta <= threshold) moving += delta
    baseline = t
  }
  return moving
}

export function computeDistanceFromWaypoints(
  waypoints: ReadonlyArray<{ lat: number; lon: number; segment_start?: boolean }>,
): number {
  let total = 0
  for (let i = 1; i < waypoints.length; i += 1) {
    const prev = waypoints[i - 1]!
    const cur = waypoints[i]!
    if (cur.segment_start) continue
    total += geodesicDistanceMeters(prev.lat, prev.lon, cur.lat, cur.lon)
  }
  return total
}

export interface ComputedTrainingLoad {
  load: number
  intensityFactor: number | null
  source: 'power' | 'heart_rate'
}

function banisterTrimp(minutes: number, reserve: number): number {
  return minutes * reserve * 0.64 * Math.exp(1.92 * reserve)
}

/** Computes a single ride's training load (power TSS or HR TRIMP scaled to TSS). */
export function computeRideLoad(
  ride: { timerSeconds: number; normalizedPower: number | null; averageHr: number | null },
  athlete: { ftp: number | null; maxHr: number | null; restingHr: number },
): ComputedTrainingLoad | null {
  if (ride.timerSeconds <= 0) return null
  if (athlete.ftp && ride.normalizedPower) {
    const intensity = ride.normalizedPower / athlete.ftp
    const load = (ride.timerSeconds / 3600) * intensity * intensity * 100
    const intensityFactor = roundHalfEven((ride.normalizedPower * 100) / athlete.ftp) / 100
    return { load, intensityFactor, source: 'power' }
  }
  if (athlete.maxHr && ride.averageHr && athlete.maxHr > athlete.restingHr) {
    const span = athlete.maxHr - athlete.restingHr
    const thresholdBpm = THRESHOLD_HEART_RATE_SHARE * athlete.maxHr - athlete.restingHr
    if (thresholdBpm <= 0) return null
    const threshold = thresholdBpm / span
    const thresholdTrimp = banisterTrimp(60, threshold)
    if (thresholdTrimp <= 0) return null
    const reserve = Math.min(Math.max(ride.averageHr - athlete.restingHr, 0) / span, 1.0)
    const load = (100 * banisterTrimp(ride.timerSeconds / 60, reserve)) / thresholdTrimp
    return { load, intensityFactor: null, source: 'heart_rate' }
  }
  return null
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + deltaDays * 86_400_000
  return new Date(ms).toISOString().slice(0, 10)
}

export interface TrainingLoadDayResult {
  date: string
  load: number
  fitness: number
  fatigue: number
  form: number
}

/** Computes daily CTL (42d), ATL (7d), and TSB (yesterday's CTL - ATL) over `[start, end]`. */
export function computeDailyTrainingLoads(
  loadsByDate: ReadonlyMap<string, number>,
  startDate: string,
  endDate: string,
): TrainingLoadDayResult[] {
  let first = startDate
  for (const day of loadsByDate.keys()) {
    if (day < first) first = day
  }
  let fitness = 0
  let fatigue = 0
  const days: TrainingLoadDayResult[] = []
  let day = first
  while (day <= endDate) {
    const load = loadsByDate.get(day) ?? 0
    const form = fitness - fatigue
    fitness += (load - fitness) / TRAINING_FITNESS_DAYS
    fatigue += (load - fatigue) / TRAINING_FATIGUE_DAYS
    if (day >= startDate) {
      days.push({
        date: day,
        load: roundHalfEven(load * 10) / 10,
        fitness: roundHalfEven(fitness * 10) / 10,
        fatigue: roundHalfEven(fatigue * 10) / 10,
        form: roundHalfEven(form * 10) / 10,
      })
    }
    if (day === endDate) break
    day = addDaysIso(day, 1)
  }
  return days
}

/** Computes the Eddington number over daily distances already in the counting unit. */
export function eddingtonNumber(dayDistances: readonly number[]): number {
  const ordered = [...dayDistances].sort((a, b) => b - a)
  let num = 0
  for (let i = 0; i < ordered.length; i += 1) {
    const target = i + 1
    if (ordered[i]! >= target) num = target
    else break
  }
  return num
}

export interface EddingtonScoreResult {
  unit: 'km' | 'mi'
  number: number
  next_target: number
  days_at_next: number
  days_needed: number
  days_at_least: number[]
}

export function computeEddingtonScore(
  dayMeters: readonly number[],
  unit: 'km' | 'mi',
): EddingtonScoreResult {
  const divisor = unit === 'km' ? 1000.0 : 1609.344
  const distances = dayMeters.map((m) => m / divisor)
  const num = eddingtonNumber(distances)
  const target = num + 1
  const atTarget = distances.filter((d) => d >= target).length
  const top = distances.reduce((m, d) => (d > m ? d : m), 0)
  const rawSpan = Math.max(num + 20, 1)
  const span = top > 0 ? Math.min(rawSpan, Math.floor(top) + 1) : 0
  const daysAtLeast: number[] = []
  for (let n = 1; n <= span; n += 1) {
    daysAtLeast.push(distances.filter((d) => d >= n).length)
  }
  return {
    unit,
    number: num,
    next_target: target,
    days_at_next: atTarget,
    days_needed: Math.max(target - atTarget, 0),
    days_at_least: daysAtLeast,
  }
}

const EXPLORER_N = 1 << EXPLORER_ZOOM
const EXPLORER_MAX_LAT = 85.05112878

/** Fractional zoom-14 tile coordinates of `(lon, lat)`. */
export function lonLatToTile(lon: number, lat: number): [number, number] {
  const clampedLat = Math.max(-EXPLORER_MAX_LAT, Math.min(EXPLORER_MAX_LAT, lat))
  const x = ((lon + 180.0) / 360.0) * EXPLORER_N
  const rad = (clampedLat * Math.PI) / 180
  const y = ((1.0 - Math.asinh(Math.tan(rad)) / Math.PI) / 2.0) * EXPLORER_N
  return [Math.min(Math.max(x, 0), EXPLORER_N - 1e-9), Math.min(Math.max(y, 0), EXPLORER_N - 1e-9)]
}

function tileKey(x: number, y: number): string {
  return `${x}:${y}`
}

function parseTileKey(key: string): [number, number] {
  const sep = key.indexOf(':')
  return [Number(key.slice(0, sep)), Number(key.slice(sep + 1))]
}

/** Zoom-14 explorer tiles traversed by an ordered `(lon, lat)` track, matching `explorer_service.py`. */
export function tilesOfTrack(points: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const tileSet = new Set<string>()
  let prev: [number, number] | null = null

  for (const [lon, lat] of points) {
    const cur = lonLatToTile(lon, lat)
    tileSet.add(tileKey(Math.floor(cur[0]), Math.floor(cur[1])))
    if (prev !== null) {
      const span = Math.max(Math.abs(cur[0] - prev[0]), Math.abs(cur[1] - prev[1]))
      if (span > 1.0 && span < EXPLORER_N / 2) {
        const steps = Math.ceil(span * 4)
        for (let i = 1; i < steps; i += 1) {
          const f = i / steps
          const ix = Math.floor(prev[0] + (cur[0] - prev[0]) * f)
          const iy = Math.floor(prev[1] + (cur[1] - prev[1]) * f)
          tileSet.add(tileKey(ix, iy))
        }
      }
    }
    prev = cur
  }

  return Array.from(tileSet, parseTileKey).sort((a, b) => a[0] - b[0] || a[1] - b[1])
}

/** Computes VeloViewer max cluster and max square from zoom-14 explorer tiles. */
export function analyzeExplorerTiles(tiles: ReadonlyArray<[number, number]>): {
  tiles: Array<[number, number]>
  clusterTiles: Array<[number, number]>
  square: { x: number; y: number; size: number } | null
} {
  const uniqueSet = new Set<string>()
  for (const [x, y] of tiles) uniqueSet.add(tileKey(x, y))
  const uniqueTiles = Array.from(uniqueSet, parseTileKey).sort((a, b) => a[0] - b[0] || a[1] - b[1])

  // Max cluster: largest 4-connected component of interior tiles (all 4 neighbors explored).
  const inner = new Set<string>()
  for (const [x, y] of uniqueTiles) {
    if (
      uniqueSet.has(tileKey(x - 1, y)) &&
      uniqueSet.has(tileKey(x + 1, y)) &&
      uniqueSet.has(tileKey(x, y - 1)) &&
      uniqueSet.has(tileKey(x, y + 1))
    ) {
      inner.add(tileKey(x, y))
    }
  }
  let bestCluster = new Set<string>()
  const seen = new Set<string>()
  for (const start of inner) {
    if (seen.has(start)) continue
    const group = new Set<string>([start])
    seen.add(start)
    const queue = [start]
    for (let q = 0; q < queue.length; q += 1) {
      const [x, y] = parseTileKey(queue[q]!)
      const neighbors = [tileKey(x - 1, y), tileKey(x + 1, y), tileKey(x, y - 1), tileKey(x, y + 1)]
      for (const n of neighbors) {
        if (inner.has(n) && !seen.has(n)) {
          seen.add(n)
          group.add(n)
          queue.push(n)
        }
      }
    }
    if (group.size > bestCluster.size) {
      bestCluster = group
    }
  }

  // Max square via DP ordered by (y, x).
  let square: { x: number; y: number; size: number } | null = null
  if (uniqueTiles.length > 0) {
    const byRow = [...uniqueTiles].sort((a, b) => a[1] - b[1] || a[0] - b[0])
    const side = new Map<string, number>()
    let best = { x: 0, y: 0, size: 0 }
    for (const [x, y] of byRow) {
      const s =
        1 +
        Math.min(
          side.get(tileKey(x - 1, y)) ?? 0,
          side.get(tileKey(x, y - 1)) ?? 0,
          side.get(tileKey(x - 1, y - 1)) ?? 0,
        )
      side.set(tileKey(x, y), s)
      if (s > best.size) {
        best = { x: x - s + 1, y: y - s + 1, size: s }
      }
    }
    square = best
  }

  const clusterTiles = Array.from(bestCluster, parseTileKey).sort(
    (a, b) => a[0] - b[0] || a[1] - b[1],
  )
  return { tiles: uniqueTiles, clusterTiles, square }
}

export interface GpsTrack {
  points: [number, number][]
  breaks: number[]
}

/** Cache the segment boundaries alongside the fixes so older tracks can be replayed offline. */
export function gpsTrack(
  samples: readonly { lon: number; lat: number; time: string; segment_start?: boolean }[],
): GpsTrack {
  const times = samples.map((p) => parseTimestampMs(p.time) ?? Number.NaN)
  const threshold = pauseThresholdSeconds(times) * 1000
  const breaks: number[] = []
  const points: [number, number][] = []
  for (const [i, p] of samples.entries()) {
    const count = points.length
    if (
      count &&
      (p.segment_start || times[i]! - times[i - 1]! > threshold) &&
      breaks.at(-1) !== count
    )
      breaks.push(count)
    if (isValidGpsPoint(p.lat, p.lon)) points.push([p.lon, p.lat])
  }
  if (breaks.at(-1) === points.length) breaks.pop()
  return { points, breaks }
}

/** Reserve recorded segment ends first, including the exact endpoints used as privacy centres. */
export function simplifyGpsTrack(track: GpsTrack, max: number): GpsTrack {
  if (track.points.length < 2) return track
  let segments = [0, ...track.breaks].map((start, i) => ({
    start,
    size: (track.breaks[i] ?? track.points.length) - start,
  }))
  const endpoints = () => segments.reduce((sum, { size }) => sum + Math.min(size, 2), 0)
  let reserved = endpoints()
  if (reserved > max) {
    // Keep whole runs across the ride, including the first and last. Never join skipped runs.
    const count = Math.floor(max / 2)
    if (count < 2) return { points: [track.points[0]!, track.points.at(-1)!], breaks: [1] }
    segments = Array.from(
      { length: count },
      (_, i) => segments[Math.floor((i * (segments.length - 1)) / (count - 1))]!,
    )
    reserved = endpoints()
  }

  let remaining = segments.reduce((sum, { size }) => sum + size, 0)
  const points: [number, number][] = []
  const breaks: number[] = []
  for (const { start, size } of segments) {
    const available = max - points.length
    reserved -= Math.min(size, 2)
    const budget = Math.min(
      available - reserved,
      Math.max(2, Math.floor((available * size) / remaining)),
    )
    if (points.length) breaks.push(points.length)
    points.push(...resampleTrackByDistance(track.points.slice(start, start + size), budget))
    remaining -= size
  }
  return { points, breaks }
}

/** Resamples an uninterrupted GPS segment by distance, matching heatmap_service._resample_by_distance. */
function resampleTrackByDistance(
  points: [number, number][],
  maxPoints: number,
): [number, number][] {
  if (points.length < 2) return points
  const cumulative = new Float64Array(points.length)
  for (let i = 1; i < points.length; i += 1) {
    const [lon0, lat0] = points[i - 1]!
    const [lon1, lat1] = points[i]!
    cumulative[i] = cumulative[i - 1]! + haversineMeters(lon0, lat0, lon1, lat1)
  }
  const total = cumulative[points.length - 1]!
  if (total <= 0 || maxPoints <= 2) return [points[0]!, points.at(-1)!]
  const intervals = Math.max(1, Math.min(maxPoints - 1, Math.floor(total / MIN_POINT_SPACING_M)))
  const spacing = total / intervals
  const out = [points[0]!]
  let seg = 0
  for (let k = 1; k < intervals; k += 1) {
    const target = Math.min(total, k * spacing)
    while (seg < points.length - 2 && cumulative[seg + 1]! < target) {
      seg += 1
    }
    const span = cumulative[seg + 1]! - cumulative[seg]!
    const f = span <= 0 ? 0 : (target - cumulative[seg]!) / span
    const [lon0, lat0] = points[seg]!
    const [lon1, lat1] = points[seg + 1]!
    out.push([
      Math.round((lon0 + (lon1 - lon0) * f) * 1e5) / 1e5,
      Math.round((lat0 + (lat1 - lat0) * f) * 1e5) / 1e5,
    ])
  }
  out.push(points.at(-1)!)
  return out
}

export interface HrZoneDto {
  percent: number
  hr: string
  time_seconds: number
}

export interface HrZoneBreakdownDto {
  zone_1: HrZoneDto
  zone_2: HrZoneDto
  zone_3: HrZoneDto
  zone_4: HrZoneDto
  zone_5: HrZoneDto
}

/** Resolve the stored maximum or 220 minus completed years in the rider's timezone. */
export function resolveMaxHeartRate(
  maxHr: number | null,
  birthdate: string | null,
  timezone: string | null,
  localDay?: string,
): number | null {
  if (maxHr) return maxHr
  if (!birthdate) return null
  const today = localDay ?? toLocalDateString(new Date().toISOString(), timezone || 'UTC')
  const years = Number(today.slice(0, 4)) - Number(birthdate.slice(0, 4))
  const age = today.slice(5) < birthdate.slice(5) ? years - 1 : years
  return 220 - age
}

const MAX_HR_GAP_SECONDS = 10

/**
 * Computes five heart rate zones matching `activity_streams/hr_zones.py`.
 *
 * @param waypoints - Sample times in UTC or seconds from the start.
 * @param maxHeartRate - Heart rate reference for the zone boundaries.
 * @param totalTimerTime - Upper bound on covered seconds, if recorded.
 * @returns Covered seconds and percentages, or only percentages for untimed data.
 * @throws Never.
 */
export function computeHrZoneBreakdown(
  waypoints: ReadonlyArray<{
    hr?: number | null
    time?: string | number | null
    segment_start?: boolean
  }>,
  maxHeartRate: number | null,
  totalTimerTime: number | null,
): HrZoneBreakdownDto | null {
  if (!maxHeartRate || maxHeartRate <= 0 || waypoints.length === 0) return null

  const z1 = maxHeartRate * 0.6
  const z2 = maxHeartRate * 0.7
  const z3 = maxHeartRate * 0.8
  const z4 = maxHeartRate * 0.9

  const counts = [0, 0, 0, 0, 0]
  const samples: Array<{ at: number; zone: number | null; segmentStart: boolean }> = []
  for (const { hr, time, segment_start } of waypoints) {
    let zone = null
    if (typeof hr === 'number' && Number.isFinite(hr) && hr > 0) {
      zone = hr < z1 ? 0 : hr < z2 ? 1 : hr < z3 ? 2 : hr < z4 ? 3 : 4
      counts[zone]!++
    }
    const ms = parseTimestampMs(time)
    if (ms !== null) samples.push({ at: ms / 1000, zone, segmentStart: Boolean(segment_start) })
  }

  // Missing readings end the preceding interval. At a repeated timestamp only the last sample counts.
  samples.sort((a, b) => a.at - b.at)
  const seconds = [0, 0, 0, 0, 0]
  for (let i = 0; i < samples.length; i++) {
    const { zone, at } = samples[i]!
    if (zone === null) continue
    const next = samples[i + 1]
    const gap = next ? next.at - at : 1
    const duration = next?.segmentStart ? Math.min(1, gap) : gap
    seconds[zone]! += duration <= MAX_HR_GAP_SECONDS ? duration : 1
  }

  const covered = seconds.reduce((a, b) => a + b, 0)
  const weights = covered ? seconds : counts
  const total = weights.reduce((a, b) => a + b, 0)
  if (!total) return null
  const limit = Math.min(covered, Math.max(0, totalTimerTime ?? covered))
  const pcts = weights.map((w) => Math.round((w * 10000) / total) / 100)
  // Cumulative rounding keeps all five integer durations within the same timer budget.
  let cumulative = 0
  let previous = 0
  const times = weights.map((w) => {
    cumulative += w
    const boundary = Math.round((cumulative * limit) / total)
    const duration = boundary - previous
    previous = boundary
    return duration
  })

  return {
    zone_1: { percent: pcts[0]!, hr: `< ${Math.ceil(z1)}`, time_seconds: times[0]! },
    zone_2: {
      percent: pcts[1]!,
      hr: `${Math.ceil(z1)} - ${Math.ceil(z2) - 1}`,
      time_seconds: times[1]!,
    },
    zone_3: {
      percent: pcts[2]!,
      hr: `${Math.ceil(z2)} - ${Math.ceil(z3) - 1}`,
      time_seconds: times[2]!,
    },
    zone_4: {
      percent: pcts[3]!,
      hr: `${Math.ceil(z3)} - ${Math.ceil(z4) - 1}`,
      time_seconds: times[3]!,
    },
    zone_5: { percent: pcts[4]!, hr: `>= ${Math.ceil(z4)}`, time_seconds: times[4]! },
  }
}

/**
 * Averages a series into at most `points` equal shares of its samples, as the backend's
 * `downsample_series` does: shares follow sample positions, a share without a number is `null`,
 * and fewer than two numbers give an empty outline.
 *
 * @param values - One reading per sample; `null` where the sample has none.
 * @param points - The most entries to return.
 * @returns The rounded mean of each share, oldest first.
 */
export function downsampleSeries(
  values: ReadonlyArray<number | null>,
  points: number,
): Array<number | null> {
  if (values.filter((value) => value !== null).length < 2) return []
  const count = Math.min(points, values.length)
  const shares: Array<number | null> = []
  for (let index = 0; index < count; index += 1) {
    const share = values
      .slice(
        Math.floor((index * values.length) / count),
        Math.floor(((index + 1) * values.length) / count),
      )
      .filter((value): value is number => value !== null)
    shares.push(
      share.length ? roundHalfEven(share.reduce((a, b) => a + b, 0) / share.length) : null,
    )
  }
  return shares
}

/** Python's `round`: halves go to the even neighbour, so both engines agree on every mean. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value)
  const diff = value - floor
  if (diff > 0.5) return floor + 1
  if (diff < 0.5) return floor
  return floor % 2 === 0 ? floor : floor + 1
}
