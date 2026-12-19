import { parseTimestampMs, toLocalDateString } from '../compute/metrics'
import { sha256Hex } from '../db/crypto'
import {
  type ActivityStreamsBundle,
  LOCAL_HEALTH_TARGETS_ID,
  LOCAL_USER_ID,
  type LocalDatabase,
} from '../db/database'
import type { SqlRow } from '../db/driver'
import {
  ActivityParseError,
  deriveStreamMetrics,
  fileSessionKey,
  type ParsedActivityPayload,
} from '../parsers/activityParsers'
import { type ZipArchive, type ZipEntry, ZipFormatError } from '../parsers/zipReader'
import { parseActivityFileInWorker } from '../workers/parseClient'
import { detectImageFormat, PRIVACY_KEYS } from './activities'
import { BulkImportError } from './bulkImport'
import { validWindowDate } from './dateWindows'
import { fastingDuration } from './fasting'
import { sleepFields } from './sleep'
import {
  type ActivityIndex,
  columns,
  indexFootprintPhotos,
  invalidBackup,
  isObject,
  jsonObject,
  mergeStreamBundle,
  mergeStreamSamples,
  parseJson,
  preserveStreams,
  type Records,
  sqlValue,
  streamRecords,
  streamTypes,
  stringField,
  type Table,
  weightComposition,
  workoutTables,
} from './profileRecords'

type Input = Record<string, unknown>
export class OlderProfileArchiveError extends Error {}

const sections = {
  gear: 'gears',
  gears: 'gears',
  gear_components: 'gear_components',
  user_goals: 'goals',
  health_weight: 'health_weight',
  health_sleep: 'health_sleep',
  health_water: 'health_water',
  health_steps: 'health_steps',
  health_poop: 'health_poop',
  health_fasting: 'health_fasting',
} as const
const identitySections = new Set([
  'users',
  'user',
  'user_profile',
  'activities',
  ...Object.keys(sections),
  'user_privacy_settings',
  'user_default_gear',
  'health_targets',
])
const supported = new Set([
  ...identitySections,
  'activity_streams',
  'activity_laps',
  ...workoutTables,
  'activity_power_bests',
  'activity_media',
  'footprint_photos',
])

function sectionName(stem: string) {
  const name = stem.replace(/_?\d+$/, '')
  return name && supported.has(name) ? name : null
}

/** Recognizes both unsharded JSON and the server's numbered component files. */
export function serverSection(entry: ZipEntry) {
  const path = entry.name.startsWith('data/') ? entry.name : entry.normalizedName
  const stem = /^data\/([^/]+)\.json$/.exec(path)?.[1]
  return stem ? sectionName(stem) : null
}

/** Some retained files are only referenced by the server's final counts.json. */
async function checkCounts(archive: ZipArchive, rows: Map<string, number>) {
  const bytes = await archive.readEntry('counts.json')
  if (!bytes) return
  const data = parseJson(new TextDecoder().decode(bytes))
  const counts = Array.isArray(data) ? data[0] : data
  if (!isObject(counts)) invalidBackup('Invalid profile counts')
  const files = new Map([
    ['activity_files', 'activity_files/'],
    ['media', 'activity_media/'],
    ['user_images', 'user_images/'],
    ['footprint_photo_files', 'footprint_photos/'],
  ])
  for (const [key, expected] of Object.entries(counts)) {
    const folder = files.get(key)
    if (!folder && !sectionName(key)) continue
    const actual = folder
      ? archive.entries.filter((entry) => entry.normalizedName.startsWith(folder)).length
      : (rows.get(key) ?? 0)
    if (typeof expected !== 'number' || actual < expected) invalidBackup('Missing archive entries')
  }
}

