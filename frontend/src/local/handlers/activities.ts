/**
 * Local API handlers for activity ingestion (`POST /activities/upload`), jobs (`GET /jobs/{id}`),
 * feed/list/search/detail/streams/effort-preview/laps/power-curve/download/edit/delete/bulk-edit,
 * and media.
 */

import type { ActivityType } from '@/features/activities/types'
import type { Schemas } from '@/types'

import {
  computeHrZoneBreakdown,
  downsampleSeries,
  EFFORT_PREVIEW_POINTS,
  PRODUCT_ACTIVITY_TYPES,
  resolveMaxHeartRate,
  RUNNING_CADENCE_TYPES,
  toLocalDateString,
} from '../compute/metrics'
import { type ActivityStreamsBundle, LOCAL_USER_ID } from '../db/database'
import type { SqlRow, SqlStatement } from '../db/driver'
import { parseFieldClocks, serializeFieldClocks, stampFieldClocks } from '../db/hlc'
import {
  ActivityParseError,
  fileSessionKey,
  type ParsedActivityPayload,
} from '../parsers/activityParsers'
import { parseActivityFileInWorker } from '../workers/parseClient'
import {
  asUploadedFile,
  buildPage,
  checkIfMatch,
  cleanupUnreferencedMediaFile,
  cleanupUnreferencedRawFile,
  jsonResponse,
  type LocalEngineContext,
  type LocalJobRecord,
  parseIntParam,
  preconditionFailedResponse,
  problemResponse,
  readFormData,
  readJsonBody,
  resolveLocalMediaUrl,
  versionedJsonResponse,
  withLocalWrite,
} from './httpHelpers'
import { buildPublicUserDto, getLocalProfileRow } from './profile'

export interface ActivityRow extends SqlRow {
  id: string
  dedup_key: string | null
  version: number
  user_id: string
  name: string
  description: string | null
  private_notes: string | null
  activity_type: string
  visibility: string
  is_hidden: number
  gear_id: string | null
  start_time: string
  end_time: string | null
  timezone: string
  local_date: string
  city: string | null
  town: string | null
  country: string | null
  distance: number
  total_elapsed_time: number | null
  total_timer_time: number | null
  elevation_gain: number | null
  elevation_loss: number | null
  pace: number | null
  average_speed: number | null
  max_speed: number | null
  average_hr: number | null
  max_hr: number | null
  average_power: number | null
  max_power: number | null
  normalized_power: number | null
  average_cad: number | null
  max_cad: number | null
  calories: number | null
  total_cycles: number | null
  workout_feeling: number | null
  workout_rpe: number | null
  tracker_manufacturer: string | null
  tracker_model: string | null
  strava_activity_id: string | null
  garminconnect_activity_id: number | null
  privacy_json: string
  raw_file_hash: string | null
  raw_file_ext: string | null
  raw_file_name: string | null
  stream_hash: string | null
  has_gps: number
  route_preview_json: string | null
  created_at: string
  updated_at: string
  sync_seq: number
  field_clocks_json: string
}

interface ActivityLapRow extends SqlRow {
  id: string
  activity_id: string
  lap_index: number
  start_time: string | null
  start_position_lat: number | null
  start_position_long: number | null
  end_position_lat: number | null
  end_position_long: number | null
  total_elapsed_time: number | null
  total_timer_time: number | null
  total_distance: number | null
  total_calories: number | null
  total_cycles: number | null
  avg_heart_rate: number | null
  max_heart_rate: number | null
  avg_cadence: number | null
  max_cadence: number | null
  avg_power: number | null
  max_power: number | null
  normalized_power: number | null
  total_ascent: number | null
  total_descent: number | null
  enhanced_avg_pace: number | null
  enhanced_avg_speed: number | null
  enhanced_max_pace: number | null
  enhanced_max_speed: number | null
  intensity: string | null
}

interface ActivityMediaRow extends SqlRow {
  id: string
  activity_id: string
  content_hash: string
  mime_type: string
  file_path: string
  created_at: string
}

export const PRIVACY_KEYS = [
  'hide_start_time',
  'hide_location',
  'hide_map',
  'hide_hr',
  'hide_power',
  'hide_cadence',
  'hide_elevation',
  'hide_speed',
  'hide_pace',
  'hide_laps',
  'hide_workout_sets_steps',
  'hide_gear',
] as const satisfies readonly (keyof Schemas['ActivityRead'])[]

function parsePrivacyFlags(json: string | null): Record<string, boolean> {
  if (!json) return {}
  try {
    return JSON.parse(json) as Record<string, boolean>
  } catch {
    return {}
  }
}

async function listMediaDtosForActivity(
  ctx: LocalEngineContext,
  activityId: string,
): Promise<Array<{ id: string; activity_id: string; media_type: string; url: string }>> {
  const rows = await ctx.db.query<ActivityMediaRow>(
    'SELECT id, activity_id, content_hash, mime_type, file_path, created_at FROM activity_media WHERE activity_id = ? ORDER BY created_at ASC',
    [activityId],
  )
  return Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      activity_id: row.activity_id,
      media_type: 'photo',
      url: await resolveLocalMediaUrl(ctx, row.file_path, row.mime_type),
    })),
  )
}

