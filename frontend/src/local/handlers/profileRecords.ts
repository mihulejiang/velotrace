import { isValidGpsPoint } from '@/utils/validation'
import { formatUtcIso, parseTimestampMs } from '../compute/metrics'
import { sha256Hex } from '../db/crypto'
import type { ActivityStreamsBundle, LocalDatabase } from '../db/database'
import type { SqlRow, SqlValue } from '../db/driver'
import { fileSessionKey, type deriveStreamMetrics } from '../parsers/activityParsers'
import { ZipFormatError } from '../parsers/zipReader'

// Only these tables and columns cross the backup boundary. Device and sync credentials stay local.
export const columns = {
  gears: `id user_id version gear_type nickname brand model active acquired_on initial_distance
    purchase_value strava_gear_id garminconnect_gear_id created_at updated_at sync_seq
    field_clocks_json`.split(/\s+/),
  gear_components: `id user_id gear_id version type brand model purchase_date retired_date active
    expected_usage purchase_value created_at updated_at sync_seq field_clocks_json`.split(/\s+/),
  user_profile: `id version name username email city birthdate gender units weight_units currency
    height weight_kg max_hr ftp preferred_language first_day_of_week timezone photo_path
    preferences_json privacy_json default_gear_json sync_seq updated_at field_clocks_json`.split(
    /\s+/,
  ),
  goals: `id user_id version interval activity_type goal_type goal_calories
    goal_activities_number goal_distance goal_elevation goal_duration created_at
    updated_at sync_seq field_clocks_json`.split(/\s+/),
  health_targets:
    `id user_id version sleep_seconds steps weight_kg fasting_seconds water_ml poop_count
    updated_at sync_seq field_clocks_json`.split(/\s+/),
  health_weight: `id user_id version date weight_kg bmi body_fat_percent body_water_percent
    bone_mass_kg muscle_mass_kg physique_rating visceral_fat metabolic_age source updated_at
    sync_seq field_clocks_json`.split(/\s+/),
  health_sleep: `id user_id version date total_sleep_seconds deep_sleep_seconds light_sleep_seconds
    rem_sleep_seconds awake_seconds resting_heart_rate avg_spo2 avg_respiration hrv_status
    avg_skin_temp_deviation sleep_score sleep_stages_json sleep_extra_json source updated_at sync_seq
    field_clocks_json`.split(/\s+/),
  health_steps: `id user_id version date steps source updated_at sync_seq field_clocks_json`.split(
    /\s+/,
  ),
  health_water:
    `id user_id version date amount_ml source updated_at sync_seq field_clocks_json`.split(/\s+/),
  health_fasting:
    `id user_id version fast_start_time fast_end_time fasting_type target_duration_seconds
    actual_duration_seconds status notes source updated_at sync_seq field_clocks_json`.split(/\s+/),
  health_poop: `id user_id version date_time bristol_type color notes source updated_at sync_seq
    field_clocks_json`.split(/\s+/),
  activities: `id dedup_key version user_id name description private_notes activity_type visibility
    is_hidden gear_id start_time end_time timezone local_date city town country distance
    total_elapsed_time total_timer_time elevation_gain elevation_loss pace average_speed
    max_speed average_hr max_hr average_power max_power normalized_power average_cad
    max_cad calories total_cycles workout_feeling workout_rpe tracker_manufacturer
    tracker_model strava_activity_id garminconnect_activity_id privacy_json raw_file_hash
    raw_file_ext raw_file_name stream_hash has_gps route_preview_json created_at
    updated_at sync_seq field_clocks_json`.split(/\s+/),
  activity_laps: `id activity_id lap_index start_time start_position_lat start_position_long
    end_position_lat end_position_long total_elapsed_time total_timer_time total_distance
    total_calories total_cycles avg_heart_rate max_heart_rate avg_cadence max_cadence
    avg_power max_power normalized_power total_ascent total_descent enhanced_avg_pace
    enhanced_avg_speed enhanced_max_pace enhanced_max_speed intensity sync_seq updated_at`.split(
    /\s+/,
  ),
  activity_exercise_titles: ['id', 'exercise_category', 'exercise_name', 'wkt_step_name'],
  activity_sets: `id activity_id start_time duration repetitions weight set_type category
    category_subtype`.split(/\s+/),
  activity_workout_steps: `id activity_id message_index duration_type duration_value target_type
    target_value intensity notes exercise_category exercise_name exercise_weight weight_display_unit
    secondary_target_value`.split(/\s+/),
  activity_media: `id activity_id content_hash mime_type file_path taken_at lat lon width height
    created_at updated_at sync_seq`.split(/\s+/),
  footprint_photos: `id activity_id content_hash source_hash mime_type file_path latitude longitude
    taken_at taken_local width height created_at updated_at sync_seq`.split(/\s+/),
  activity_power_bests: `activity_id duration_seconds watts`.split(/\s+/),
  explorer_tiles: `activity_id tile_x tile_y`.split(/\s+/),
}

