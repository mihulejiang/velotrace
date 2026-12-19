import { parseTimestampMs } from '../compute/metrics'
import { LOCAL_HEALTH_TARGETS_ID, LOCAL_USER_ID, type LocalDatabase } from '../db/database'
import type { SqlRow, SqlStatement, SqlValue } from '../db/driver'
import {
  type HlcTimestamp,
  parseFieldClocks,
  serializeFieldClocks,
  stampFieldClocks,
} from '../db/hlc'
import { LOCAL_SCHEMA_VERSION } from '../db/schema'
import { deriveStreamMetrics } from '../parsers/activityParsers'
import { openZipArchive, openZipBlob, type ZipArchive } from '../parsers/zipReader'
import { writeStoredZipStream } from '../parsers/zipWriter'
import { fastingDuration, fastingOverlaps, type FastingInterval } from './fasting'
import { BulkImportError, bulkImportArchiveBytes } from './bulkImport'
import { type LocalEngineContext, withLocalWrite } from './httpHelpers'

import {
  type ActivityIndex,
  columns,
  invalidBackup,
  isObject,
  mergeStreamBundle,
  parseJson,
  preserveStreams,
  type Records,
  requiredColumn,
  sqlValue,
  streamRecords,
  stringField,
  tables,
  type Table,
  indexActivities,
  indexFootprintPhotos,
  jsonObject,
  weightComposition,
  workoutTables,
} from './profileRecords'
import { readServerRecords, serverSection } from './serverProfile'
import { validSleepStages } from './sleep'

const MANIFEST = 'velotrace-local-backup.json'
const PROFILE_JSON = 'profile.json'