export async function buildActivityDto(
  ctx: LocalEngineContext,
  row: ActivityRow,
  audience: 'owner' | 'public' | 'list',
): Promise<Record<string, unknown>> {
  const privacy = parsePrivacyFlags(row.privacy_json)
  const isPublic = audience === 'public'
  const mask: Record<string, boolean> = isPublic ? privacy : {}
  const media = await listMediaDtosForActivity(ctx, row.id)
  const base: Record<string, unknown> = {
    id: row.id,
    user_id: row.user_id,
    version: row.version,
    name: row.name,
    description: row.description,
    activity_type: row.activity_type,
    visibility: row.visibility,
    is_hidden: Boolean(row.is_hidden),
    gear_id: mask.hide_gear ? null : row.gear_id,
    start_time: mask.hide_start_time ? null : row.start_time,
    end_time: mask.hide_start_time ? null : row.end_time,
    timezone: mask.hide_location ? null : row.timezone,
    city: mask.hide_location ? null : row.city,
    town: mask.hide_location ? null : row.town,
    country: mask.hide_location ? null : row.country,
    distance: row.distance,
    total_elapsed_time: row.total_elapsed_time,
    total_timer_time: row.total_timer_time,
    elevation_gain: mask.hide_elevation ? null : row.elevation_gain,
    elevation_loss: mask.hide_elevation ? null : row.elevation_loss,
    pace: mask.hide_pace ? null : row.pace,
    average_speed: mask.hide_speed ? null : row.average_speed,
    max_speed: mask.hide_speed ? null : row.max_speed,
    average_hr: mask.hide_hr ? null : row.average_hr,
    max_hr: mask.hide_hr ? null : row.max_hr,
    average_power: mask.hide_power ? null : row.average_power,
    max_power: mask.hide_power ? null : row.max_power,
    normalized_power: mask.hide_power ? null : row.normalized_power,
    average_cad: mask.hide_cadence ? null : row.average_cad,
    max_cad: mask.hide_cadence ? null : row.max_cad,
    calories: row.calories,
    total_cycles: mask.hide_cadence ? null : row.total_cycles,
    workout_feeling: row.workout_feeling,
    workout_rpe: row.workout_rpe,
    strava_activity_id:
      isPublic || row.strava_activity_id === null ? null : Number(row.strava_activity_id),
    strava_gear_id: null,
    garminconnect_activity_id: isPublic ? null : row.garminconnect_activity_id,
    garminconnect_gear_id: null,
    tracker_manufacturer: row.tracker_manufacturer,
    tracker_model: row.tracker_model,
    map_thumbnail_url: null,
    media,
    created_at: mask.hide_start_time ? null : row.created_at,
    updated_at: mask.hide_start_time ? null : row.updated_at,
    ...Object.fromEntries(PRIVACY_KEYS.map((key) => [key, Boolean(privacy[key])])),
  }
  if (audience === 'owner') {
    base.private_notes = row.private_notes
    base.import_info = null
  }
  return base
}

function mapLapDto(row: ActivityLapRow, mask: Record<string, boolean>): Record<string, unknown> {
  return {
    id: row.id,
    activity_id: row.activity_id,
    start_time: mask.hide_start_time ? null : row.start_time,
    start_position_lat: mask.hide_map ? null : row.start_position_lat,
    start_position_long: mask.hide_map ? null : row.start_position_long,
    end_position_lat: mask.hide_map ? null : row.end_position_lat,
    end_position_long: mask.hide_map ? null : row.end_position_long,
    total_elapsed_time: row.total_elapsed_time,
    total_timer_time: row.total_timer_time,
    total_distance: row.total_distance,
    total_calories: row.total_calories,
    total_cycles: mask.hide_cadence ? null : row.total_cycles,
    avg_heart_rate: mask.hide_hr ? null : row.avg_heart_rate,
    max_heart_rate: mask.hide_hr ? null : row.max_heart_rate,
    avg_cadence: mask.hide_cadence ? null : row.avg_cadence,
    max_cadence: mask.hide_cadence ? null : row.max_cadence,
    avg_power: mask.hide_power ? null : row.avg_power,
    max_power: mask.hide_power ? null : row.max_power,
    normalized_power: mask.hide_power ? null : row.normalized_power,
    total_ascent: mask.hide_elevation ? null : row.total_ascent,
    total_descent: mask.hide_elevation ? null : row.total_descent,
    enhanced_avg_pace: mask.hide_pace ? null : row.enhanced_avg_pace,
    enhanced_avg_speed: mask.hide_speed ? null : row.enhanced_avg_speed,
    enhanced_max_pace: mask.hide_pace ? null : row.enhanced_max_pace,
    enhanced_max_speed: mask.hide_speed ? null : row.enhanced_max_speed,
    intensity: row.intensity,
  }
}

async function workoutPage(
  ctx: LocalEngineContext,
  activityId: string,
  child: 'sets' | 'workout-steps',
  mask: Record<string, boolean>,
  pageNumber = 1,
  numRecords = 200,
) {
  if (mask.hide_workout_sets_steps) return buildPage([], pageNumber, numRecords)
  if (child === 'workout-steps') {
    const steps = await ctx.db.query<Schemas['ActivityWorkoutStepsRead']>(
      'SELECT * FROM activity_workout_steps WHERE activity_id = ? ORDER BY message_index ASC, id ASC',
      [activityId],
    )
    return buildPage(steps, pageNumber, numRecords)
  }
  const sets = await ctx.db.query<Schemas['ActivitySetsRead']>(
    'SELECT * FROM activity_sets WHERE activity_id = ? ORDER BY start_time ASC, id ASC',
    [activityId],
  )
  const page = buildPage(sets, pageNumber, numRecords)
  if (mask.hide_start_time) page.items = page.items.map((set) => ({ ...set, start_time: null }))
  return page
}

const STREAMS: Array<
  [keyof ActivityStreamsBundle, Schemas['ActivityStreamType'], (typeof PRIVACY_KEYS)[number] | null]
> = [
  ['lat_lon', 'map', 'hide_map'],
  ['elevation', 'elevation', 'hide_elevation'],
  ['heart_rate', 'heart_rate', 'hide_hr'],
  ['power', 'power', 'hide_power'],
  ['cadence', 'cadence', 'hide_cadence'],
  ['speed', 'speed', 'hide_speed'],
  ['pace', 'pace', 'hide_pace'],
  ['temperature', 'temperature', null],
]

async function activityStreams(
  ctx: LocalEngineContext,
  row: ActivityRow,
  mask: Record<string, boolean>,
  requestedType?: string,
) {
  const visible = STREAMS.filter(
    ([, type, flag]) => (!requestedType || requestedType === type) && (!flag || !mask[flag]),
  )
  if (!visible.length) return []
  const bundle = await ctx.db.readActivityStreams(row.id)
  if (!bundle) return []
  const items = []
  for (const [key, streamType] of visible) {
    const waypoints = bundle[key]
    if (!waypoints?.length) continue
    let zones = null
    if (key === 'heart_rate' && bundle.heart_rate) {
      const profile = await getLocalProfileRow(ctx)
      const maxHr = resolveMaxHeartRate(profile.max_hr, profile.birthdate, profile.timezone)
      const hr = computeHrZoneBreakdown(bundle.heart_rate, maxHr, row.total_timer_time)
      if (hr) zones = { hr }
    }
    items.push({
      id: row.id + ':' + streamType,
      activity_id: row.id,
      stream_type: streamType,
      stream_waypoints: mask.hide_start_time
        ? waypoints.map(({ time: _time, ...sample }) => sample)
        : waypoints,
      zone_percentages: zones,
    })
  }
  return items
}