export type Table = keyof typeof columns
export type Records = Partial<Record<Table, SqlRow[]>>
export const tables = Object.keys(columns) as Table[]
export const workoutTables = [
  'activity_exercise_titles',
  'activity_sets',
  'activity_workout_steps',
] as const

// Non-null business columns in the local schema. Metadata is shared by every table that has it.
const required: Record<Table, string[]> = {
  gears: ['gear_type', 'nickname', 'active'],
  gear_components: ['gear_id', 'type', 'brand', 'model', 'active'],
  user_profile: [
    'name',
    'username',
    'email',
    'gender',
    'units',
    'currency',
    'preferred_language',
    'first_day_of_week',
    'timezone',
    'preferences_json',
    'privacy_json',
    'default_gear_json',
  ],
  goals: ['interval', 'activity_type', 'goal_type'],
  health_targets: [],
  health_weight: ['date', 'weight_kg'],
  health_sleep: ['date'],
  health_steps: ['date', 'steps'],
  health_water: ['date', 'amount_ml'],
  health_fasting: ['fast_start_time', 'status'],
  health_poop: ['date_time'],
  activities: [
    'name',
    'activity_type',
    'visibility',
    'is_hidden',
    'start_time',
    'timezone',
    'local_date',
    'distance',
    'privacy_json',
    'has_gps',
  ],
  activity_laps: ['activity_id', 'lap_index'],
  activity_exercise_titles: ['exercise_category', 'exercise_name', 'wkt_step_name'],
  activity_sets: ['activity_id', 'duration', 'set_type'],
  activity_workout_steps: ['activity_id', 'message_index', 'duration_type'],
  activity_media: ['activity_id', 'content_hash', 'mime_type', 'file_path'],
  footprint_photos: ['content_hash', 'mime_type', 'file_path', 'latitude', 'longitude'],
  activity_power_bests: ['activity_id', 'duration_seconds', 'watts'],
  explorer_tiles: ['activity_id', 'tile_x', 'tile_y'],
}
const metadata = new Set([
  'id',
  'user_id',
  'version',
  'created_at',
  'updated_at',
  'sync_seq',
  'field_clocks_json',
])

export function requiredColumn(table: Table, field: string): boolean {
  return metadata.has(field) || required[table].includes(field)
}

/** Validate the optional weight metrics shared by manual writes and both backup formats. */
export function weightComposition(input: Record<string, unknown>, previous?: SqlRow) {
  const {
    physique_rating = previous?.physique_rating ?? null,
    visceral_fat = previous?.visceral_fat ?? null,
    metabolic_age = previous?.metabolic_age ?? null,
  } = input
  if (
    (physique_rating !== null &&
      (typeof physique_rating !== 'number' ||
        !Number.isInteger(physique_rating) ||
        physique_rating < 0)) ||
    (visceral_fat !== null &&
      (typeof visceral_fat !== 'number' ||
        !Number.isFinite(visceral_fat) ||
        visceral_fat < 0 ||
        visceral_fat > 100)) ||
    (metabolic_age !== null &&
      (typeof metabolic_age !== 'number' ||
        !Number.isInteger(metabolic_age) ||
        metabolic_age < 0 ||
        metabolic_age > 120))
  )
    return null
  return { physique_rating, visceral_fat, metabolic_age }
}

export function invalidBackup(reason: string): never {
  throw new ZipFormatError('invalid_zip', reason)
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function sqlValue(value: unknown): SqlValue {
  if (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value
  return invalidBackup('Invalid field in backup')
}

export function stringField(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) invalidBackup('Missing backup field')
  return value
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return invalidBackup('Malformed JSON in profile archive')
  }
}

export function jsonObject(value: unknown) {
  const result = parseJson(stringField(value))
  if (!isObject(result)) invalidBackup('Invalid profile settings')
  return result
}