function record(table: Table, input: Input): SqlRow {
  const row: SqlRow = {}
  for (const key of columns[table]) {
    if (!(key in input) || key.endsWith('_json') || key === 'sync_seq') continue
    const value = input[key]
    row[key] = typeof value === 'boolean' ? Number(value) : sqlValue(value)
  }
  if (columns[table].includes('user_id')) row.user_id = LOCAL_USER_ID
  if (columns[table].includes('version')) {
    row.version ??= 1
    if (!Number.isSafeInteger(row.version) || Number(row.version) < 1)
      invalidBackup('Invalid version')
  }
  const now = new Date().toISOString()
  if (columns[table].includes('created_at')) row.created_at ??= now
  if (columns[table].includes('updated_at')) row.updated_at = now
  return row
}

function instant(value: unknown) {
  const ms = parseTimestampMs(stringField(value))
  if (ms === null || !validWindowDate(String(value).slice(0, 10)))
    invalidBackup('Invalid timestamp')
  return new Date(ms).toISOString()
}

function simpleRecord(
  db: LocalDatabase,
  table: (typeof sections)[keyof typeof sections],
  input: Input,
) {
  const row = record(table, input)
  row.id = stringField(row.id ?? (table.startsWith('health_') ? db.newId() : null))
  if (table === 'gears' || table === 'gear_components') {
    row.active ??= 1
    if (table === 'gears') {
      stringField(row.gear_type)
      stringField(row.nickname)
    } else {
      stringField(row.gear_id)
      stringField(row.type)
      row.brand ??= ''
      row.model ??= ''
    }
  } else if (table === 'goals') {
    stringField(row.interval)
    stringField(row.activity_type)
    stringField(row.goal_type)
  } else if (table === 'health_poop') {
    row.date_time = instant(row.date_time)
    if (typeof row.bristol_type === 'string' && /^type_[1-7]$/.test(row.bristol_type))
      row.bristol_type = Number(row.bristol_type.slice(-1))
    if (
      row.bristol_type != null &&
      (!Number.isInteger(row.bristol_type) ||
        Number(row.bristol_type) < 1 ||
        Number(row.bristol_type) > 7)
    )
      invalidBackup('Invalid Bristol type')
  } else if (table === 'health_fasting') {
    row.fast_start_time = instant(row.fast_start_time)
    row.fast_end_time = row.fast_end_time == null ? null : instant(row.fast_end_time)
    row.status ??= row.fast_end_time ? 'completed' : 'in_progress'
    const status = stringField(row.status)
    if (!['in_progress', 'completed', 'broken', 'cancelled'].includes(status))
      invalidBackup('Invalid fasting status')
    // Older server exports can include a cancelled session with no interval.
    const duration =
      status === 'cancelled' && row.fast_end_time === null
        ? null
        : fastingDuration({
            fast_start_time: row.fast_start_time,
            fast_end_time: row.fast_end_time,
            status,
          })
    if (typeof duration === 'string') invalidBackup(duration)
    row.actual_duration_seconds = duration
  } else {
    if (!validWindowDate(stringField(row.date))) invalidBackup('Invalid health date')
    if (table === 'health_sleep') {
      const fields = sleepFields(input)
      if (!fields) invalidBackup('Invalid sleep metrics')
      Object.assign(row, fields)
      row.source ??= 'manual'
    } else {
      const field = {
        health_weight: 'weight_kg',
        health_water: 'amount_ml',
        health_steps: 'steps',
      }[table]
      if (typeof row[field] !== 'number') invalidBackup('Missing daily health value')
      if (table === 'health_weight' && !weightComposition(input))
        invalidBackup('Invalid weight metrics')
    }
  }
  return row
}