function defaultGearForActivityType(
  defaultGearJson: string | null,
  activityType: ActivityType,
): string | null {
  if (!defaultGearJson) return null
  try {
    const dg = JSON.parse(defaultGearJson) as Record<string, string | null | undefined>
    const keyMap: Partial<Record<ActivityType, string>> = {
      ride: 'ride_gear_id',
      gravel_ride: 'gravel_ride_gear_id',
      mtb_ride: 'mtb_ride_gear_id',
      virtual_ride: 'virtual_ride_gear_id',
      run: 'run_gear_id',
      trail_run: 'trail_run_gear_id',
      virtual_run: 'virtual_run_gear_id',
      walk: 'walk_gear_id',
      hike: 'hike_gear_id',
      open_water_swimming: 'ows_gear_id',
      tennis: 'tennis_gear_id',
      alpine_ski: 'alpine_ski_gear_id',
      nordic_ski: 'nordic_ski_gear_id',
      snowboard: 'snowboard_gear_id',
      windsurf: 'windsurf_gear_id',
    }
    const key = keyMap[activityType]
    return key ? (dg[key] ?? null) : null
  } catch {
    return null
  }
}

export interface IngestFileResult {
  activityIds: string[]
  duplicateIds: string[]
}

export interface IngestActivityOptions {
  transferBytes?: boolean
  stravaActivityId?: string | null
  nameOverride?: string | null
  descriptionOverride?: string | null
  activityTypeOverride?: ActivityType | null
  gearIdOverride?: string | null
  shouldImport?: (payload: ParsedActivityPayload, activitiesInFile: number) => boolean
}

function resolveActivityTypeWithOverride(
  parsedType: ActivityType,
  overrideType: ActivityType | null | undefined,
): ActivityType {
  if (!overrideType) return parsedType
  // Preserve specific FIT cycling/running subtypes when manifest only names generic Ride/Run.
  if (overrideType === 'ride' && PRODUCT_ACTIVITY_TYPES.has(parsedType) && parsedType !== 'ride') {
    return parsedType
  }
  if (overrideType === 'run' && RUNNING_CADENCE_TYPES.has(parsedType) && parsedType !== 'run') {
    return parsedType
  }
  return overrideType
}

/**
 * Ingests a raw `.fit`/`.gpx`/`.tcx`/`.gz` byte payload into SQLite + sandbox files.
 * Match the original session or its Strava export ID, including restored sessions without a file.
 */
export async function ingestActivityFileBytes(
  ctx: LocalEngineContext,
  rawBytes: Uint8Array,
  filename: string,
  options?: IngestActivityOptions,
): Promise<IngestFileResult> {
  return withLocalWrite(ctx, async () => {
    const profile = await getLocalProfileRow(ctx)
    const parsed = await parseActivityFileInWorker(rawBytes, filename, {
      defaultTimezone: profile.timezone || 'UTC',
      transferBytes: options?.transferBytes,
    })

    const privacyObj = (() => {
      try {
        return JSON.parse(profile.privacy_json) as Record<string, unknown>
      } catch {
        return {}
      }
    })()
    const defaultVisibility =
      typeof privacyObj.default_activity_visibility === 'string'
        ? privacyObj.default_activity_visibility
        : 'private'

    const privacy = Object.fromEntries(
      PRIVACY_KEYS.map((key) => [key, Boolean(privacyObj[key.replace('hide_', 'hide_activity_')])]),
    )

    const activityIds: string[] = []
    const duplicateIds: string[] = []
    let storedRaw: Awaited<ReturnType<typeof ctx.db.writeRawFile>> | undefined

    for (const payload of parsed.payloads) {
      if (options?.shouldImport && !options.shouldImport(payload, parsed.payloads.length)) {
        continue
      }

      // Server backups can identify a missing file by the original digest and session time.
      const matches = await ctx.db.query(
        `SELECT id, dedup_key, raw_file_hash, raw_file_ext, strava_activity_id, field_clocks_json
         FROM activities WHERE dedup_key IN (?, ?)`,
        [payload.dedupKey, fileSessionKey(payload.dedupKey, payload.activity.start_time)],
      )
      const restored = matches.find((row) => row.dedup_key === payload.dedupKey) ?? matches[0]
      if (restored) {
        const updates: SqlRow = {}
        if (
          !restored.raw_file_hash ||
          !restored.raw_file_ext ||
          !(await ctx.db.driver.existsFile(
            `raw/${restored.raw_file_hash}.${restored.raw_file_ext}`,
          ))
        ) {
          storedRaw ??= await ctx.db.writeRawFile(parsed.decompressedBytes, parsed.fileExt)
          updates.dedup_key = payload.dedupKey
          updates.raw_file_hash = storedRaw.hash
          updates.raw_file_ext = parsed.fileExt
          updates.raw_file_name = rawDownloadName(filename, parsed.fileExt)
        }
        if (options?.stravaActivityId && !restored.strava_activity_id) {
          updates.strava_activity_id = options.stravaActivityId
          updates.field_clocks_json = serializeFieldClocks(
            stampFieldClocks(
              parseFieldClocks(String(restored.field_clocks_json)),
              ['strava_activity_id'],
              await ctx.db.tickHlc(),
            ),
          )
        }
        const fields = Object.keys(updates)
        if (fields.length) {
          await ctx.db.execute(
            `UPDATE activities SET ${fields.map((key) => key + ' = ?').join(', ')}, sync_seq = ?, updated_at = ? WHERE id = ?`,
            [
              ...Object.values(updates),
              await ctx.db.nextSyncSeq(),
              new Date().toISOString(),
              String(restored.id),
            ],
          )
        }
        duplicateIds.push(String(restored.id))
        continue
      }
      if (options?.stravaActivityId) {
        const source = await ctx.db.queryOne<{ id: string }>(
          'SELECT id FROM activities WHERE strava_activity_id = ?',
          [options.stravaActivityId],
        )
        if (source) {
          duplicateIds.push(source.id)
          continue
        }
      }

      const resolvedType = resolveActivityTypeWithOverride(
        payload.activity.activity_type,
        options?.activityTypeOverride,
      )
      const enrichedPayload: ParsedActivityPayload = {
        ...payload,
        activity: {
          ...payload.activity,
          name: options?.nameOverride?.trim() ? options.nameOverride.trim() : payload.activity.name,
          description: options?.descriptionOverride?.trim()
            ? options.descriptionOverride.trim()
            : payload.activity.description,
          activity_type: resolvedType,
        },
      }
      const gearId =
        options?.gearIdOverride ??
        defaultGearForActivityType(profile.default_gear_json, resolvedType)

      const activityId = ctx.db.newId()
      storedRaw ??= await ctx.db.writeRawFile(parsed.decompressedBytes, parsed.fileExt)
      try {
        await persistParsedActivity(
          ctx,
          activityId,
          enrichedPayload,
          storedRaw.hash,
          parsed.fileExt,
          rawDownloadName(filename, parsed.fileExt),
          defaultVisibility,
          gearId,
          privacy,
          options?.stravaActivityId ?? null,
        )
      } catch (error) {
        await Promise.all([
          ctx.db.deleteActivityStreams(activityId),
          storedRaw.created && ctx.db.deleteUnreferencedRawFile(storedRaw.hash, storedRaw.path),
        ])
        throw error
      }
      activityIds.push(activityId)
    }

    return { activityIds, duplicateIds }
  })
}