/** Reserve exact IDs before matching each pre-existing activity at most once by its file key. */
export function indexActivities(existing: SqlRow[]) {
  const byId = new Map(existing.map((row) => [stringField(row.id), row]))
  const ids = new Set(byId.keys())
  const starts = new Set(
    existing.filter((row) => !Number(row.is_hidden)).map((row) => parseTimestampMs(row.start_time)),
  )
  const counted = new Set<number>()
  const strava = new Map(
    existing
      .filter((row) => row.strava_activity_id)
      .map((row) => [String(row.strava_activity_id), stringField(row.id)]),
  )
  const owners = new Map(existing.map((row) => [row.dedup_key, stringField(row.id)]))
  for (const row of existing) {
    if (row.raw_file_hash)
      owners.set(fileSessionKey('file:' + row.raw_file_hash, row.start_time), stringField(row.id))
  }
  const claimed = new Set<string>()
  const aliases = new Map<string, string>()
  function reserve(id: string) {
    if (byId.has(id)) claimed.add(id)
  }
  function add(row: SqlRow): boolean {
    const id = stringField(row.id)
    if (aliases.has(id)) return false
    const sourceId = row.strava_activity_id ? String(row.strava_activity_id) : null
    const source = sourceId && strava.get(sourceId)
    if (!ids.has(id) && source) {
      aliases.set(id, source)
      claimed.add(source)
      return false
    }
    if (row.dedup_key != null) {
      const key = stringField(row.dedup_key)
      const owner =
        owners.get(key) ??
        (key.startsWith('file:') && !key.slice(5).includes(':')
          ? owners.get(fileSessionKey(key, row.start_time))
          : undefined)
      if (owner && owner !== id) {
        if (!ids.has(id) && byId.has(owner) && !claimed.has(owner)) {
          aliases.set(id, owner)
          claimed.add(owner)
        } else {
          // Another archived activity owns the session. Keep this row and its own children.
          row.dedup_key = null
        }
      } else {
        owners.set(key, id)
      }
    }
    const localId = aliases.get(id) ?? id
    if (sourceId && !source) {
      const target = fileUpdates.get(localId) ?? byId.get(localId)
      if (!target?.strava_activity_id) {
        strava.set(sourceId, localId)
        if (target) fileUpdates.set(localId, { ...target, strava_activity_id: sourceId })
      }
    }
    if (ids.has(localId)) return false
    ids.add(id)
    const start = parseTimestampMs(row.start_time)
    // Only legacy archives without an explicit decision need same-batch inference.
    if (start !== null && !Number(row.is_hidden)) {
      const legacy = row.is_hidden == null
      row.is_hidden = Number(starts.has(start) || (legacy && counted.has(start)))
      if (!row.is_hidden && legacy) starts.add(start)
      counted.add(start)
    }
    return true
  }
  const rebuilt = { activity_power_bests: new Set<string>(), explorer_tiles: new Set<string>() }
  function rebuild(id: string, channels: Iterable<string>) {
    if (!byId.has(id)) return
    for (const channel of channels) {
      if (channel === 'power') rebuilt.activity_power_bests.add(id)
      if (channel === 'lat_lon') rebuilt.explorer_tiles.add(id)
    }
  }
  const fileUpdates = new Map<string, SqlRow>()
  const photoUpdates = new Map<string, SqlRow>()
  return { byId, ids, aliases, reserve, add, fileUpdates, photoUpdates, rebuilt, rebuild }
}

export type ActivityIndex = ReturnType<typeof indexActivities>

/** Match original photos even when another device has re-encoded their stored images. */
export async function indexFootprintPhotos(db: LocalDatabase) {
  const existing = await db.query(
    'SELECT id, content_hash, source_hash, file_path FROM footprint_photos',
  )
  const ids = new Map<SqlValue | undefined, SqlRow>()
  const hashes = new Map<SqlValue | undefined, SqlRow>()
  const sources = new Map<SqlValue | undefined, SqlRow>()
  function remember(row: SqlRow) {
    ids.set(row.id, row)
    hashes.set(row.content_hash, row)
    if (row.source_hash) sources.set(row.source_hash, row)
  }
  for (const row of existing) remember(row)
  function find(row: SqlRow) {
    return ids.get(row.id) ?? hashes.get(row.content_hash) ?? sources.get(row.source_hash)
  }
  const stored = new Set(existing)
  async function missing(row: SqlRow) {
    return stored.has(row) && !(await db.driver.existsFile(stringField(row.file_path)))
  }
  return { find, remember, missing }
}

/** Capture both files once for rollback, even when an activity spans multiple shards. */
export async function preserveStreams(
  db: LocalDatabase,
  id: string,
  originals: Map<string, Uint8Array | null>,
) {
  for (const path of [`streams/${id}.json.gz`, `streams/${id}.gps.json.gz`]) {
    if (!originals.has(path)) originals.set(path, await db.driver.readFile(path))
  }
}