function activityRow(input: Input, timezone: string) {
  const row = record('activities', input)
  const id = stringField(row.id)
  if (!/^[\w-]+$/.test(id)) invalidBackup('Invalid activity ID')
  const start = stringField(row.start_time)
  instant(start)
  row.name = stringField(row.name)
  row.activity_type = stringField(row.activity_type)
  row.timezone = stringField(row.timezone ?? timezone)
  row.local_date ??= toLocalDateString(start, row.timezone)
  if (!validWindowDate(stringField(row.local_date))) invalidBackup('Invalid local date')
  if (row.distance !== undefined && typeof row.distance !== 'number')
    invalidBackup('Invalid distance')
  const sourceId =
    row.strava_activity_id ??
    (isObject(input.import_info) ? input.import_info.strava_activity_id : null)
  if (sourceId != null && /^[1-9]\d*$/.test(String(sourceId)))
    row.strava_activity_id = String(sourceId)
  row.visibility ??= 'private'
  stringField(row.visibility)
  row.privacy_json = JSON.stringify(
    Object.fromEntries(PRIVACY_KEYS.map((key) => [key, Boolean(input[key])])),
  )
  row.raw_file_hash = null
  row.raw_file_ext = null
  row.raw_file_name = null
  row.stream_hash = null
  row.route_preview_json = null
  row.has_gps = 0
  return row
}

function matchingSession(row: SqlRow, payloads: ParsedActivityPayload[]) {
  const start = parseTimestampMs(stringField(row.start_time))
  const matches = payloads.filter(
    (payload) => parseTimestampMs(payload.activity.start_time) === start,
  )
  return matches.length === 1 ? matches[0] : undefined
}

function mergeStream(bundle: ActivityStreamsBundle, input: Input, start: string) {
  const code = String(input.stream_type)
  const key = /^[1-8]$/.test(code)
    ? streamTypes[Number(code) - 1]
    : streamTypes.find((name) => name === (code === 'map' ? 'lat_lon' : code))
  if (!key || !Array.isArray(input.stream_waypoints)) invalidBackup('Invalid activity stream')
  return mergeStreamSamples(bundle, key, input.stream_waypoints, start) ? key : null
}