/** Use the decoded format for retained bytes, including downloads from older databases. */
function rawDownloadName(filename: string, extension: string): string {
  if (!/\.gz$/i.test(filename)) return filename
  const stem = filename.slice(0, -3) || 'activity'
  return stem.toLowerCase().endsWith('.' + extension) ? stem : stem + '.' + extension
}

export function detectImageFormat(
  bytes: Uint8Array,
  filename: string,
): { ext: string; mimeType: string } | null {
  if (bytes.byteLength < 8) return null
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg' }
  }
  // PNG
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: 'png', mimeType: 'image/png' }
  }
  // WebP (RIFF....WEBP)
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: 'webp', mimeType: 'image/webp' }
  }
  // GIF
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { ext: 'gif', mimeType: 'image/gif' }
  }
  // HEIC / AVIF ISO BMFF image brands (explicitly reject mp4/video brands)
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!).toLowerCase()
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1') {
      return { ext: 'heic', mimeType: 'image/heic' }
    }
    if (brand === 'avif' || brand === 'avis') {
      return { ext: 'avif', mimeType: 'image/avif' }
    }
    return null
  }
  // Reject videos and unknown binary payloads safely.
  void filename
  return null
}

/**
 * Validates image bytes and attaches a photo to an activity idempotently (deduping on content hash).
 * Returns `true` if a new photo row was inserted, `false` if skipped (non-image or already attached).
 */
export async function attachLocalActivityMediaBytes(
  ctx: LocalEngineContext,
  activityId: string,
  filename: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const detected = detectImageFormat(bytes, filename)
  if (!detected) return false

  return withLocalWrite(ctx, async () => {
    const stored = await ctx.db.writeMediaFile(bytes, detected.ext)
    const existing = await ctx.db.queryOne<{ id: string }>(
      'SELECT id FROM activity_media WHERE activity_id = ? AND content_hash = ?',
      [activityId, stored.hash],
    )
    if (existing) return false

    const mediaId = ctx.db.newId()
    const seq = await ctx.db.nextSyncSeq()
    const nowIso = new Date().toISOString()
    await ctx.db.execute(
      `INSERT INTO activity_media (
      id, activity_id, content_hash, mime_type, file_path,
      taken_at, lat, lon, width, height, created_at, updated_at, sync_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        mediaId,
        activityId,
        stored.hash,
        detected.mimeType,
        stored.path,
        null,
        null,
        null,
        null,
        null,
        nowIso,
        nowIso,
        seq,
      ],
    )
    return true
  })
}

async function persistParsedActivity(
  ctx: LocalEngineContext,
  activityId: string,
  payload: ParsedActivityPayload,
  rawFileHash: string,
  rawFileExt: string,
  rawFileName: string,
  visibility: string,
  defaultGearId: string | null,
  privacy: Record<string, boolean>,
  stravaActivityId: string | null,
): Promise<void> {
  const streamMeta = await ctx.db.writeActivityStreams(activityId, payload.streams)
  const seq = await ctx.db.nextSyncSeq()
  const stamp = await ctx.db.tickHlc()
  const nowIso = new Date().toISOString()

  const clocks = stampFieldClocks(
    {},
    [
      'name',
      'description',
      'activity_type',
      'visibility',
      'is_hidden',
      'gear_id',
      ...PRIVACY_KEYS,
      ...(stravaActivityId ? ['strava_activity_id'] : []),
    ],
    stamp,
  )

  const a = payload.activity
  const hasGps = Number(payload.routePreview !== null)
  // Same rule as the server: a different file with the start time of a stored activity is the same ride
  // from another source, so it is kept but hidden, and totals count the ride once.
  const sameStart = await ctx.db.queryOne<{ id: string }>(
    'SELECT id FROM activities WHERE start_time = ? LIMIT 1',
    [a.start_time],
  )
  const statements: SqlStatement[] = [
    {
      sql: `INSERT INTO activities (
        id, dedup_key, version, user_id, name, description, private_notes,
        activity_type, visibility, is_hidden, gear_id, start_time, end_time,
        timezone, local_date, city, town, country, distance, total_elapsed_time,
        total_timer_time, elevation_gain, elevation_loss, pace, average_speed,
        max_speed, average_hr, max_hr, average_power, max_power, normalized_power,
        average_cad, max_cad, calories, total_cycles, workout_feeling, workout_rpe,
        tracker_manufacturer, tracker_model, strava_activity_id, garminconnect_activity_id,
        privacy_json, raw_file_hash, raw_file_ext, raw_file_name, stream_hash,
        has_gps, route_preview_json, created_at, updated_at, sync_seq, field_clocks_json
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )`,
      params: [
        activityId,
        payload.dedupKey,
        1,
        LOCAL_USER_ID,
        a.name,
        a.description,
        null,
        a.activity_type,
        visibility,
        sameStart ? 1 : 0,
        defaultGearId,
        a.start_time,
        a.end_time,
        a.timezone,
        a.local_date || toLocalDateString(a.start_time, a.timezone),
        null,
        null,
        null,
        a.distance,
        a.total_elapsed_time,
        a.total_timer_time,
        a.elevation_gain,
        a.elevation_loss,
        a.pace,
        a.average_speed,
        a.max_speed,
        a.average_hr,
        a.max_hr,
        a.average_power,
        a.max_power,
        a.normalized_power,
        a.average_cad,
        a.max_cad,
        a.calories,
        a.total_cycles,
        a.workout_feeling,
        a.workout_rpe,
        a.tracker_manufacturer,
        a.tracker_model,
        stravaActivityId,
        null,
        JSON.stringify(privacy),
        rawFileHash,
        rawFileExt,
        rawFileName,
        streamMeta.hash,
        hasGps,
        payload.routePreview ? JSON.stringify(payload.routePreview) : null,
        nowIso,
        nowIso,
        seq,
        serializeFieldClocks(clocks),
      ],
    },
  ]

  payload.laps.forEach((lap, idx) => {
    statements.push({
      sql: `INSERT INTO activity_laps (
        id, activity_id, lap_index, start_time, start_position_lat, start_position_long,
        end_position_lat, end_position_long, total_elapsed_time, total_timer_time,
        total_distance, total_calories, total_cycles, avg_heart_rate, max_heart_rate,
        avg_cadence, max_cadence, avg_power, max_power, normalized_power,
        total_ascent, total_descent, enhanced_avg_pace, enhanced_avg_speed,
        enhanced_max_pace, enhanced_max_speed, intensity, sync_seq, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        ctx.db.newId(),
        activityId,
        idx,
        lap.start_time,
        lap.start_position_lat,
        lap.start_position_long,
        lap.end_position_lat,
        lap.end_position_long,
        lap.total_elapsed_time,
        lap.total_timer_time,
        lap.total_distance,
        lap.total_calories,
        lap.total_cycles,
        lap.avg_heart_rate,
        lap.max_heart_rate,
        lap.avg_cadence,
        lap.max_cadence,
        lap.avg_power,
        lap.max_power,
        lap.normalized_power,
        lap.total_ascent,
        lap.total_descent,
        lap.enhanced_avg_pace,
        lap.enhanced_avg_speed,
        lap.enhanced_max_pace,
        lap.enhanced_max_speed,
        lap.intensity,
        seq,
        nowIso,
      ],
    })
  })

  for (const [durationStr, watts] of Object.entries(payload.powerBests)) {
    statements.push({
      sql: 'INSERT OR REPLACE INTO activity_power_bests (activity_id, duration_seconds, watts) VALUES (?, ?, ?)',
      params: [activityId, Number(durationStr), watts],
    })
  }

  for (const [tx, ty] of payload.explorerTiles) {
    statements.push({
      sql: 'INSERT OR IGNORE INTO explorer_tiles (activity_id, tile_x, tile_y) VALUES (?, ?, ?)',
      params: [activityId, tx, ty],
    })
  }

  await ctx.db.executeBatch(statements)
}

