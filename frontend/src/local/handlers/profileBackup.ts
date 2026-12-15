import { LOCAL_HEALTH_TARGETS_ID, LOCAL_USER_ID, type LocalDatabase } from '../db/database'
import type { SqlRow, SqlStatement, SqlValue } from '../db/driver'
import {
  type HlcTimestamp,
  parseFieldClocks,
  serializeFieldClocks,
  stampFieldClocks,
} from '../db/hlc'
import { LOCAL_SCHEMA_VERSION } from '../db/schema'
import { openZipArchive, openZipBlob, type ZipArchive } from '../parsers/zipReader'
import { writeStoredZipStream } from '../parsers/zipWriter'
import { fastingOverlaps, type FastingInterval } from './fasting'
import { BulkImportError, bulkImportArchiveBytes } from './bulkImport'
import { type LocalEngineContext, withLocalWrite } from './httpHelpers'

import {
  columns,
  invalidBackup,
  isObject,
  parseJson,
  type Records,
  requiredColumn,
  sqlValue,
  stringField,
  tables,
  type Table,
  indexActivities,
  jsonObject,
} from './profileRecords'
import { readServerRecords, serverSection } from './serverProfile'
import { validSleepStages } from './sleep'

const MANIFEST = 'velotrace-local-backup.json'

