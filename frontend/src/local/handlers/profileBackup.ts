import { toLocalDateString } from '../compute/metrics'
import { LOCAL_HEALTH_TARGETS_ID, LOCAL_USER_ID, type LocalDatabase } from '../db/database'
import type { SqlRow, SqlStatement, SqlValue } from '../db/driver'
import { serializeFieldClocks, stampFieldClocks } from '../db/hlc'
import { LOCAL_SCHEMA_VERSION } from '../db/schema'
import { ActivityParseError } from '../parsers/activityParsers'
import { openZipArchive, openZipBlob, type ZipArchive, ZipFormatError } from '../parsers/zipReader'
import { createStoredZip } from '../parsers/zipWriter'
import { ingestActivityFileBytes } from './activities'
import { bulkImportArchiveBytes } from './bulkImport'
import { type LocalEngineContext, withLocalWrite } from './httpHelpers'

const MANIFEST = 'velotrace-local-backup.json'

// Only these tables and columns cross the backup boundary. Device and sync credentials stay local.
const columns = {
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
    bone_mass_kg muscle_mass_kg source updated_at sync_seq field_clocks_json`.split(/\s+/),
  health_sleep: `id user_id version date total_sleep_seconds deep_sleep_seconds light_sleep_seconds
    rem_sleep_seconds awake_seconds resting_heart_rate avg_spo2 avg_respiration hrv_status
    avg_skin_temp_deviation sleep_score sleep_stages_json source updated_at sync_seq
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
  activity_media: `id activity_id content_hash mime_type file_path taken_at lat lon width height
    created_at updated_at sync_seq`.split(/\s+/),
  footprint_photos: `id activity_id content_hash source_hash mime_type file_path latitude longitude
    taken_at taken_local width height created_at updated_at sync_seq`.split(/\s+/),
  activity_power_bests: `activity_id duration_seconds watts`.split(/\s+/),
  explorer_tiles: `activity_id tile_x tile_y`.split(/\s+/),
}

type Table = keyof typeof columns
type Records = Partial<Record<Table, SqlRow[]>>
const tables = Object.keys(columns) as Table[]

function invalidBackup(reason: string): never {
  throw new ZipFormatError('invalid_zip', reason)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sqlValue(value: unknown): SqlValue {
  if (
    value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value
  return invalidBackup('Invalid field in backup')
}

function stringField(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) invalidBackup('Missing backup field')
  return value
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return invalidBackup('Malformed JSON in profile archive')
  }
}

function readSnapshot(bytes: Uint8Array): Records {
  const payload = parseJson(new TextDecoder().decode(bytes))
  if (
    !isObject(payload) ||
    payload.schemaVersion !== LOCAL_SCHEMA_VERSION ||
    !isObject(payload.tables)
  ) {
    invalidBackup('Invalid local backup format or version')
  }
  const records: Records = {}
  for (const table of tables) {
    const rows = payload.tables[table]
    const fields = columns[table]
    if (!Array.isArray(rows)) invalidBackup('Missing table in local backup')
    records[table] = rows.map((row: unknown) => {
      if (!isObject(row) || Object.keys(row).length !== fields.length)
        invalidBackup('Invalid backup record')
      const result: SqlRow = {}
      for (const field of fields) {
        const value = sqlValue(row[field])
        if (field === 'id') stringField(value)
        if (field === 'user_id' && value !== LOCAL_USER_ID) invalidBackup('Unexpected record owner')
        if (field.endsWith('_json') && value !== null) parseJson(stringField(value))
        result[field] = value
      }
      return result
    })
  }
  if (
    records.user_profile?.length !== 1 ||
    records.user_profile[0]?.id !== LOCAL_USER_ID ||
    records.health_targets?.length !== 1 ||
    records.health_targets[0]?.id !== LOCAL_HEALTH_TARGETS_ID
  ) {
    invalidBackup('Invalid local profile or health targets')
  }
  return records
}