function filterAndSortActivities(rows: ActivityRow[], search: URLSearchParams): ActivityRow[] {
  const typeParam = search.get('type')
  const gearId = search.get('gear_id')
  const startDate = search.get('start_date')
  const endDate = search.get('end_date')
  const nameContains = search.get('name_contains')?.trim().toLowerCase() || ''

  const filtered = rows.filter((row) => {
    if (typeParam) {
      if (row.activity_type !== typeParam) return false
    } else if (!PRODUCT_ACTIVITY_TYPES.has(row.activity_type as ActivityType)) {
      return false
    }
    if (gearId && row.gear_id !== gearId) return false
    if (startDate && row.local_date < startDate) return false
    if (endDate && row.local_date > endDate) return false
    if (nameContains) {
      const hay = [row.name, row.city, row.town, row.country]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      if (!hay.includes(nameContains)) return false
    }
    return true
  })

  const sortBy = search.get('sort_by') || 'start_time'
  const sortOrder = search.get('sort_order') === 'asc' ? 1 : -1

  filtered.sort((a, b) => {
    let av: string | number | null
    let bv: string | number | null
    switch (sortBy) {
      case 'type':
        av = a.activity_type
        bv = b.activity_type
        break
      case 'name':
        av = a.name.toLowerCase()
        bv = b.name.toLowerCase()
        break
      case 'location':
        av = [a.country, a.city, a.town].filter(Boolean).join(', ')
        bv = [b.country, b.city, b.town].filter(Boolean).join(', ')
        break
      case 'duration':
        av = a.total_timer_time
        bv = b.total_timer_time
        break
      case 'distance':
        av = a.distance
        bv = b.distance
        break
      case 'pace':
        av = a.pace
        bv = b.pace
        break
      case 'calories':
        av = a.calories
        bv = b.calories
        break
      case 'elevation':
        av = a.elevation_gain
        bv = b.elevation_gain
        break
      case 'average_hr':
        av = a.average_hr
        bv = b.average_hr
        break
      case 'start_time':
      default:
        av = a.start_time
        bv = b.start_time
        break
    }
    if (av === bv) return b.id.localeCompare(a.id)
    if (av === null || av === undefined) return 1
    if (bv === null || bv === undefined) return -1
    return av < bv ? -sortOrder : sortOrder
  })

  return filtered
}

function generateGpxFallback(
  activity: ActivityRow,
  latLon: Array<{ time: string; lat: number; lon: number }>,
): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const pts = latLon
    .map(
      (p) =>
        `      <trkpt lat="${p.lat}" lon="${p.lon}"><time>${p.time.endsWith('Z') ? p.time : `${p.time}Z`}</time></trkpt>`,
    )
    .join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="VeloTrace Local">',
    '  <trk>',
    `    <name>${esc(activity.name)}</name>`,
    `    <type>${esc(activity.activity_type)}</type>`,
    '    <trkseg>',
    pts,
    '    </trkseg>',
    '  </trk>',
    '</gpx>',
  ].join('\n')
}