function readSnapshot(bytes: Uint8Array): Records {
  const payload = parseJson(new TextDecoder().decode(bytes))
  if (
    !isObject(payload) ||
    (payload.schemaVersion !== 2 && payload.schemaVersion !== LOCAL_SCHEMA_VERSION) ||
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
      if (!isObject(row)) invalidBackup('Invalid backup record')
      if (payload.schemaVersion === 2 && table === 'health_sleep') row.sleep_extra_json = null
      if (Object.keys(row).length !== fields.length) invalidBackup('Invalid backup record')
      const result: SqlRow = {}
      for (const field of fields) {
        const value = sqlValue(row[field])
        if (value === null && requiredColumn(table, field))
          throw new BulkImportError(400, 'invalid-input', `Missing ${table}.${field} in backup`)
        if (field === 'id') stringField(value)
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
    'activity_media',
    'activity_power_bests',
    'explorer_tiles',
  ] as const) {
    if (records[table]!.some((row) => !ids.has(row.activity_id))) invalidBackup('Unknown activity')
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
export async function createProfileBackupToFile(db: LocalDatabase, outputPath: string) {
  async function* entries() {
    const records: Records = {}
    for (const table of tables) {
      records[table] = await db.query(`SELECT ${columns[table].join(', ')} FROM ${table}`)
    }
    const paths = referencedFiles(records)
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

function matchGears(existing: SqlRow[], incoming: SqlRow[]) {
  const ids = new Set(existing.map((row) => stringField(row.id)))
  const unique = new Map<string, string | null>()
  for (const row of existing) {
    const key = gearKey(row)
    unique.set(key, unique.has(key) ? null : stringField(row.id))
  }
  // Exact matches own their targets even if a look-alike precedes them in the archive.
  const claimed = new Set(incoming.map((row) => stringField(row.id)).filter((id) => ids.has(id)))
  const aliases = new Map<string, string>()
  const added = incoming.filter((row) => {
    const id = stringField(row.id)
    if (ids.has(id) || aliases.has(id)) return false
    const match = unique.get(gearKey(row))
    if (match && !claimed.has(match)) {
      claimed.add(match)
      aliases.set(id, match)
      return false
    }
    ids.add(id)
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

async function deduplicateEvents(db: LocalDatabase, records: Records) {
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
  if (records.health_fasting?.length) {
    const existing = await db.query(
      'SELECT id, fast_start_time, fast_end_time, status FROM health_fasting',
    )
    const intervals = existing.map(interval)
    records.health_fasting = unmatchedEvents(existing, records.health_fasting, (row) => {
      const fast = interval(row)
      return JSON.stringify([
        Date.parse(fast.fast_start_time),
        fast.fast_end_time === null ? null : Date.parse(fast.fast_end_time),
        fast.status,
      ])
    }).filter((row) => {
      const fast = interval(row)
      if (intervals.some((other) => fastingOverlaps(other, fast))) return false
      intervals.push(fast)
      return true
    })
  }
}

// Each nested group is a separate identity (primary key or business key).
const uniqueKeys = {
  gear_components: [['id']],
  goals: [['id']],
  activity_laps: [['id'], ['activity_id', 'lap_index']],
  activity_media: [['id'], ['activity_id', 'content_hash']],
  footprint_photos: [['id'], ['content_hash']],
  activity_power_bests: [['activity_id', 'duration_seconds']],
  explorer_tiles: [['activity_id', 'tile_x', 'tile_y']],
}

async function deduplicateChildren(
  db: LocalDatabase,
  records: Records,
  rebuilt: Map<string, SqlRow>,
) {
  for (const table of Object.keys(uniqueKeys) as (keyof typeof uniqueKeys)[]) {
    if (!records[table]?.length) continue
    const keys = uniqueKeys[table]
    const fields = keys.flat().join(', ')
    const derived = table === 'activity_power_bests' || table === 'explorer_tiles'
    const existing = await db.query(`SELECT ${fields} FROM ${table}`)
    const seen = new Set<string>()
    const identities = (row: SqlRow) =>
      keys.map((key, i) => JSON.stringify([i, ...key.map((field) => row[field])]))
    for (const row of existing) {
      if (derived && rebuilt.has(String(row.activity_id))) continue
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

async function mergeRecords(
  db: LocalDatabase,
  records: Records,
  activityAliases: Map<string, string>,
  rebuilt = new Map<string, SqlRow>(),
) {
  const gears = matchGears(
    await db.query('SELECT id, gear_type, nickname, brand, model, active FROM gears'),
    records.gears ?? [],
  )
  records.gears = gears.added
  for (const rows of Object.values(records)) {
    for (const row of rows) {
      if (typeof row.activity_id === 'string')
        row.activity_id = activityAliases.get(row.activity_id) ?? row.activity_id
      if (typeof row.gear_id === 'string')
        row.gear_id = gears.aliases.get(row.gear_id) ?? row.gear_id
    }
  }
  await deduplicateChildren(db, records, rebuilt)
  await deduplicateEvents(db, records)

  const statements: SqlStatement[] = []
  let seq: number | undefined
  let stamp: HlcTimestamp | undefined
  const now = new Date().toISOString()
  for (const [id, row] of rebuilt) {
    for (const table of ['activity_power_bests', 'explorer_tiles']) {
      statements.push({ sql: `DELETE FROM ${table} WHERE activity_id = ?`, params: [id] })
    }
    const changed = ['stream_hash', 'has_gps', 'route_preview_json']
    if (row.raw_file_hash) changed.push('raw_file_hash', 'raw_file_ext', 'raw_file_name')
    seq ??= await db.nextSyncSeq()
    statements.push({
      sql: `UPDATE activities SET ${changed.map((field) => field + ' = ?').join(', ')}, sync_seq = ?, updated_at = ? WHERE id = ?`,
      params: [...changed.map((field) => row[field] ?? null), seq, now, id],
    })
  }
  for (const table of tables) {
    const rows = records[table]
    if (!rows?.length) continue
    const fields = columns[table]
    const values = fields.filter((key) => !bookkeeping.has(key))
    const daily = dailyTables.has(table)
    const singleton = table === 'user_profile' || table === 'health_targets'
    const existing = daily || singleton ? await db.query(`SELECT * FROM ${table}`) : []
    const byId = new Map(existing.map((row) => [row.id, row]))
    const byDate = new Map(daily ? existing.map((row) => [row.date, row]) : [])
    const insert = `INSERT INTO ${table} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`
    for (const row of rows) {
      const sameId = byId.get(row.id)
      const sameDate = daily ? byDate.get(row.date) : undefined
      if (sameId && sameDate && sameId.id !== sameDate.id) {
        statements.push({ sql: `DELETE FROM ${table} WHERE id = ?`, params: [sameDate.id!] })
        byId.delete(sameDate.id)
        byDate.delete(sameDate.date)
      }
      const current = sameId ?? sameDate
      if (current && table === 'user_profile') mergeSettings(row, current, gears.aliases)
      const edited = current
        ? values.filter((key) => (row[key] ?? null) !== (current[key] ?? null))
        : values
      if (current && !edited.length) continue
      if (fields.includes('sync_seq')) {
        seq ??= await db.nextSyncSeq()
        row.sync_seq = seq
      }
      if (current) {
        if (daily) byDate.delete(current.date)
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
      if (daily) {
        byId.set(row.id, row)
        byDate.set(row.date, row)
      }
    }
  }
  if (statements.length) await db.executeBatch(statements)
  return { activities: records.activities?.length ?? 0, gears: gears.added.length }
}

async function restoreLocalFiles(
  db: LocalDatabase,
  archive: ZipArchive,
  paths: Set<string>,
  originalFiles: Map<string, Uint8Array | null>,
) {
  for (const path of paths) {
    if (await db.driver.existsFile(path)) continue
    const bytes = await archive.readEntry(path)
    if (!bytes) invalidBackup('Missing file in local backup')
    originalFiles.set(path, null)
    if (path.startsWith('streams/')) {
      const activityId = path.slice('streams/'.length, -'.json.gz'.length)
      const gps = `streams/${activityId}.gps.json.gz`
      originalFiles.set(gps, await db.driver.readFile(gps))
      await db.restoreActivityStreams(activityId, bytes)
    } else {
      await db.driver.writeFile(path, bytes)
    }
  }
}

/** Checks only the directory, including shards and archives with just a data/ folder. */
export function isProfileArchive(archive: ZipArchive) {
  return archive.has(MANIFEST) || archive.entries.some((entry) => serverSection(entry) !== null)
}

/** Restores a local backup or imports an existing server, Strava or generic activity archive. */
export async function importProfileArchive(
  ctx: LocalEngineContext,
  bytes: Uint8Array | Blob,
  filename: string,
) {
  const archive = bytes instanceof Uint8Array ? openZipArchive(bytes) : await openZipBlob(bytes)
  return withLocalWrite(ctx, async (locked) => {
    if (!isProfileArchive(archive)) {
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
      await db.query('SELECT id, dedup_key, start_time, stream_hash FROM activities'),
    )
    const originalFiles = new Map<string, Uint8Array | null>()
    try {
      const snapshot = await archive.readEntry(MANIFEST)
      if (snapshot) {
        const records = readSnapshot(snapshot)
        const added = records.activities!.filter(index.add)
        const paths = referencedFiles(records, index.aliases)
        records.activities = added
        await restoreLocalFiles(db, archive, paths, originalFiles)
        return { imported: await mergeRecords(db, records, index.aliases), incomplete: false }
      }
      const { records, incomplete, rebuilt } = await readServerRecords(
        db,
        archive,
        index,
        originalFiles,
      )
      return { imported: await mergeRecords(db, records, index.aliases, rebuilt), incomplete }
    } catch (error) {
      await Promise.all(
        Array.from(originalFiles, async ([path, previous]) => {
          if (previous === null) await db.driver.deleteFile(path)
          else await db.driver.writeFile(path, previous)
        }),
      )
      throw error
    }
  })
}