export const streamTypes = [
  'heart_rate',
  'power',
  'cadence',
  'elevation',
  'speed',
  'pace',
  'lat_lon',
  'temperature',
] as const
const sampleKeys = {
  heart_rate: 'hr',
  power: 'power',
  cadence: 'cad',
  elevation: 'ele',
  speed: 'vel',
  pace: 'pace',
  lat_lon: 'lat',
  temperature: 'temp',
}

/** Add measured samples in time order, preserving values already recorded on the device. */
export function mergeStreamSamples(
  bundle: ActivityStreamsBundle,
  key: keyof ActivityStreamsBundle,
  waypoints: unknown[],
  start: string,
) {
  const field = sampleKeys[key]
  const previous =
    key === 'lat_lon'
      ? (bundle.lat_lon ?? []).filter(({ lat, lon }) => isValidGpsPoint(lat, lon))
      : (bundle[key] ?? []).filter((point: Record<string, unknown>) => point[field] != null)
  const times = new Set(previous.map((point) => parseTimestampMs(point.time)))
  const samples = []
  let gap = false
  const startMs = parseTimestampMs(start)!
  for (const point of waypoints) {
    if (!isObject(point)) invalidBackup('Invalid waypoint')
    let time = point.time
    if (typeof time === 'number') {
      const ms = startMs + time * 1000
      if (!Number.isFinite(new Date(ms).getTime())) invalidBackup('Invalid waypoint time')
      time = formatUtcIso(ms)
    }
    if (typeof time !== 'string') invalidBackup('Invalid waypoint time')
    const ms = parseTimestampMs(time)
    if (ms === null) invalidBackup('Invalid waypoint time')

    const value = point[field]
    // Omitted and null readings are gaps. Local bundles contain measured values only.
    if (point.segment_start === true) gap = true
    if (value == null || (key === 'lat_lon' && point.lon == null)) {
      if (key === 'heart_rate') gap = true
      continue
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) invalidBackup('Invalid waypoint')
    if (key === 'lat_lon') {
      if (typeof point.lon !== 'number' || !Number.isFinite(point.lon))
        invalidBackup('Invalid waypoint')
      if (!isValidGpsPoint(value, point.lon)) continue
    }
    if (times.has(ms)) continue
    times.add(ms)
    samples.push({ ...point, time, ...(gap ? { segment_start: true } : {}) })
    gap = false
  }
  if (!samples.length) return false
  // A repaired shard can fill a gap before samples already on the device.
  const merged = [...previous, ...samples]
  merged.sort((a, b) => parseTimestampMs(a.time)! - parseTimestampMs(b.time)!)
  Object.assign(bundle, { [key]: merged })
  return true
}

/** Merge decoded samples into an existing track. A null result means its files and hash are current. */
export async function mergeStreamBundle(
  db: LocalDatabase,
  row: SqlRow,
  bundle: ActivityStreamsBundle,
  incoming: ActivityStreamsBundle,
  originals: Map<string, Uint8Array | null>,
) {
  const id = stringField(row.id)
  const start = stringField(row.start_time)
  const changed = new Set<keyof ActivityStreamsBundle>()
  for (const key of streamTypes) {
    const points = incoming[key]
    if (points && mergeStreamSamples(bundle, key, points, start)) changed.add(key)
  }
  if (!changed.size && (await db.hasMatchingGpsFile(id, bundle))) {
    if (row.stream_hash) return null
    row.stream_hash = await sha256Hex(new TextEncoder().encode(JSON.stringify(bundle)))
  } else {
    await preserveStreams(db, id, originals)
    row.stream_hash = (await db.writeActivityStreams(id, bundle)).hash
  }
  return changed
}

/** Build the cached preview and index rows from one complete stream bundle. */
export function streamRecords(row: SqlRow, metrics: ReturnType<typeof deriveStreamMetrics>) {
  const id = stringField(row.id)
  const preview = metrics.routePreview ? JSON.stringify(metrics.routePreview) : null
  row.has_gps = Number(preview !== null)
  row.route_preview_json = preview
  const tiles = metrics.explorerTiles.map(([tile_x, tile_y]) => ({
    activity_id: id,
    tile_x,
    tile_y,
  }))
  const bests = Object.entries(metrics.powerBests).map(([duration, watts]) => ({
    activity_id: id,
    duration_seconds: Number(duration),
    watts,
  }))
  return { tiles, bests }
}