function referencedFiles(records: Records, activityIds?: Map<string, string>): Set<string> {
  const paths = new Set<string>()
  function addMedia(value: SqlValue | undefined) {
    const path = stringField(value)
    if (!/^media\/[\w-]+\.[a-z0-9]+$/i.test(path)) invalidBackup('Invalid media path')
    paths.add(path)
  }
  for (const row of records.user_profile ?? []) {
    if (row.photo_path !== null) addMedia(row.photo_path)
  }
  for (const row of records.activity_media ?? []) addMedia(row.file_path)
  for (const row of records.footprint_photos ?? []) addMedia(row.file_path)
  for (const row of records.activities ?? []) {
    // Refill missing files for matching ids, but don't stage streams under a discarded id.
    const id = stringField(row.id)
    const localId = activityIds?.get(id)
    if (localId && localId !== id) continue
    if (row.raw_file_hash || row.raw_file_ext) {
      const hash = stringField(row.raw_file_hash)
      const ext = stringField(row.raw_file_ext)
      if (!/^[\w-]+$/.test(hash) || !/^[a-z0-9]+$/i.test(ext))
        invalidBackup('Invalid raw file path')
      paths.add(`raw/${hash}.${ext}`)
    }
    if (row.stream_hash) {
      if (!/^[\w-]+$/.test(id)) invalidBackup('Invalid stream path')
      paths.add(`streams/${id}.json.gz`)
    }
  }
  return paths
}

/** Snapshots user-owned records and their referenced sandbox files, excluding device state. */
export async function createProfileBackup(db: LocalDatabase): Promise<Uint8Array<ArrayBuffer>> {
  const records: Records = {}
  for (const table of tables) {
    records[table] = await db.query(`SELECT ${columns[table].join(', ')} FROM ${table}`)
  }
  const json = JSON.stringify({ schemaVersion: LOCAL_SCHEMA_VERSION, tables: records })
  const files = new Map<string, Uint8Array>([[MANIFEST, new TextEncoder().encode(json)]])
  for (const path of referencedFiles(records)) {
    const bytes = await db.driver.readFile(path)
    if (!bytes) throw new Error('Missing file referenced by local profile')
    files.set(path, bytes)
  }
  return createStoredZip(files)
}

function deduplicate(
  existing: SqlRow[],
  incoming: SqlRow[],
  key: (row: SqlRow) => SqlValue | undefined,
) {
  const ids = new Set(existing.map((row) => stringField(row.id)))
  const keys = new Map(existing.map((row) => [key(row), stringField(row.id)]))
  const aliases = new Map<string, string>()
  const added = incoming.filter((row) => {
    const id = stringField(row.id)
    const value = key(row)
    const match = ids.has(id) ? id : value != null ? keys.get(value) : undefined
    if (match) {
      aliases.set(id, match)
      return false
    }
    ids.add(id)
    keys.set(value, id)
    return true
  })
  return { added, aliases }
}

function remapGear(row: Record<string, unknown>, aliases: Map<string, string>) {
  for (const key of Object.keys(row)) {
    const value = row[key]
    if ((key === 'gear_id' || key.endsWith('_gear_id')) && typeof value === 'string') {
      row[key] = aliases.get(value) ?? value
    }
  }
}