/** Recognize backups without extracting any files or loading their payloads. */
export function profileFormat(archive: ZipArchive) {
  if (archive.has(MANIFEST)) return MANIFEST
  if (
    archive.has(PROFILE_JSON) &&
    archive.entries.some((entry) => /^files\/(raw|streams|media)\//.test(entry.normalizedName))
  )
    return PROFILE_JSON
  return archive.entries.some((entry) => serverSection(entry) !== null) ? 'server' : null
}

function readSnapshot(bytes: Uint8Array): Records {
  const payload = parseJson(new TextDecoder().decode(bytes))
  if (
    !isObject(payload) ||
    typeof payload.schemaVersion !== 'number' ||
    !Number.isInteger(payload.schemaVersion) ||
    payload.schemaVersion < 2 ||
    payload.schemaVersion > LOCAL_SCHEMA_VERSION ||
    !isObject(payload.tables)
  ) {
    invalidBackup('Invalid local backup format or version')
  }
  const records: Records = {}
  for (const table of tables) {
    if (payload.schemaVersion < 5 && workoutTables.some((key) => key === table)) continue
    const rows = payload.tables[table]
    const fields =
      table === 'health_weight' && payload.schemaVersion < 4
        ? columns[table].filter(
            (key) => !['physique_rating', 'visceral_fat', 'metabolic_age'].includes(key),
          )
        : columns[table]
    if (!Array.isArray(rows)) invalidBackup('Missing table in local backup')
    records[table] = rows.map((row: unknown) => {
      if (!isObject(row)) invalidBackup('Invalid backup record')
      if (payload.schemaVersion === 2 && table === 'health_sleep') row.sleep_extra_json = null
      if (table === 'footprint_photos') row.source_hash ??= null
      if (table === 'health_weight' && !weightComposition(row))
        invalidBackup('Invalid weight metrics')
      if (Object.keys(row).length !== fields.length) invalidBackup('Invalid backup record')
      const result: SqlRow = {}
      for (const field of fields) {
        const value = sqlValue(row[field])
        if (value === null && requiredColumn(table, field))
          throw new BulkImportError(400, 'invalid-input', `Missing ${table}.${field} in backup`)
        if (field === 'id') {
          if (table === 'activity_exercise_titles') {
            if (!Number.isSafeInteger(value)) invalidBackup('Invalid exercise title ID')
          } else stringField(value)
        }
        if (field === 'user_id' && value !== LOCAL_USER_ID) invalidBackup('Unexpected record owner')
        if (field.endsWith('_json') && value !== null) {
          const data = parseJson(stringField(value))
          if (field === 'sleep_stages_json' && !validSleepStages(data))
            invalidBackup('Invalid sleep stages')
          if (field === 'sleep_extra_json' && !isObject(data))
            invalidBackup('Invalid sleep metrics')
        }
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
  const ids = new Set(records.activities!.map((row) => row.id))
  for (const table of [
    'activity_laps',
    'activity_sets',
    'activity_workout_steps',
    'activity_media',
    'activity_power_bests',
    'explorer_tiles',
  ] as const) {
    if (records[table]?.some((row) => !ids.has(row.activity_id))) invalidBackup('Unknown activity')
  }
  return records
}

function mediaFiles(records: Records): Set<string> {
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
  return paths
}

function activityFiles(row: SqlRow) {
  const id = stringField(row.id)
  let raw = null
  if (row.raw_file_hash || row.raw_file_ext) {
    const hash = stringField(row.raw_file_hash)
    const ext = stringField(row.raw_file_ext)
    if (!/^[\w-]+$/.test(hash) || !/^[a-z0-9]+$/i.test(ext)) invalidBackup('Invalid raw file path')
    raw = `raw/${hash}.${ext}`
  }
  if (row.stream_hash && !/^[\w-]+$/.test(id)) invalidBackup('Invalid stream path')
  return { id, raw, stream: row.stream_hash ? `streams/${id}.json.gz` : null }
}

/** Snapshots user-owned records and their referenced sandbox files, excluding device state. */
export async function createProfileBackupToFile(db: LocalDatabase, outputPath: string) {
  async function* entries() {
    const records: Records = {}
    for (const table of tables) {
      records[table] = await db.query(`SELECT ${columns[table].join(', ')} FROM ${table}`)
    }
    const paths = mediaFiles(records)
    for (const row of records.activities!) {
      const { raw, stream } = activityFiles(row)
      if (raw) paths.add(raw)
      if (stream) paths.add(stream)
    }
    const json = JSON.stringify({ schemaVersion: LOCAL_SCHEMA_VERSION, tables: records })
    yield { name: MANIFEST, data: new TextEncoder().encode(json) }
    for (const name of paths) {
      yield { name, data: (limit: number) => db.driver.readFile(name, limit) }
    }
  }
  return db.driver.writeFileStream(outputPath, (write) => writeStoredZipStream(entries(), write))
}

function gearKey(row: SqlRow) {
  return JSON.stringify([
    stringField(row.gear_type),
    stringField(row.nickname).trim(),
    row.brand ?? '',
    row.model ?? '',
    Boolean(row.active),
  ])
}

function matchByKey(existing: SqlRow[], incoming: SqlRow[], keyOf: (row: SqlRow) => string) {
  const ids = new Set(existing.map((row) => stringField(row.id)))
  const reserved = new Set(incoming.map((row) => row.id))
  const unique = new Map<string, string | null>()
  for (const row of existing) {
    if (reserved.has(row.id)) continue
    const key = keyOf(row)
    unique.set(key, unique.has(key) ? null : stringField(row.id))
  }
  const aliases = new Map<string, string>()
  const added = incoming.filter((row) => {
    const id = stringField(row.id)
    if (ids.has(id)) return false
    ids.add(id)
    const key = keyOf(row)
    const match = unique.get(key)
    if (match) {
      unique.delete(key)
      aliases.set(id, match)
      return false
    }
    return true
  })
  return { added, aliases }
}

function mergeSettings(profile: SqlRow, current: SqlRow, gearIds: Map<string, string>) {
  for (const field of ['privacy_json', 'default_gear_json']) {
    const before = jsonObject(current[field])
    const next = jsonObject(profile[field])
    if (field === 'default_gear_json') {
      for (const [key, value] of Object.entries(next)) {
        if (key.endsWith('_gear_id') && typeof value === 'string')
          next[key] = gearIds.get(value) ?? value
      }
    }
    const changed = [...new Set([...Object.keys(before), ...Object.keys(next)])].some(
      (key) => key !== 'version' && before[key] !== next[key],
    )
    if (changed) {
      next.version = Math.max(Number(before.version ?? 1), Number(next.version ?? 1)) + 1
      profile[field] = JSON.stringify(next)
    } else {
      profile[field] = current[field]!
    }
  }
}

// Reserve exact IDs first. Only rows present before the import can be claimed by value.
function unmatchedEvents(existing: SqlRow[], incoming: SqlRow[], key: (row: SqlRow) => string) {
  const ids = new Set(existing.map((row) => row.id))
  const reserved = new Set(incoming.map((row) => row.id))
  const remaining = new Map<string, number>()
  for (const row of existing) {
    if (reserved.has(row.id)) continue
    const value = key(row)
    remaining.set(value, (remaining.get(value) ?? 0) + 1)
  }
  return incoming.filter((row) => {
    if (ids.has(row.id)) return false
    ids.add(row.id)
    const value = key(row)
    const count = remaining.get(value) ?? 0
    if (!count) return true
    remaining.set(value, count - 1)
    return false
  })
}

function interval(row: SqlRow): FastingInterval {
  return {
    fast_start_time: stringField(row.fast_start_time),
    fast_end_time: row.fast_end_time == null ? null : stringField(row.fast_end_time),
    status: stringField(row.status),
  }
}

function mergeFasts(existing: SqlRow[], incoming: SqlRow[]) {
  const intervals = existing.map(interval)
  // Close the current fast before testing new intervals or inserting another open session.
  const active = existing.findIndex(
    (row) => row.status === 'in_progress' && row.fast_end_time === null,
  )
  const update = active >= 0 && incoming.find((row) => row.id === existing[active]!.id)
  const rows: SqlRow[] = []
  if (update) {
    const fast = interval(update)
    const duration = fastingDuration(fast)
    if (typeof duration === 'string') invalidBackup(duration)
    if (!intervals.some((other, index) => index !== active && fastingOverlaps(other, fast))) {
      update.actual_duration_seconds = duration
      intervals[active] = fast
      rows.push(update)
    }
  }
  const unmatched = unmatchedEvents(existing, incoming, (row) => {
    const fast = interval(row)
    return JSON.stringify([
      Date.parse(fast.fast_start_time),
      fast.fast_end_time === null ? null : Date.parse(fast.fast_end_time),
      fast.status,
    ])
  })
  for (const row of unmatched) {
    const fast = interval(row)
    if (intervals.some((other) => fastingOverlaps(other, fast))) continue
    intervals.push(fast)
    rows.push(row)
  }
  return rows
}

// Each nested group is a separate identity (primary key or business key).
const uniqueKeys = {
  activity_laps: [['id'], ['activity_id', 'lap_index']],
  activity_media: [['id'], ['activity_id', 'content_hash']],
  activity_power_bests: [['activity_id', 'duration_seconds']],
  explorer_tiles: [['activity_id', 'tile_x', 'tile_y']],
}

async function deduplicateChildren(
  db: LocalDatabase,
  records: Records,
  rebuilt: ActivityIndex['rebuilt'],
) {
  if (records.activity_exercise_titles?.length) {
    const existing = await db.query(
      'SELECT id, exercise_category, exercise_name FROM activity_exercise_titles',
    )
    const key = (row: SqlRow) => JSON.stringify([row.exercise_category, row.exercise_name])
    const seen = new Set(existing.map(key))
    const ids = new Set(existing.map((row) => row.id))
    let lastId = 0
    for (const row of [...existing, ...records.activity_exercise_titles]) {
      lastId = Math.max(lastId, Number(row.id ?? 0))
    }
    records.activity_exercise_titles = records.activity_exercise_titles.filter((row) => {
      const pair = key(row)
      if (seen.has(pair)) return false
      seen.add(pair)
      // Different catalogues can assign the same integer ID to unrelated exercises.
      if (row.id == null || ids.has(row.id)) row.id = ++lastId
      ids.add(row.id)
      return true
    })
  }
  for (const table of ['activity_sets', 'activity_workout_steps'] as const) {
    if (!records[table]?.length) continue
    const existing = await db.query(`SELECT * FROM ${table}`)
    const fields = columns[table].filter((key) => key !== 'id')
    // Match each occurrence once so a routine can contain identical consecutive sets.
    records[table] = unmatchedEvents(existing, records[table], (row) =>
      JSON.stringify(
        fields.map((field) => (field === 'start_time' ? parseTimestampMs(row[field]) : row[field])),
      ),
    )
  }
  for (const table of ['gear_components', 'goals'] as const) {
    if (!records[table]?.length) continue
    const fields = columns[table].filter((key) => key !== 'created_at' && !bookkeeping.has(key))
    const existing = await db.query(`SELECT id, ${fields.join(', ')} FROM ${table}`)
    records[table] = matchByKey(existing, records[table], (row) =>
      JSON.stringify(fields.map((field) => row[field] ?? null)),
    ).added
  }
  for (const table of Object.keys(uniqueKeys) as (keyof typeof uniqueKeys)[]) {
    if (!records[table]?.length) continue
    const keys = uniqueKeys[table]
    const fields = keys.flat().join(', ')
    const replaced =
      table === 'activity_power_bests' || table === 'explorer_tiles' ? rebuilt[table] : null
    const existing = await db.query(`SELECT ${fields} FROM ${table}`)
    const seen = new Set<string>()
    const identities = (row: SqlRow) =>
      keys.map((key, i) => JSON.stringify([i, ...key.map((field) => row[field])]))
    for (const row of existing) {
      if (replaced?.has(String(row.activity_id))) continue
      for (const value of identities(row)) seen.add(value)
    }
    records[table] = records[table].filter((row) => {
      const values = identities(row)
      if (values.some((value) => seen.has(value))) return false
      for (const value of values) seen.add(value)
      return true
    })
  }
}

const dailyTables = new Set<Table>([
  'health_weight',
  'health_sleep',
  'health_steps',
  'health_water',
])
const bookkeeping = new Set([
  'id',
  'user_id',
  'version',
  'sync_seq',
  'updated_at',
  'field_clocks_json',
])

const fileFields = [
  'strava_activity_id',
  'dedup_key',
  'stream_hash',
  'has_gps',
  'route_preview_json',
  'raw_file_hash',
  'raw_file_ext',
  'raw_file_name',
]

async function mergeRecords(db: LocalDatabase, records: Records, index: ActivityIndex) {
  const gears = matchByKey(
    await db.query('SELECT id, gear_type, nickname, brand, model, active FROM gears'),
    records.gears ?? [],
    gearKey,
  )
  records.gears = gears.added
  for (const rows of Object.values(records)) {
    for (const row of rows) {
      if (typeof row.activity_id === 'string')
        row.activity_id = index.aliases.get(row.activity_id) ?? row.activity_id
      if (typeof row.gear_id === 'string')
        row.gear_id = gears.aliases.get(row.gear_id) ?? row.gear_id
    }
  }
  const workoutSections = workoutTables.filter((table) => records[table]?.length)
  await deduplicateChildren(db, records, index.rebuilt)
  if (records.health_poop?.length) {
    const existing = await db.query(
      'SELECT id, date_time, bristol_type, color, notes FROM health_poop',
    )
    records.health_poop = unmatchedEvents(existing, records.health_poop, (row) =>
      JSON.stringify([
        Date.parse(stringField(row.date_time)),
        row.bristol_type,
        row.color,
        row.notes,
      ]),
    )
  }

  const statements: SqlStatement[] = []
  let seq: number | undefined
  let stamp: HlcTimestamp | undefined
  const now = new Date().toISOString()
  for (const [table, ids] of Object.entries(index.rebuilt)) {
    for (const id of ids) {
      statements.push({ sql: `DELETE FROM ${table} WHERE activity_id = ?`, params: [id] })
    }
  }
  for (const [id, photo] of index.photoUpdates) {
    seq ??= await db.nextSyncSeq()
    statements.push({
      sql: 'UPDATE footprint_photos SET content_hash = ?, file_path = ?, mime_type = ?, sync_seq = ?, updated_at = ? WHERE id = ?',
      params: [photo.content_hash!, photo.file_path!, photo.mime_type!, seq, now, id],
    })
  }
  for (const [id, row] of index.fileUpdates) {
    const existing = index.byId.get(id)!
    const changed = fileFields.filter((field) => field in row && row[field] !== existing[field])
    if (!changed.length) continue
    if (changed.includes('strava_activity_id')) {
      stamp ??= await db.tickHlc()
      row.field_clocks_json = serializeFieldClocks(
        stampFieldClocks(
          parseFieldClocks(stringField(existing.field_clocks_json)),
          ['strava_activity_id'],
          stamp,
        ),
      )
      changed.push('field_clocks_json')
    }
    seq ??= await db.nextSyncSeq()
    statements.push({
      sql: `UPDATE activities SET ${changed.map((field) => field + ' = ?').join(', ')}, sync_seq = ?, updated_at = ? WHERE id = ?`,
      params: [...changed.map((field) => row[field] ?? null), seq, now, id],
    })
  }
  for (const table of tables) {
    let rows = records[table]
    if (!rows?.length) continue
    const fields = columns[table]
    const values = fields.filter((key) => !bookkeeping.has(key))
    const daily = dailyTables.has(table)
    const singleton = table === 'user_profile' || table === 'health_targets'
    const existing =
      daily || singleton || table === 'health_fasting'
        ? await db.query(`SELECT * FROM ${table}`)
        : []
    if (table === 'health_fasting') rows = mergeFasts(existing, rows)
    const byId = new Map(existing.map((row) => [row.id, row]))
    const byDate = new Map<SqlValue | undefined, SqlRow>()
    if (daily) {
      const incoming = new Map(rows.map((row) => [row.id, row]))
      for (const current of existing) {
        const exact = incoming.get(current.id)
        if (!exact) byDate.set(current.date, current)
        else if (exact.date !== current.date) {
          // Vacate all moving dates inside the same transaction, including cycles of swaps.
          statements.push({
            sql: `UPDATE ${table} SET date = ? WHERE id = ?`,
            params: [`restore:${current.id}`, current.id!],
          })
        }
      }
    }
    const insert = `INSERT INTO ${table} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`
    for (const row of rows) {
      const sameId = byId.get(row.id)
      const sameDate = daily ? byDate.get(row.date) : undefined
      if (sameId && sameDate) {
        statements.push({ sql: `DELETE FROM ${table} WHERE id = ?`, params: [sameDate.id!] })
        byDate.delete(sameDate.date)
      }
      const current = sameId ?? sameDate
      if (current && table === 'user_profile') mergeSettings(row, current, gears.aliases)
      if (current && table === 'health_weight') Object.assign(row, weightComposition(row, current))
      const edited = current
        ? values.filter((key) => (row[key] ?? null) !== (current[key] ?? null))
        : values
      if (current && !edited.length) continue
      if (fields.includes('sync_seq')) {
        seq ??= await db.nextSyncSeq()
        row.sync_seq = seq
      }
      if (current) {
        row.id = current.id!
        row.version =
          table === 'user_profile'
            ? Math.max(Number(current.version), Number(row.version)) + 1
            : Number(current.version) + 1
        row.updated_at = now
        const clockKeys = edited.map((field) =>
          field === 'privacy_json' || field === 'default_gear_json' ? field.slice(0, -5) : field,
        )
        stamp ??= await db.tickHlc()
        row.field_clocks_json = serializeFieldClocks(
          stampFieldClocks(
            parseFieldClocks(stringField(current.field_clocks_json)),
            clockKeys,
            stamp,
          ),
        )
        const updates = [...edited, 'version', 'updated_at', 'field_clocks_json', 'sync_seq']
        statements.push({
          sql: `UPDATE ${table} SET ${updates.map((field) => field + ' = ?').join(', ')} WHERE id = ?`,
          params: [...updates.map((field) => row[field] ?? null), current.id!],
        })
      } else {
        if (fields.includes('field_clocks_json') && !row.field_clocks_json) {
          stamp ??= await db.tickHlc()
          row.field_clocks_json = serializeFieldClocks(stampFieldClocks({}, values, stamp))
        }
        statements.push({ sql: insert, params: fields.map((field) => row[field] ?? null) })
      }
    }
  }
  if (statements.length) await db.executeBatch(statements)
  return {
    activities: records.activities?.length ?? 0,
    gears: gears.added.length,
    ...Object.fromEntries(workoutSections.map((table) => [table, records[table]!.length])),
  }
}

async function restoreLocalFiles(
  db: LocalDatabase,
  archive: ZipArchive,
  records: Records,
  index: ActivityIndex,
  originalFiles: Map<string, Uint8Array | null>,
) {
  const prefix = archive.has(MANIFEST) ? '' : 'files/'
  async function read(path: string) {
    const bytes = await archive.readEntry(prefix + path)
    if (!bytes) invalidBackup('Missing file in local backup')
    return bytes
  }
  async function restore(path: string) {
    if (await db.driver.existsFile(path)) return
    const bytes = await read(path)
    originalFiles.set(path, null)
    await db.driver.writeFile(path, bytes)
  }
  if (records.footprint_photos?.length) {
    const photos = await indexFootprintPhotos(db)
    const added: SqlRow[] = []
    for (const photo of records.footprint_photos) {
      const match = photos.find(photo)
      if (!match) {
        photos.remember(photo)
        added.push(photo)
      } else if (await photos.missing(match)) {
        for (const path of mediaFiles({ footprint_photos: [photo] })) await restore(path)
        if (match.content_hash !== photo.content_hash)
          index.photoUpdates.set(stringField(match.id), photo)
      }
    }
    records.footprint_photos = added
  }
  for (const path of mediaFiles(records)) await restore(path)
  const bests = new Map<string, SqlRow[]>()
  const tiles = new Map<string, SqlRow[]>()
  for (const row of records.activities!) {
    const { id, raw, stream } = activityFiles(row)
    const localId = index.aliases.get(id) ?? id
    const existing = index.byId.get(localId)
    const target = existing ? (index.fileUpdates.get(localId) ?? { ...existing }) : row
    if (existing) index.fileUpdates.set(localId, target)
    if (raw && (!target.raw_file_hash || target.raw_file_hash === row.raw_file_hash)) {
      await restore(raw)
      for (const field of ['raw_file_hash', 'raw_file_ext', 'raw_file_name', 'dedup_key']) {
        target[field] ??= row[field] ?? null
      }
    }
    if (!stream) continue
    const bytes = await read(stream)
    let bundle = existing ? await db.readActivityStreams(localId) : null
    if (bundle) {
      const changed = await mergeStreamBundle(
        db,
        target,
        bundle,
        await db.decodeStreams(bytes),
        originalFiles,
      )
      // A partial backup's cached summaries cannot describe the combined samples.
      if (bundle.power?.length) bests.set(id, [])
      if (bundle.lat_lon?.length) tiles.set(id, [])
      if (!changed) continue
      index.rebuild(localId, changed)
    } else {
      await preserveStreams(db, localId, originalFiles)
      bundle = await db.restoreActivityStreams(localId, bytes)
      if (!existing) continue
      target.stream_hash = row.stream_hash!
      index.rebuild(localId, Object.keys(bundle))
    }
    const derived = streamRecords(target, deriveStreamMetrics(bundle))
    if (bundle.power?.length) bests.set(id, derived.bests)
    if (bundle.lat_lon?.length) tiles.set(id, derived.tiles)
  }
  records.activity_power_bests = records
    .activity_power_bests!.filter((row) => !bests.has(stringField(row.activity_id)))
    .concat([...bests.values()].flat())
  records.explorer_tiles = records
    .explorer_tiles!.filter((row) => !tiles.has(stringField(row.activity_id)))
    .concat([...tiles.values()].flat())
}

/** Restores a local backup or imports an existing server, Strava or generic activity archive. */
export async function importProfileArchive(
  ctx: LocalEngineContext,
  bytes: Uint8Array | Blob,
  filename: string,
) {
  const archive = bytes instanceof Uint8Array ? openZipArchive(bytes) : await openZipBlob(bytes)
  return withLocalWrite(ctx, async (locked) => {
    const format = profileFormat(archive)
    if (!format) {
      const result = await bulkImportArchiveBytes(locked, bytes, filename, 'auto')
      if (
        result.failedCount &&
        !result.createdCount &&
        !result.duplicateCount &&
        !result.gearsCreated
      )
        invalidBackup('No valid activity files')
      return {
        imported: { activities: result.createdCount, gears: result.gearsCreated },
        incomplete: result.failedCount > 0,
      }
    }
    const db = locked.db
    const index = indexActivities(
      await db.query(
        `SELECT id, start_time, is_hidden, field_clocks_json, ${fileFields.join(', ')} FROM activities`,
      ),
    )
    const originalFiles = new Map<string, Uint8Array | null>()
    try {
      if (format !== 'server') {
        const snapshot = await archive.readEntry(format)
        if (!snapshot) invalidBackup('Missing local profile')
        const records = readSnapshot(snapshot)
        for (const row of records.activities!) index.reserve(stringField(row.id))
        const added = records.activities!.filter(index.add)
        await restoreLocalFiles(db, archive, records, index, originalFiles)
        records.activities = added
        return { imported: await mergeRecords(db, records, index), incomplete: false }
      }
      const { records, incomplete } = await readServerRecords(db, archive, index, originalFiles)
      return { imported: await mergeRecords(db, records, index), incomplete }
    } catch (error) {
      await Promise.all(
        Array.from(originalFiles, async ([path, previous]) => {
          if (previous !== null) return db.driver.writeFile(path, previous)
          const hash = /^raw\/([\w-]+)\./.exec(path)?.[1]
          if (hash) return db.deleteUnreferencedRawFile(hash, path)
          return db.driver.deleteFile(path)
        }),
      )
      throw error
    }
  })
}