/** Reads server sections one shard at a time and stages file changes for the SQL batch. */
export async function readServerRecords(
  db: LocalDatabase,
  archive: ZipArchive,
  index: ActivityIndex,
  originalFiles: Map<string, Uint8Array | null>,
) {
  const records: Records = {}
  let incomplete = archive.has('export_warnings.json')
  const entries = new Map<string, ZipEntry[]>()
  const counts = new Map<string, number>()
  for (const entry of archive.entries) {
    const section = serverSection(entry)
    if (!section) continue
    const files = entries.get(section) ?? []
    files.push(entry)
    entries.set(section, files)
  }

  function report(error: unknown) {
    if (!(error instanceof ZipFormatError || error instanceof ActivityParseError)) throw error
    incomplete = true
  }

  async function each(
    section: string,
    accept: (input: Input) => void | Promise<void>,
    options: { singleton?: boolean; afterShard?: () => Promise<void> } = {},
  ) {
    const files = entries.get(section) ?? []
    files.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    for (const file of files) {
      let rows: unknown
      try {
        const bytes = await archive.readEntry(file)
        if (!bytes) invalidBackup('Missing profile section')
        const data = parseJson(new TextDecoder().decode(bytes))
        rows = options.singleton && isObject(data) ? [data] : data
        if (!Array.isArray(rows) || (options.singleton && rows.length > 1))
          invalidBackup('Invalid profile section')
        const stem = file.name.split('/').pop()!.slice(0, -5)
        if (stem !== section) counts.set(stem, rows.length)
        counts.set(section, (counts.get(section) ?? 0) + rows.length)
      } catch (error) {
        report(error)
        continue
      }
      for (const input of rows) {
        try {
          if (!isObject(input)) invalidBackup('Invalid profile row')
          if (
            identitySections.has(section) &&
            (typeof input.id === 'number' ||
              (typeof input.id === 'string' && /^\d+$/.test(input.id)))
          ) {
            throw new OlderProfileArchiveError('Archive uses legacy integer IDs')
          }
          await accept(input)
        } catch (error) {
          report(error)
        }
      }
      await options.afterShard?.()
    }
  }

  async function image(entry: ZipEntry | null | undefined) {
    if (!entry) invalidBackup('Missing profile image')
    const bytes = await archive.readEntry(entry)
    const format = bytes && detectImageFormat(bytes, entry.name)
    if (!bytes || !format) invalidBackup('Corrupt profile image')
    const stored = await db.writeMediaFile(bytes, format.ext)
    if (stored.created) originalFiles.set(stored.path, null)
    return { file_path: stored.path, content_hash: stored.hash, mime_type: format.mimeType }
  }

  const profile = await db.queryOne('SELECT * FROM user_profile WHERE id = ?', [LOCAL_USER_ID])
  if (!profile) throw new Error('Local profile missing')
  let photo: unknown
  for (const section of ['user', 'users', 'user_profile']) {
    await each(
      section,
      (input) => {
        const fields = record('user_profile', input)
        delete fields.id
        delete fields.photo_path
        if (fields.timezone === null) delete fields.timezone
        if ('max_heart_rate' in input) fields.max_hr = sqlValue(input.max_heart_rate)
        for (const field of [
          'name',
          'username',
          'email',
          'gender',
          'units',
          'currency',
          'preferred_language',
          'first_day_of_week',
          'timezone',
        ]) {
          if (field in fields) stringField(fields[field])
        }
        photo = input.photo_path
        if (!Object.keys(fields).some((key) => key !== 'version' && key !== 'updated_at')) {
          if (photo) return // Count an avatar-only profile once its image is readable.
          invalidBackup('Missing profile values')
        }
        Object.assign(profile, fields)
        records.user_profile = [profile]
      },
      { singleton: true },
    )
  }
  for (const [name, field] of [
    ['user_privacy_settings', 'privacy_json'],
    ['user_default_gear', 'default_gear_json'],
  ] as const) {
    await each(
      name,
      (input) => {
        const settings = jsonObject(profile[field])
        let hasValues = false
        for (const key of Object.keys(settings)) {
          if (key === 'id' || key === 'user_id' || !(key in input)) continue
          const value = input[key]
          if (key === 'version' && (!Number.isSafeInteger(value) || Number(value) < 1))
            invalidBackup('Invalid resource version')
          if (key !== 'version') hasValues = true
          settings[key] = typeof value === 'boolean' ? value : sqlValue(value)
        }
        if (!hasValues) invalidBackup('Missing settings values')
        profile[field] = JSON.stringify(settings)
        records.user_profile = [profile]
      },
      { singleton: true },
    )
  }
  await each(
    'health_targets',
    async (input) => {
      if (
        !['sleep_seconds', 'steps', 'weight_kg', 'fasting_seconds', 'water_ml', 'poop_count'].some(
          (key) => key in input,
        )
      )
        invalidBackup('Missing health targets')
      const current = await db.queryOne('SELECT * FROM health_targets WHERE id = ?', [
        LOCAL_HEALTH_TARGETS_ID,
      ])
      if (!current) throw new Error('Local health targets missing')
      records.health_targets = [
        { ...current, ...record('health_targets', input), id: LOCAL_HEALTH_TARGETS_ID },
      ]
    },
    { singleton: true },
  )
  for (const [section, table] of Object.entries(sections)) {
    await each(section, (input) => {
      const row = simpleRecord(db, table, input)
      ;(records[table] ??= []).push(row)
    })
  }

  const tracks = new Map<string, ZipEntry>()
  for (const file of archive.entries) {
    const id = /^activity_files\/([\w-]+)\.(?:fit|gpx|tcx)(?:\.gz)?$/i.exec(
      file.normalizedName,
    )?.[1]
    if (id) tracks.set(id, file)
  }
  const activities = new Map<string, SqlRow>()
  const invalidActivities = new Set<string>()
  const added = new Map<string, SqlRow>()
  const laps = new Map<string, SqlRow[]>()
  const bests = new Map<string, SqlRow[]>()
  const tiles = new Map<string, SqlRow[]>()
  const timezone = stringField(profile.timezone)
  await each('activities', (input) => {
    const inputId = stringField(input.id)
    if (!activities.has(inputId)) invalidActivities.add(inputId)
    const row = activityRow(input, timezone)
    invalidActivities.delete(inputId)
    const id = stringField(row.id)
    if (!tracks.has(id)) {
      if (input.source_file_hash || input.raw_file_hash || input.raw_file_name || input.file_path)
        incomplete = true
      if (
        typeof input.source_file_hash === 'string' &&
        /^[0-9a-f]{64}$/.test(input.source_file_hash)
      )
        row.dedup_key = fileSessionKey('file:' + input.source_file_hash, row.start_time)
    }
    activities.set(id, row)
  })
  // All account and entity IDs must be checked before staging even the avatar.
  const avatar = archive.entries.find((e) =>
    /^user_images\/[^/]+\.[a-z0-9]+$/i.test(e.normalizedName),
  )
  if (photo || avatar) {
    try {
      profile.photo_path = (await image(avatar)).file_path
      records.user_profile = [profile]
    } catch (error) {
      report(error)
    }
  }

  for (const id of activities.keys()) index.reserve(id)
  for (const id of tracks.keys()) index.reserve(id)

  function streamTarget(id: string): SqlRow {
    return added.get(id) ?? index.fileUpdates.get(id) ?? { ...index.byId.get(id) }
  }

  function updateStreamRecords(
    id: string,
    row: SqlRow,
    metrics: ReturnType<typeof deriveStreamMetrics>,
  ) {
    const derived = streamRecords(row, metrics)
    tiles.set(id, derived.tiles)
    bests.set(id, derived.bests)
  }

  async function storeStreams(
    id: string,
    row: SqlRow,
    bundle: ActivityStreamsBundle,
    metrics = deriveStreamMetrics(bundle),
  ) {
    await preserveStreams(db, id, originalFiles)
    row.stream_hash = (await db.writeActivityStreams(id, bundle)).hash
    if (!added.has(id)) index.fileUpdates.set(id, row)
    updateStreamRecords(id, row, metrics)
  }

  for (const [id, entry] of tracks) {
    if (invalidActivities.has(id)) continue
    const row = activities.get(id)
    try {
      const bytes = await archive.readEntry(entry)
      if (!bytes) invalidBackup('Missing activity file')
      const filename = entry.normalizedName.split('/')[1]!
      const parsed = await parseActivityFileInWorker(bytes, filename, {
        transferBytes: true,
        defaultTimezone: stringField(row?.timezone ?? timezone),
      })
      const original = index.byId.get(id)?.raw_file_hash
      if (original && original !== (await sha256Hex(parsed.decompressedBytes))) continue
      // An archived activity can share its attachment with sessions from other dates.
      const sessions = row
        ? [{ activity: row, payload: matchingSession(row, parsed.payloads) }]
        : parsed.payloads.map((payload, i) => ({
            activity: activityRow({ ...payload.activity, id: i === 0 ? id : db.newId() }, timezone),
            payload,
          }))
      for (const { activity, payload } of sessions) {
        const key = stringField(activity.id)
        if (payload) activity.dedup_key ??= payload.dedupKey
        activities.set(key, activity)
        if (index.add(activity)) added.set(key, activity)
        const localId = index.aliases.get(key) ?? key
        const target = streamTarget(localId)
        const existing = index.byId.has(localId)
        if (existing) index.fileUpdates.set(localId, target)
        if (
          !target.raw_file_hash ||
          !target.raw_file_ext ||
          !(await db.driver.existsFile(`raw/${target.raw_file_hash}.${target.raw_file_ext}`))
        ) {
          const raw = await db.writeRawFile(parsed.decompressedBytes, parsed.fileExt)
          if (raw.created) originalFiles.set(raw.path, null)
          target.raw_file_hash = raw.hash
          target.raw_file_ext = parsed.fileExt
        }
        target.raw_file_name ??= filename
        if (
          !target.dedup_key ||
          (payload && target.dedup_key === fileSessionKey(payload.dedupKey, activity.start_time))
        )
          target.dedup_key = activity.dedup_key ?? null
        if (!payload || activity.dedup_key !== payload.dedupKey) continue
        for (const [field, value] of Object.entries(payload.activity)) {
          if (field === 'description' || field === 'workout_feeling' || field === 'workout_rpe')
            continue
          activity[field] ??= sqlValue(value)
        }
        const local = existing ? await db.readActivityStreams(localId) : null
        if (local) {
          const changed = await mergeStreamBundle(db, target, local, payload.streams, originalFiles)
          if (!changed) continue
          index.rebuild(localId, changed)
          updateStreamRecords(localId, target, deriveStreamMetrics(local))
        } else {
          index.rebuild(localId, Object.keys(payload.streams))
          await storeStreams(localId, target, payload.streams, payload)
        }
        laps.set(
          localId,
          payload.laps.map((lap, lap_index) => ({
            ...lap,
            lap_index,
            activity_id: localId,
            id: db.newId(),
            updated_at: new Date().toISOString(),
          })),
        )
      }
    } catch (error) {
      report(error)
    }
  }
  for (const [id, row] of activities) {
    row.distance ??= 0
    if (index.add(row)) added.set(id, row)
  }
  records.activities = [...added.values()]
  const known = (id: string) =>
    !invalidActivities.has(id) && (index.ids.has(id) || index.aliases.has(id))

  // Keep just one shard in memory. Earlier shards and partial imports share the same bundle.
  const bundles = new Map<
    string,
    { row: SqlRow; bundle: ActivityStreamsBundle; changed: boolean }
  >()
  let validStreams = 0
  await each(
    'activity_streams',
    async (input) => {
      const id = stringField(input.activity_id)
      if (!known(id)) invalidBackup('Unknown activity')
      const localId = index.aliases.get(id) ?? id
      let entry = bundles.get(localId)
      if (!entry) {
        const row = streamTarget(localId)
        const bundle =
          index.byId.has(localId) || row.stream_hash ? await db.readActivityStreams(localId) : null
        entry = { row, bundle: bundle ?? {}, changed: false }
        bundles.set(localId, entry)
      }
      const channel = mergeStream(entry.bundle, input, stringField(entry.row.start_time))
      validStreams++
      if (!channel) return
      entry.changed = true
      index.rebuild(localId, [channel])
    },
    {
      afterShard: async () => {
        for (const [id, { row, bundle, changed }] of bundles) {
          if (changed) await storeStreams(id, row, bundle)
        }
        bundles.clear()
      },
    },
  )
  const explicitLaps = new Set<string>()
  const explicitBests = new Set<string>()
  for (const table of ['activity_laps', 'activity_power_bests'] as const) {
    await each(table, (input) => {
      const sourceId = stringField(input.activity_id)
      if (!known(sourceId)) invalidBackup('Unknown activity')
      const id = index.aliases.get(sourceId) ?? sourceId
      const row = record(table, input)
      row.activity_id = id
      if (table === 'activity_laps') {
        const rows = explicitLaps.has(id) ? laps.get(id)! : []
        row.id = stringField(row.id ?? db.newId())
        row.lap_index ??= rows.length
        if (!Number.isInteger(row.lap_index)) invalidBackup('Invalid lap index')
        rows.push(row)
        laps.set(id, rows)
        explicitLaps.add(id)
      } else {
        if (typeof row.duration_seconds !== 'number' || typeof row.watts !== 'number')
          invalidBackup('Invalid power best')
        const rows = explicitBests.has(id) ? bests.get(id)! : []
        rows.push(row)
        bests.set(id, rows)
        explicitBests.add(id)
      }
    })
  }
  records.activity_laps = [...laps.values()].flat()
  records.activity_power_bests = [...bests.values()].flat()
  records.explorer_tiles = [...tiles.values()].flat()

  for (const table of workoutTables) {
    await each(table, (input) => {
      const row = record(table, input)
      if (table === 'activity_exercise_titles') {
        if (
          (row.id != null && !Number.isSafeInteger(row.id)) ||
          !Number.isSafeInteger(row.exercise_category) ||
          !Number.isSafeInteger(row.exercise_name)
        )
          invalidBackup('Invalid exercise title')
        stringField(row.wkt_step_name)
      } else {
        if (!known(stringField(row.activity_id))) invalidBackup('Unknown activity')
        row.id = stringField(row.id ?? db.newId())
        if (table === 'activity_sets') {
          if (row.start_time != null) instant(row.start_time)
          if (typeof row.duration !== 'number') invalidBackup('Invalid set duration')
          stringField(row.set_type)
        } else {
          if (!Number.isSafeInteger(row.message_index)) invalidBackup('Invalid workout step index')
          stringField(row.duration_type)
        }
      }
      ;(records[table] ??= []).push(row)
    })
  }

  const mediaFiles = new Set<ZipEntry>()
  async function media(input: Input) {
    const id = stringField(input.activity_id)
    if (!known(id)) invalidBackup('Unknown activity')
    const key = stringField(input.media_path ?? input.file_path)
      .split('/')
      .pop()!
    const file = archive.getEntry('activity_media/' + key)
    if (file) mediaFiles.add(file)
    const row = record('activity_media', input)
    row.id = stringField(row.id ?? db.newId())
    Object.assign(row, await image(file))
    ;(records.activity_media ??= []).push(row)
  }
  await each('activity_media', media)
  for (const file of archive.entries) {
    const match = /^activity_media\/([^/_]+)_[^/]+$/i.exec(file.normalizedName)
    if (!match || mediaFiles.has(file)) continue
    try {
      await media({ activity_id: match[1], media_path: file.normalizedName })
    } catch (error) {
      report(error)
    }
  }
  const photos = new Map<string, ZipEntry>()
  for (const entry of archive.entries) {
    const stem = /^footprint_photos\/([\w-]+)\.[a-z0-9]+$/i.exec(entry.normalizedName)?.[1]
    if (stem) photos.set(stem, entry)
  }
  let photoIndex: Awaited<ReturnType<typeof indexFootprintPhotos>> | undefined
  let duplicatePhotos = 0
  await each('footprint_photos', async (input) => {
    const row = record('footprint_photos', input)
    const id = stringField(row.id)
    if (
      typeof row.latitude !== 'number' ||
      typeof row.longitude !== 'number' ||
      Math.abs(row.latitude) > 90 ||
      Math.abs(row.longitude) > 180
    )
      invalidBackup('Invalid photo coordinates')
    photoIndex ??= await indexFootprintPhotos(db)
    const existing = photoIndex.find(row)
    if (existing && !(await photoIndex.missing(existing))) {
      duplicatePhotos++
      return
    }
    if (row.activity_id && !known(stringField(row.activity_id))) row.activity_id = null
    Object.assign(row, await image(photos.get(id)))
    if (existing || photoIndex.find(row)) {
      duplicatePhotos++
      if (existing && existing.content_hash !== row.content_hash)
        index.photoUpdates.set(stringField(existing.id), row)
      return
    }
    photoIndex.remember(row)
    ;(records.footprint_photos ??= []).push(row)
    if (input.thumb_path) {
      const thumb = photos.get(id + '_thumb')
      if (!thumb || !detectImageFormat((await archive.readEntry(thumb))!, thumb.name))
        incomplete = true
    }
  })

  try {
    await checkCounts(archive, counts)
  } catch (error) {
    report(error)
  }
  // A valid, already-imported activity is still a readable entity on repeat restores.
  const restoredEntities =
    activities.size +
    validStreams +
    duplicatePhotos +
    Object.entries(records).reduce(
      (count, [table, rows]) => count + (table === 'activities' ? 0 : rows.length),
      0,
    )
  if (restoredEntities === 0)
    throw new BulkImportError(400, 'invalid-input', 'Archive contains no valid profile data')
  return { records, incomplete }
}