async function mergeRecords(db: LocalDatabase, records: Records, archive: ZipArchive) {
  const gears = deduplicate(
    await db.query('SELECT id, gear_type, nickname FROM gears'),
    records.gears ?? [],
    (row) => JSON.stringify([stringField(row.gear_type), stringField(row.nickname).trim()]),
  )
  const activities = deduplicate(
    await db.query('SELECT id, dedup_key FROM activities'),
    records.activities ?? [],
    (row) => row.dedup_key,
  )
  const paths = referencedFiles(records, activities.aliases)
  records.gears = gears.added
  records.activities = activities.added
  for (const profile of records.user_profile ?? []) {
    const defaults = parseJson(stringField(profile.default_gear_json))
    if (!isObject(defaults)) invalidBackup('Invalid default gear')
    remapGear(defaults, gears.aliases)
    profile.default_gear_json = JSON.stringify(defaults)
  }

  const statements: SqlStatement[] = []
  const seq = await db.nextSyncSeq()
  for (const table of tables) {
    const fields = columns[table]
    const singleton = table === 'user_profile' || table === 'health_targets'
    const mode = singleton ? 'REPLACE' : 'IGNORE'
    const sql = `INSERT OR ${mode} INTO ${table} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`
    for (const row of records[table] ?? []) {
      if (typeof row.activity_id === 'string')
        row.activity_id = activities.aliases.get(row.activity_id) ?? row.activity_id
      if (typeof row.gear_id === 'string')
        row.gear_id = gears.aliases.get(row.gear_id) ?? row.gear_id
      if (singleton) {
        const current = await db.queryOne(`SELECT * FROM ${table} WHERE id = ?`, [row.id!])
        if (current) {
          const changed = fields.filter(
            (key) =>
              !['version', 'sync_seq', 'updated_at', 'field_clocks_json'].includes(key) &&
              row[key] !== current[key],
          )
          if (!changed.length) continue
          row.version = Math.max(Number(row.version), Number(current.version) + 1)
        }
      }
      if (fields.includes('sync_seq')) row.sync_seq = seq
      statements.push({ sql, params: fields.map((field) => row[field] ?? null) })
    }
  }

  // Only write referenced files, and roll back new files if the SQLite transaction fails.
  const written: string[] = []
  try {
    for (const path of paths) {
      if (await db.driver.existsFile(path)) continue
      const bytes = await archive.readEntry(path)
      if (!bytes) invalidBackup('Missing file in local backup')
      written.push(path)
      if (path.startsWith('streams/')) {
        const activityId = path.slice('streams/'.length, -'.json.gz'.length)
        written.push(`streams/${activityId}.gps.json.gz`)
        await db.restoreActivityStreams(activityId, bytes)
      } else {
        await db.driver.writeFile(path, bytes)
      }
    }
    await db.executeBatch(statements)
  } catch (error) {
    await Promise.allSettled(written.map((path) => db.driver.deleteFile(path)))
    throw error
  }
  return { activities: activities.added.length, gears: gears.added.length, gearIds: gears.aliases }
}

/** Converts the server's JSON array sections into the local schema. */
async function readServerRecords(db: LocalDatabase, archive: ZipArchive) {
  const records: Records = {}
  const now = new Date().toISOString()
  const stamp = await db.tickHlc()
  const profile = await db.queryOne('SELECT timezone FROM user_profile WHERE id = ?', [
    LOCAL_USER_ID,
  ])
  for (const table of ['gears', 'goals', 'activities'] as const) {
    const data = await archive.readEntry(`data/${table === 'goals' ? 'user_goals' : table}.json`)
    if (!data) continue
    const rows = parseJson(new TextDecoder().decode(data))
    if (!Array.isArray(rows)) invalidBackup('Expected an array in server profile archive')
    records[table] = rows.map((input: unknown) => {
      if (!isObject(input)) invalidBackup('Invalid server profile record')
      const row: SqlRow = {}
      for (const key of columns[table]) {
        const value = input[key]
        row[key] = typeof value === 'boolean' ? Number(value) : sqlValue(value ?? null)
      }
      row.id = stringField(row.id)
      row.user_id = LOCAL_USER_ID
      row.version = 1
      row.created_at ??= now
      row.updated_at = now
      row.field_clocks_json = serializeFieldClocks(stampFieldClocks({}, columns[table], stamp))
      if (table === 'gears') {
        row.active ??= 1
      } else if (table === 'goals') {
        stringField(row.interval)
        stringField(row.goal_type)
        stringField(row.activity_type)
      } else {
        const start = stringField(row.start_time)
        if (!Number.isFinite(Date.parse(start))) invalidBackup('Invalid activity start time')
        const timezone = stringField(row.timezone ?? profile?.timezone)
        row.name = stringField(row.name)
        row.activity_type = stringField(row.activity_type)
        row.timezone = timezone
        row.local_date = toLocalDateString(start, timezone)
        row.distance ??= 0
        row.is_hidden ??= 0
        row.visibility ??= 'private'
        row.privacy_json = JSON.stringify(
          Object.fromEntries(
            Object.entries(input).filter(
              ([key, value]) => key.startsWith('hide_') && typeof value === 'boolean',
            ),
          ),
        )
        row.raw_file_hash = null
        row.raw_file_ext = null
        row.raw_file_name = null
        row.stream_hash = null
        row.route_preview_json = null
        row.has_gps = 0
      }
      return row
    })
  }
  return records
}