/** Handles activity upload, jobs, feed, CRUD, streams, laps, power-curve, media, and download. */
export async function handleActivityRoutes(
  ctx: LocalEngineContext,
  method: string,
  path: string,
  search: URLSearchParams,
  request: Request,
): Promise<Response | null> {
  // Background job polling
  const jobMatch = /^\/jobs\/([^/]+)$/.exec(path)
  if (method === 'GET' && jobMatch) {
    const job = ctx.jobs.get(decodeURIComponent(jobMatch[1]!))
    if (!job) return problemResponse(404, 'not-found', 'Job not found')
    return jsonResponse(job)
  }
  if (method === 'GET' && path === '/jobs') {
    const kind = search.get('kind')
    const status = search.get('status')
    const numRecords = parseIntParam(search, 'num_records', 50)
    const items = Array.from(ctx.jobs.values())
      .reverse()
      .filter((j) => (!kind || j.kind === kind) && (!status || j.status === status))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, Math.max(1, numRecords))
    return jsonResponse({ items, num_records: items.length, next_cursor: null })
  }

  // Activity upload (local ingestion)
  if (method === 'POST' && path === '/activities/upload') {
    let file = null
    try {
      const form = await readFormData(request)
      file = asUploadedFile(form.get('file'))
    } catch {
      return problemResponse(422, 'invalid-input', 'Invalid multipart upload')
    }
    if (!file) {
      return problemResponse(422, 'invalid-input', 'Missing file field')
    }

    const nowIso = new Date().toISOString()
    const jobId = ctx.db.newId()
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const { activityIds, duplicateIds } = await ingestActivityFileBytes(ctx, bytes, file.name, {
        transferBytes: true,
      })
      const finishedIso = new Date().toISOString()
      const job: LocalJobRecord = {
        id: jobId,
        kind: 'activity_upload',
        status: 'succeeded',
        filename: file.name,
        activity_ids: activityIds.length > 0 ? activityIds : duplicateIds,
        import_receipt: {
          created_count: activityIds.length,
          duplicate_count: duplicateIds.length,
          failed_files: [],
        },
        created_at: nowIso,
        updated_at: finishedIso,
        finished_at: finishedIso,
      }
      ctx.jobs.set(jobId, job)
      return jsonResponse(job, 202)
    } catch (error) {
      const errorCode = error instanceof ActivityParseError ? error.code : 'processing_failed'
      const finishedIso = new Date().toISOString()
      const job: LocalJobRecord = {
        id: jobId,
        kind: 'activity_upload',
        status: 'failed',
        filename: file.name,
        error_code: errorCode,
        activity_ids: [],
        created_at: nowIso,
        updated_at: finishedIso,
        finished_at: finishedIso,
      }
      ctx.jobs.set(jobId, job)
      return jsonResponse(job, 202)
    }
  }

  // Activity refresh (no cloud provider linked yet in M1)
  if (method === 'POST' && path === '/activities/refresh') {
    const nowIso = new Date().toISOString()
    const jobId = ctx.db.newId()
    const job: LocalJobRecord = {
      id: jobId,
      kind: 'activity_refresh',
      status: 'succeeded',
      activity_ids: [],
      created_at: nowIso,
      updated_at: nowIso,
      finished_at: nowIso,
    }
    ctx.jobs.set(jobId, job)
    return jsonResponse(job, 202)
  }

  // Feed
  if (method === 'GET' && path === '/activities/feed') {
    const numRecords = parseIntParam(search, 'num_records', 20)
    const cursor = search.get('cursor')
    const allRows = await ctx.db.query<ActivityRow>(
      'SELECT * FROM activities ORDER BY start_time DESC, id DESC',
    )
    const cyclingRows = allRows.filter((r) =>
      PRODUCT_ACTIVITY_TYPES.has(r.activity_type as ActivityType),
    )

    let startIdx = 0
    if (cursor) {
      const idx = cyclingRows.findIndex((r) => r.id === cursor)
      startIdx = idx >= 0 ? idx + 1 : cyclingRows.length
    }
    const slice = cyclingRows.slice(startIdx, startIdx + numRecords)
    const nextCursor =
      startIdx + numRecords < cyclingRows.length ? (slice[slice.length - 1]?.id ?? null) : null

    const profile = await getLocalProfileRow(ctx)
    const items = await Promise.all(slice.map((row) => buildActivityDto(ctx, row, 'list')))
    return jsonResponse({
      items,
      next_cursor: nextCursor,
      users: { [profile.id]: await buildPublicUserDto(ctx, profile) },
    })
  }

  // Recorded activity types map
  if (method === 'GET' && path === '/activities/types') {
    const rows = await ctx.db.query<{ activity_type: string }>(
      'SELECT activity_type FROM activities',
    )
    const map: Record<string, string> = {}
    for (const row of rows) {
      if (PRODUCT_ACTIVITY_TYPES.has(row.activity_type as ActivityType)) {
        map[row.activity_type] = row.activity_type
      }
    }
    return jsonResponse(map)
  }

  // Exercise titles catalogue
  if (
    method === 'GET' &&
    (path === '/activities/exercise-titles' || path === '/public/activities/exercise-titles')
  ) {
    const titles = await ctx.db.query<Schemas['ActivityExerciseTitlesRead']>(
      'SELECT * FROM activity_exercise_titles ORDER BY id ASC',
    )
    return jsonResponse(
      buildPage(
        titles,
        parseIntParam(search, 'page_number', 1),
        parseIntParam(search, 'num_records', 200),
      ),
    )
  }

  // List & search activities (and `/users/{id}/activities`)
  const userActivitiesMatch = /^\/users\/([^/]+)\/activities$/.exec(path)
  if (method === 'GET' && (path === '/activities' || userActivitiesMatch)) {
    const hidden = path === '/activities' ? search.get('is_hidden')?.toLowerCase() : undefined
    if (hidden !== undefined && !/^(true|false|1|0|t|f|on|off|yes|no|y|n)$/.test(hidden)) {
      return problemResponse(422, 'validation-failed', 'Invalid is_hidden filter')
    }
    const allRows =
      hidden === undefined
        ? await ctx.db.query<ActivityRow>(
            'SELECT * FROM activities ORDER BY start_time DESC, id DESC',
          )
        : await ctx.db.query<ActivityRow>(
            'SELECT * FROM activities WHERE is_hidden = ? ORDER BY start_time DESC, id DESC',
            [Number(/^(true|1|t|on|yes|y)$/.test(hidden))],
          )
    const filtered = filterAndSortActivities(allRows, search)
    const pageNumber = parseIntParam(search, 'page_number', 1)
    const numRecords = parseIntParam(search, 'num_records', 25)
    const page = buildPage(filtered, pageNumber, numRecords)
    const items = await Promise.all(page.items.map((row) => buildActivityDto(ctx, row, 'list')))
    return jsonResponse({ ...page, items })
  }

  // Bulk edit (`PATCH /activities`)
  if (method === 'PATCH' && path === '/activities') {
    const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
    const activityIds = Array.isArray(body.activity_ids)
      ? body.activity_ids.filter((id): id is string => typeof id === 'string')
      : null
    const nextType = typeof body.activity_type === 'string' ? body.activity_type : null
    const nextVisibility = typeof body.visibility === 'string' ? body.visibility : null

    const rows = await ctx.db.query<ActivityRow>('SELECT * FROM activities')
    const targets = activityIds ? rows.filter((r) => activityIds.includes(r.id)) : rows
    const nowIso = new Date().toISOString()
    const statements: SqlStatement[] = []

    for (const row of targets) {
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const fields: string[] = []
      if (nextType) fields.push('activity_type')
      if (nextVisibility) fields.push('visibility')
      const clocks = stampFieldClocks(parseFieldClocks(row.field_clocks_json), fields, stamp)
      statements.push({
        sql: `UPDATE activities SET
          version = ?, activity_type = ?, visibility = ?,
          updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ?`,
        params: [
          row.version + 1,
          nextType ?? row.activity_type,
          nextVisibility ?? row.visibility,
          nowIso,
          seq,
          serializeFieldClocks(clocks),
          row.id,
        ],
      })
    }
    if (statements.length > 0) {
      await ctx.db.executeBatch(statements)
    }

    const jobId = ctx.db.newId()
    const job: LocalJobRecord = {
      id: jobId,
      kind: 'activities_bulk_edit',
      status: 'succeeded',
      updated_count: targets.length,
      created_at: nowIso,
      updated_at: nowIso,
      finished_at: nowIso,
    }
    ctx.jobs.set(jobId, job)
    return jsonResponse(job, 202)
  }

  // Resolve the parent once, before reading media, laps or samples.
  const readMatch =
    /^(\/public)?\/activities\/([^/]+)(?:\/(detail|laps|sets|workout-steps|streams(?:\/([^/]+))?))?$/.exec(
      path,
    )
  if (method === 'GET' && readMatch) {
    const isPublic = Boolean(readMatch[1])
    const id = decodeURIComponent(readMatch[2]!)
    const child = readMatch[3]
    const streamType = readMatch[4]
    const paged = child && child !== 'detail' && !streamType
    const pageNumber = parseIntParam(search, 'page_number', 1)
    const numRecords = parseIntParam(search, 'num_records', 200)
    const row = await ctx.db.queryOne<ActivityRow>('SELECT * FROM activities WHERE id = ?', [id])
    if (!row || (isPublic && (row.visibility !== 'public' || row.is_hidden !== 0))) {
      if (paged) return jsonResponse(buildPage([], pageNumber, numRecords))
      return problemResponse(
        404,
        'not-found',
        streamType ? 'Activity stream not found' : 'Activity not found',
      )
    }

    const audience = isPublic ? 'public' : 'owner'
    if (!child)
      return versionedJsonResponse(await buildActivityDto(ctx, row, audience), row.version)
    const mask: Record<string, boolean> = isPublic ? parsePrivacyFlags(row.privacy_json) : {}
    if (child === 'streams' || streamType) {
      const items = await activityStreams(ctx, row, mask, streamType)
      if (streamType)
        return items.length
          ? jsonResponse(items[0])
          : problemResponse(404, 'not-found', 'Activity stream not found')
      return jsonResponse(buildPage(items, pageNumber, numRecords))
    }
    if (child === 'sets' || child === 'workout-steps') {
      return jsonResponse(await workoutPage(ctx, id, child, mask, pageNumber, numRecords))
    }
    const laps = mask.hide_laps
      ? []
      : await ctx.db.query<ActivityLapRow>(
          'SELECT * FROM activity_laps WHERE activity_id = ? ORDER BY lap_index ASC',
          [id],
        )
    const lapPage = buildPage(
      laps,
      child === 'detail' ? 1 : pageNumber,
      child === 'detail' ? 200 : numRecords,
    )
    const lapDtos = { ...lapPage, items: lapPage.items.map((lap) => mapLapDto(lap, mask)) }
    if (child === 'laps') return jsonResponse(lapDtos)
    const profile = await getLocalProfileRow(ctx)
    return versionedJsonResponse(
      {
        activity: await buildActivityDto(ctx, row, audience),
        owner: await buildPublicUserDto(ctx, profile),
        laps: lapDtos,
        sets: await workoutPage(ctx, id, 'sets', mask),
        workout_steps: await workoutPage(ctx, id, 'workout-steps', mask),
      },
      row.version,
    )
  }

  // Power and heart-rate outline for an owner's card without a route to draw.
  const effortMatch = /^\/activities\/([^/]+)\/effort-preview$/.exec(path)
  if (method === 'GET' && effortMatch) {
    const id = decodeURIComponent(effortMatch[1]!)
    const row = await ctx.db.queryOne<ActivityRow>('SELECT id FROM activities WHERE id = ?', [id])
    if (!row) return problemResponse(404, 'not-found', 'Activity not found')
    const bundle = await ctx.db.readActivityStreams(id)
    const readings = (wps: ReadonlyArray<Record<string, unknown>> | undefined, key: string) =>
      (wps ?? []).map((wp) => (typeof wp[key] === 'number' ? (wp[key] as number) : null))
    return jsonResponse({
      id,
      power: downsampleSeries(readings(bundle?.power, 'power'), EFFORT_PREVIEW_POINTS),
      heart_rate: downsampleSeries(readings(bundle?.heart_rate, 'hr'), EFFORT_PREVIEW_POINTS),
    })
  }

  const powerCurveMatch = /^\/activities\/([^/]+)\/power-curve$/.exec(path)
  if (method === 'GET' && powerCurveMatch) {
    const id = decodeURIComponent(powerCurveMatch[1]!)
    const rows = await ctx.db.query<{ duration_seconds: number; watts: number }>(
      'SELECT duration_seconds, watts FROM activity_power_bests WHERE activity_id = ? ORDER BY duration_seconds ASC',
      [id],
    )
    return jsonResponse({
      points: rows.map((r) => ({ duration_seconds: r.duration_seconds, watts: r.watts })),
    })
  }

  const routePlacesMatch = /^\/activities\/([^/]+)\/route-places$/.exec(path)
  if (method === 'GET' && routePlacesMatch) {
    return jsonResponse({ places: [], complete: true })
  }

  // Raw file download (`GET /activities/{id}/file`)
  const fileMatch = /^\/activities\/([^/]+)\/file$/.exec(path)
  if (method === 'GET' && fileMatch) {
    const id = decodeURIComponent(fileMatch[1]!)
    const row = await ctx.db.queryOne<ActivityRow>('SELECT * FROM activities WHERE id = ?', [id])
    if (!row) return problemResponse(404, 'not-found', 'Activity not found')

    if (row.raw_file_hash && row.raw_file_ext) {
      const bytes = await ctx.db.readRawFile(row.raw_file_hash, row.raw_file_ext)
      if (bytes) {
        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        const filename = row.raw_file_name
          ? rawDownloadName(row.raw_file_name, row.raw_file_ext)
          : `${row.id}.${row.raw_file_ext}`
        const safeUnicode =
          filename.replace(/[\r\n"]/g, '').trim() || `${row.id}.${row.raw_file_ext}`
        const asciiFallback =
          safeUnicode
            .replace(/[^\x20-\x7e]/g, '_')
            .replace(/[\\/";]/g, '_')
            .replace(/^_+|_+$/g, '') || `${row.id}.${row.raw_file_ext}`
        return new Response(copy, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeUnicode)}`,
          },
        })
      }
    }

    const bundle = await ctx.db.readActivityStreams(id)
    if (!bundle?.lat_lon?.length) {
      return problemResponse(404, 'not-found', 'No original file or GPS track stored')
    }
    const gpx = generateGpxFallback(row, bundle.lat_lon)
    return new Response(gpx, {
      status: 200,
      headers: {
        'Content-Type': 'application/gpx+xml',
        'Content-Disposition': `attachment; filename="${row.id}.gpx"`,
      },
    })
  }

  // Activity media
  const mediaListMatch = /^\/activities\/([^/]+)\/media$/.exec(path)
  if (mediaListMatch) {
    const activityId = decodeURIComponent(mediaListMatch[1]!)
    if (method === 'GET') {
      const items = await listMediaDtosForActivity(ctx, activityId)
      return jsonResponse(buildPage(items, 1, 200))
    }
    if (method === 'POST') {
      const form = await readFormData(request)
      const file = asUploadedFile(form.get('file'))
      if (!file) {
        return problemResponse(422, 'validation-failed', 'Missing image file')
      }
      const bytes = new Uint8Array(await file.arrayBuffer())
      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
      const mimeType = file.type || 'image/jpeg'
      const stored = await ctx.db.writeMediaFile(bytes, ext)
      const mediaId = ctx.db.newId()
      const seq = await ctx.db.nextSyncSeq()
      const nowIso = new Date().toISOString()
      await ctx.db.execute(
        `INSERT INTO activity_media (
          id, activity_id, content_hash, mime_type, file_path,
          taken_at, lat, lon, width, height, created_at, updated_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          mediaId,
          activityId,
          stored.hash,
          mimeType,
          stored.path,
          null,
          null,
          null,
          null,
          null,
          nowIso,
          nowIso,
          seq,
        ],
      )
      return jsonResponse(
        {
          id: mediaId,
          activity_id: activityId,
          media_type: 'photo',
          url: await resolveLocalMediaUrl(ctx, stored.path, mimeType),
        },
        201,
      )
    }
  }

  const mediaDeleteMatch = /^\/activities\/([^/]+)\/media\/([^/]+)$/.exec(path)
  if (method === 'DELETE' && mediaDeleteMatch) {
    const mediaId = decodeURIComponent(mediaDeleteMatch[2]!)
    const existingMedia = await ctx.db.queryOne<{ file_path: string }>(
      'SELECT file_path FROM activity_media WHERE id = ?',
      [mediaId],
    )
    await ctx.db.execute('DELETE FROM activity_media WHERE id = ?', [mediaId])
    await ctx.db.recordTombstone('activity_media', mediaId)
    await cleanupUnreferencedMediaFile(ctx, existingMedia?.file_path)
    return new Response(null, { status: 204 })
  }

  // Single activity edit / delete
  const singleMatch = /^\/activities\/([^/]+)$/.exec(path)
  if (singleMatch) {
    const id = decodeURIComponent(singleMatch[1]!)
    const row = await ctx.db.queryOne<ActivityRow>('SELECT * FROM activities WHERE id = ?', [id])
    if (!row) return problemResponse(404, 'not-found', 'Activity not found')

    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale

      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const editedFields: string[] = []
      const privacy = parsePrivacyFlags(row.privacy_json)
      for (const pk of PRIVACY_KEYS) {
        if (pk in body && typeof body[pk] === 'boolean') {
          privacy[pk] = body[pk]
          editedFields.push(pk)
        }
      }

      const nextName = typeof body.name === 'string' ? body.name : row.name
      if ('name' in body) editedFields.push('name')
      const nextDesc =
        'description' in body ? ((body.description as string | null) ?? null) : row.description
      if ('description' in body) editedFields.push('description')
      const nextNotes =
        'private_notes' in body
          ? ((body.private_notes as string | null) ?? null)
          : row.private_notes
      if ('private_notes' in body) editedFields.push('private_notes')
      const nextType =
        typeof body.activity_type === 'string' ? body.activity_type : row.activity_type
      if ('activity_type' in body) editedFields.push('activity_type')
      const nextVis = typeof body.visibility === 'string' ? body.visibility : row.visibility
      if ('visibility' in body) editedFields.push('visibility')
      const nextHidden = 'is_hidden' in body ? (body.is_hidden ? 1 : 0) : row.is_hidden
      if ('is_hidden' in body) editedFields.push('is_hidden')
      const nextGear = 'gear_id' in body ? ((body.gear_id as string | null) ?? null) : row.gear_id
      if ('gear_id' in body) editedFields.push('gear_id')

      const nextVersion = row.version + 1
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const clocks = stampFieldClocks(parseFieldClocks(row.field_clocks_json), editedFields, stamp)
      const nowIso = new Date().toISOString()

      const res = await ctx.db.execute(
        `UPDATE activities SET
          version = ?, name = ?, description = ?, private_notes = ?,
          activity_type = ?, visibility = ?, is_hidden = ?, gear_id = ?,
          privacy_json = ?, updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ? AND version = ?`,
        [
          nextVersion,
          nextName,
          nextDesc,
          nextNotes,
          nextType,
          nextVis,
          nextHidden,
          nextGear,
          JSON.stringify(privacy),
          nowIso,
          seq,
          serializeFieldClocks(clocks),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<ActivityRow>('SELECT * FROM activities WHERE id = ?', [
        id,
      ]))!
      return versionedJsonResponse(await buildActivityDto(ctx, updated, 'owner'), updated.version)
    }

    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale

      const mediaRows = await ctx.db.query<{ file_path: string }>(
        'SELECT file_path FROM activity_media WHERE activity_id = ?',
        [id],
      )
      // The router holds the write lock from the version check through this transaction.
      const deletion = await ctx.db.executeBatch([
        { sql: 'DELETE FROM activities WHERE id = ? AND version = ?', params: [id, row.version] },
        {
          sql: 'UPDATE footprint_photos SET activity_id = ?, updated_at = ?, sync_seq = ? WHERE activity_id = ?',
          params: [null, new Date().toISOString(), await ctx.db.nextSyncSeq(), id],
        },
        { sql: 'DELETE FROM activity_laps WHERE activity_id = ?', params: [id] },
        { sql: 'DELETE FROM activity_sets WHERE activity_id = ?', params: [id] },
        { sql: 'DELETE FROM activity_workout_steps WHERE activity_id = ?', params: [id] },
        { sql: 'DELETE FROM activity_power_bests WHERE activity_id = ?', params: [id] },
        { sql: 'DELETE FROM explorer_tiles WHERE activity_id = ?', params: [id] },
        { sql: 'DELETE FROM activity_media WHERE activity_id = ?', params: [id] },
      ])
      if (deletion.totalChanges === 0) return preconditionFailedResponse()
      await ctx.db.deleteActivityStreams(id)
      await ctx.db.recordTombstone('activity', id)
      for (const mediaRow of mediaRows) {
        await cleanupUnreferencedMediaFile(ctx, mediaRow.file_path)
      }
      await cleanupUnreferencedRawFile(ctx, row.raw_file_hash, row.raw_file_ext)
      return new Response(null, { status: 204 })
    }
  }

  return null
}