async function importServerArchive(ctx: LocalEngineContext, archive: ZipArchive) {
  const records = await readServerRecords(ctx.db, archive)
  const tracks = archive.entries.filter((entry) =>
    /^activity_files\/[^/]+\.(fit|gpx|tcx)(\.gz)?$/i.test(entry.normalizedName),
  )
  const byId = new Map(
    tracks.map((entry) => [entry.normalizedName.split('/')[1]!.split('.')[0]!, entry]),
  )
  const activities = new Map(records.activities?.map((row) => [stringField(row.id), row]))
  // Restore manual entries directly. Retained tracks go through the normal parser for streams and metrics.
  records.activities = [...activities.entries()]
    .filter(([id]) => !byId.has(id))
    .map(([, row]) => row)
  const merged = await mergeRecords(ctx.db, records, archive)
  let incomplete = false
  for (const [id, entry] of byId) {
    if (await ctx.db.queryOne('SELECT id FROM activities WHERE id = ?', [id])) continue
    const row = activities.get(id)
    const gear = row?.gear_id
    try {
      const bytes = await archive.readEntry(entry)
      if (!bytes) invalidBackup('Missing source track')
      const ingested = await ingestActivityFileBytes(
        ctx,
        bytes,
        entry.normalizedName.split('/')[1]!,
        {
          transferBytes: true,
          nameOverride: typeof row?.name === 'string' ? row.name : null,
          descriptionOverride: typeof row?.description === 'string' ? row.description : null,
          gearIdOverride: typeof gear === 'string' ? (merged.gearIds.get(gear) ?? gear) : null,
        },
      )
      merged.activities += ingested.activityIds.length
    } catch (error) {
      if (!(error instanceof ActivityParseError || error instanceof ZipFormatError)) throw error
      incomplete = true
    }
  }
  if (incomplete && !merged.activities && !merged.gears && !records.goals?.length)
    invalidBackup('No valid activity files')
  return { imported: { activities: merged.activities, gears: merged.gears }, incomplete }
}

/** Restores a local backup or imports an existing server, Strava or generic activity archive. */
export async function importProfileArchive(
  ctx: LocalEngineContext,
  bytes: Uint8Array | Blob,
  filename: string,
) {
  const archive = bytes instanceof Uint8Array ? openZipArchive(bytes) : await openZipBlob(bytes)
  return withLocalWrite(ctx, (locked) => restoreArchive(locked, archive, bytes, filename))
}

async function restoreArchive(
  ctx: LocalEngineContext,
  archive: ZipArchive,
  bytes: Uint8Array | Blob,
  filename: string,
) {
  const snapshot = await archive.readEntry(MANIFEST)
  if (snapshot) {
    const { activities, gears } = await mergeRecords(ctx.db, readSnapshot(snapshot), archive)
    return { imported: { activities, gears }, incomplete: false }
  }
  if (
    ['data/gears.json', 'data/user_goals.json', 'data/activities.json'].some((path) =>
      archive.has(path),
    )
  ) {
    return importServerArchive(ctx, archive)
  }
  const result = await bulkImportArchiveBytes(ctx, bytes, filename, 'auto')
  if (result.failedCount && !result.createdCount && !result.duplicateCount && !result.gearsCreated)
    invalidBackup('No valid activity files')
  return {
    imported: { activities: result.createdCount, gears: result.gearsCreated },
    incomplete: result.failedCount > 0,
  }
}
