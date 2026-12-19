/**
 * Local SQLite database manager: opens the database, runs schema migrations idempotently,
 * initializes device sync metadata + monotonic HLC + default single-user profile, and exposes
 * typed helpers for tombstones and sandboxed binary files (`raw/`, `streams/`, `media/`).
 */

import { gpsTrack, type GpsTrack } from '../compute/metrics'
import { gzipCompress, gzipDecompress, sha256Hex } from './crypto'
import type { LocalSqlDriver, SqlRow, SqlStatement, SqlValue } from './driver'
import {
  type FieldClocks,
  HlcClock,
  type HlcTimestamp,
  serializeFieldClocks,
  stampFieldClocks,
} from './hlc'
import { INITIAL_MIGRATIONS, LOCAL_MIGRATIONS, LOCAL_SCHEMA_VERSION } from './schema'

export const LOCAL_USER_ID = '00000000-0000-4000-8000-000000000001'
export const LOCAL_HEALTH_TARGETS_ID = '00000000-0000-4000-8000-000000000002'

export interface ActivityStreamsBundle {
  lat_lon?: Array<{ time: string; lat: number; lon: number; segment_start?: boolean }>
  elevation?: Array<{ time: string; ele: number }>
  heart_rate?: Array<{ time: string; hr: number; segment_start?: boolean }>
  cadence?: Array<{ time: string; cad: number }>
  power?: Array<{ time: string; power: number }>
  speed?: Array<{ time: string; vel: number }>
  pace?: Array<{ time: string; pace: number }>
  temperature?: Array<{ time: string; temp: number }>
}

function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function detectInitialTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function detectInitialLanguage(): 'zh-Hans' | 'zh-Hant' | 'en' {
  const navLang = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : 'en'
  if (navLang.startsWith('zh')) {
    if (
      navLang.includes('hant') ||
      navLang.includes('-tw') ||
      navLang.includes('-hk') ||
      navLang.includes('-mo')
    ) {
      return 'zh-Hant'
    }
    return 'zh-Hans'
  }
  return 'en'
}

function createSerialQueue() {
  let tail = Promise.resolve()
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = tail.then(fn)
    // The caller receives the failure, while later operations are still allowed to run.
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
}

export class LocalDatabase {
  private deviceId = ''
  private clock!: HlcClock
  private syncSeq = 0
  private initialized = false
  private initPromise: Promise<void> | null = null
  private readonly runMetaSerialized = createSerialQueue()
  private readonly runWriteSerialized = createSerialQueue()
  private readonly runStreamWrite = createSerialQueue()

  constructor(readonly driver: LocalSqlDriver) {}

  /** Opens SQLite, applies pending migrations, and seeds initial metadata/profile rows. */
  async init(dbName = 'velotrace.db'): Promise<void> {
    if (this.initialized) return
    if (!this.initPromise) {
      this.initPromise = (async () => {
        try {
          await this.driver.open(dbName)
          await this.applyMigrations()
          await this.initSyncMeta()
          await this.ensureDefaultProfileAndTargets()
          this.initialized = true
        } catch (err) {
          this.initPromise = null
          throw err
        }
      })()
    }
    await this.initPromise
  }

  /** Queues a whole read-check-write operation. Nested metadata and file writes have independent queues. */
  withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.runWriteSerialized(fn)
  }

  getDeviceId(): string {
    return this.deviceId
  }

  getClock(): HlcClock {
    return this.clock
  }

  getCurrentSyncSeq(): number {
    return this.syncSeq
  }

  /** Allocates a monotonically increasing local sync sequence number and persists it. */
  async nextSyncSeq(): Promise<number> {
    return this.runMetaSerialized(async () => {
      this.syncSeq += 1
      const allocated = this.syncSeq
      await this.driver.execute('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [
        'next_sync_seq',
        String(allocated),
      ])
      return allocated
    })
  }

  /** Advances the device HLC clock and persists its watermark for crash/restart monotonicity. */
  async tickHlc(nowMs?: number): Promise<HlcTimestamp> {
    return this.runMetaSerialized(async () => {
      const stamp = this.clock.tick(nowMs)
      await this.driver.executeBatch([
        {
          sql: 'INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
          params: ['hlc_pt', String(stamp.pt)],
        },
        {
          sql: 'INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
          params: ['hlc_c', String(stamp.c)],
        },
      ])
      return stamp
    })
  }

  /** Writes a deletion tombstone (`sync_tombstones`) so deletions propagate during LAN sync. */
  async recordTombstone(entityType: string, entityId: string): Promise<number> {
    const seq = await this.nextSyncSeq()
    const nowIso = new Date().toISOString()
    await this.driver.execute(
      `INSERT OR REPLACE INTO sync_tombstones (entity_type, entity_id, deleted_at, sync_seq, origin_device_id)
       VALUES (?, ?, ?, ?, ?)`,
      [entityType, entityId, nowIso, seq, this.deviceId],
    )
    return seq
  }

  /** Creates a UUID v4 string. */
  newId(): string {
    return generateUuid()
  }

  async query<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    return this.driver.query<T>(sql, params)
  }

  async queryOne<T extends SqlRow = SqlRow>(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<T | null> {
    const rows = await this.driver.query<T>(sql, params)
    return rows[0] ?? null
  }

  async execute(
    sql: string,
    params: readonly SqlValue[] = [],
  ): Promise<{ changes: number; lastInsertRowid: number }> {
    return this.driver.execute(sql, params)
  }

  async executeBatch(statements: readonly SqlStatement[]): Promise<{ totalChanges: number }> {
    return this.driver.executeBatch(statements)
  }

  /** Persists an original uploaded activity file at `raw/<sha256>.<ext>`. */
  async writeRawFile(
    bytes: Uint8Array,
    ext: string,
  ): Promise<{ hash: string; path: string; size: number; created: boolean }> {
    const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin'
    const hash = await sha256Hex(bytes)
    const path = `raw/${hash}.${cleanExt}`
    const exists = await this.driver.existsFile(path)
    if (!exists) {
      try {
        await this.driver.writeFile(path, bytes)
      } catch (error) {
        await this.deleteUnreferencedRawFile(hash, path)
        throw error
      }
    }
    return { hash, path, size: bytes.byteLength, created: !exists }
  }

  async readRawFile(hash: string, ext: string): Promise<Uint8Array | null> {
    const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin'
    return this.driver.readFile(`raw/${hash}.${cleanExt}`)
  }

  async deleteRawFile(hash: string, ext: string): Promise<boolean> {
    const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin'
    return this.driver.deleteFile(`raw/${hash}.${cleanExt}`)
  }

  /** Rolls back a newly created raw file unless another activity uses the same content. */
  async deleteUnreferencedRawFile(hash: string, path: string): Promise<void> {
    const owner = await this.queryOne('SELECT id FROM activities WHERE raw_file_hash = ? LIMIT 1', [
      hash,
    ])
    if (!owner) await this.driver.deleteFile(path)
  }

  /** Persists compressed activity streams to `streams/<activityId>.json.gz` and returns SHA-256 hash. */
  async writeActivityStreams(
    activityId: string,
    bundle: ActivityStreamsBundle,
  ): Promise<{ hash: string; path: string }> {
    const encoded = new TextEncoder().encode(JSON.stringify(bundle))
    const hash = await sha256Hex(encoded)
    const compressed = await gzipCompress(encoded)
    const path = await this.runStreamWrite(() => this.storeStreams(activityId, compressed, bundle))
    return { hash, path }
  }

  private async storeStreams(
    activityId: string,
    compressed: Uint8Array,
    bundle: ActivityStreamsBundle,
  ) {
    const path = `streams/${activityId}.json.gz`
    const gpsPath = `streams/${activityId}.gps.json.gz`
    // Native chunked writes may have replaced part of either file before failing.
    const [previous, previousGps] = await Promise.all([
      this.driver.readFile(path),
      this.driver.readFile(gpsPath),
    ])
    try {
      await this.driver.writeFile(path, compressed)
      const track = gpsTrack(bundle.lat_lon ?? [])
      if (track.points.length >= 2) {
        await this.writeGpsCoordinates(activityId, track)
      } else if (previousGps && !(await this.driver.deleteFile(gpsPath))) {
        throw new Error('Could not remove the stale GPS file')
      }
    } catch (error) {
      await Promise.all([
        previous ? this.driver.writeFile(path, previous) : this.driver.deleteFile(path),
        previousGps ? this.driver.writeFile(gpsPath, previousGps) : this.driver.deleteFile(gpsPath),
      ])
      throw error
    }
    return path
  }

  private async writeGpsCoordinates(activityId: string, track: GpsTrack) {
    const data = await gzipCompress(new TextEncoder().encode(JSON.stringify(track)))
    await this.driver.writeFile(`streams/${activityId}.gps.json.gz`, data)
  }

  /** Restores the original bytes and rebuilds the derived GPS file even for older archives. */
  async restoreActivityStreams(
    activityId: string,
    compressed: Uint8Array,
  ): Promise<ActivityStreamsBundle> {
    const bundle = await this.decodeStreams(compressed)
    await this.runStreamWrite(() => this.storeStreams(activityId, compressed, bundle))
    return bundle
  }

  /** Decodes a local or archived stream bundle without modifying the stored files. */
  async decodeStreams(raw: Uint8Array): Promise<ActivityStreamsBundle> {
    return JSON.parse(new TextDecoder().decode(await gzipDecompress(raw))) as ActivityStreamsBundle
  }

  /** Loads and decompresses `streams/<activityId>.json.gz` on demand. */
  async readActivityStreams(activityId: string): Promise<ActivityStreamsBundle | null> {
    const raw = await this.driver.readFile(`streams/${activityId}.json.gz`)
    return raw ? this.decodeStreams(raw) : null
  }

  /** Check the compact track without triggering a write outside the restore's rollback log. */
  async hasMatchingGpsFile(activityId: string, bundle: ActivityStreamsBundle): Promise<boolean> {
    const path = `streams/${activityId}.gps.json.gz`
    const track = gpsTrack(bundle.lat_lon ?? [])
    if (track.points.length < 2) return !(await this.driver.existsFile(path))
    const raw = await this.driver.readFile(path)
    if (!raw) return false
    let bytes: Uint8Array
    try {
      bytes = await gzipDecompress(raw)
    } catch (error) {
      // A truncated gzip cache can be rebuilt from the decoded primary stream.
      if (error instanceof TypeError) return false
      throw error
    }
    return new TextDecoder().decode(bytes) === JSON.stringify(track)
  }

  private async readGpsFile(activityId: string): Promise<GpsTrack | null> {
    const raw = await this.driver.readFile(`streams/${activityId}.gps.json.gz`)
    if (!raw) return null
    const bytes = await gzipDecompress(raw)
    const stored = JSON.parse(new TextDecoder().decode(bytes)) as GpsTrack | [number, number][]
    // Old caches contain only coordinates. Recover their breaks from the original streams once.
    return Array.isArray(stored) ? null : stored
  }

  /** Reads compact tracks concurrently. Only legacy backfills queue with stream writes and deletes. */
  async readActivityGpsCoordinates(activityId: string): Promise<Array<[number, number]> | null> {
    return (await this.readActivityGpsTrack(activityId))?.points ?? null
  }

  async readActivityGpsTrack(activityId: string): Promise<GpsTrack | null> {
    const cached = await this.readGpsFile(activityId)
    if (cached) return cached
    return this.runStreamWrite(async () => {
      // A preceding restore or a second heatmap request may already have filled the cache.
      const restored = await this.readGpsFile(activityId)
      if (restored) return restored
      const bundle = await this.readActivityStreams(activityId)
      const track = gpsTrack(bundle?.lat_lon ?? [])
      if (track.points.length >= 2) {
        try {
          await this.writeGpsCoordinates(activityId, track)
        } catch {
          // The decoded stream is still usable if the derived cache cannot be saved.
          await this.driver.deleteFile(`streams/${activityId}.gps.json.gz`).catch(() => false)
        }
      }
      return track
    })
  }

  async deleteActivityStreams(activityId: string): Promise<boolean> {
    return this.runStreamWrite(async () => {
      await this.driver.deleteFile(`streams/${activityId}.gps.json.gz`).catch(() => false)
      return this.driver.deleteFile(`streams/${activityId}.json.gz`)
    })
  }

  /** Saves a content-addressed media blob at `media/<sha256>.<ext>`. */
  async writeMediaFile(
    bytes: Uint8Array,
    ext: string,
  ): Promise<{ hash: string; path: string; size: number; created: boolean }> {
    const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
    const hash = await sha256Hex(bytes)
    const path = `media/${hash}.${cleanExt}`
    const exists = await this.driver.existsFile(path)
    if (!exists) {
      await this.driver.writeFile(path, bytes)
    }
    return { hash, path, size: bytes.byteLength, created: !exists }
  }

  async readMediaFile(relPath: string): Promise<Uint8Array | null> {
    return this.driver.readFile(relPath)
  }

  async deleteMediaFile(relPath: string): Promise<boolean> {
    return this.driver.deleteFile(relPath)
  }

  private async applyMigrations(): Promise<void> {
    await this.driver.execute(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      )`,
    )
    const appliedRows = await this.driver.query<{ version: number }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC',
    )
    const applied = new Set(appliedRows.map((r) => Number(r.version)))
    const nowIso = new Date().toISOString()

    // Commit fresh DDL and all its version markers together so a restart cannot add columns twice.
    const batch: SqlStatement[] = []
    for (const migration of applied.size ? LOCAL_MIGRATIONS : INITIAL_MIGRATIONS) {
      if (applied.has(migration.version)) continue
      batch.push(...migration.statements.map((sql) => ({ sql })), {
        sql: 'INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)',
        params: [migration.version, nowIso],
      })
    }
    if (batch.length) await this.driver.executeBatch(batch)
  }

  private async initSyncMeta(): Promise<void> {
    const rows = await this.driver.query<{ key: string; value: string }>(
      'SELECT key, value FROM sync_meta',
    )
    const meta = new Map(rows.map((r) => [r.key, r.value]))
    const deviceId = meta.get('device_id') || generateUuid()
    const syncSeq = Number(meta.get('next_sync_seq') ?? '0') || 0
    const pt = Number(meta.get('hlc_pt') ?? '0') || 0
    const c = Number(meta.get('hlc_c') ?? '0') || 0

    this.deviceId = deviceId
    this.syncSeq = syncSeq
    this.clock = new HlcClock(deviceId, { pt, c })

    const updates: SqlStatement[] = []
    if (!meta.has('device_id')) {
      updates.push({
        sql: 'INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
        params: ['device_id', deviceId],
      })
    }
    if (!meta.has('next_sync_seq')) {
      updates.push({
        sql: 'INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
        params: ['next_sync_seq', String(syncSeq)],
      })
    }
    updates.push({
      sql: 'INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)',
      params: ['schema_version', String(LOCAL_SCHEMA_VERSION)],
    })
    if (updates.length > 0) {
      await this.driver.executeBatch(updates)
    }
  }

  private async ensureDefaultProfileAndTargets(): Promise<void> {
    const existingProfile = await this.queryOne<{ id: string }>(
      'SELECT id FROM user_profile WHERE id = ?',
      [LOCAL_USER_ID],
    )
    const nowIso = new Date().toISOString()

    if (!existingProfile) {
      const stamp = await this.tickHlc()
      const clocks: FieldClocks = stampFieldClocks(
        {},
        [
          'name',
          'units',
          'currency',
          'preferred_language',
          'first_day_of_week',
          'timezone',
          'gender',
        ],
        stamp,
      )
      const defaultPrivacy = {
        version: 1,
        default_activity_visibility: 'private',
        hide_activity_start_time: false,
        hide_activity_location: false,
        hide_activity_map: false,
        hide_activity_hr: false,
        hide_activity_power: false,
        hide_activity_cadence: false,
        hide_activity_elevation: false,
        hide_activity_speed: false,
        hide_activity_pace: false,
        hide_activity_laps: false,
        hide_activity_workout_sets_steps: false,
        hide_activity_gear: false,
        discoverable: false,
      }
      const defaultGear = {
        id: LOCAL_USER_ID,
        user_id: LOCAL_USER_ID,
        version: 1,
        run_gear_id: null,
        trail_run_gear_id: null,
        virtual_run_gear_id: null,
        walk_gear_id: null,
        hike_gear_id: null,
        ride_gear_id: null,
        mtb_ride_gear_id: null,
        gravel_ride_gear_id: null,
        virtual_ride_gear_id: null,
        ows_gear_id: null,
        tennis_gear_id: null,
        alpine_ski_gear_id: null,
        nordic_ski_gear_id: null,
        snowboard_gear_id: null,
        windsurf_gear_id: null,
      }
      await this.driver.execute(
        `INSERT INTO user_profile (
          id, version, name, username, email, city, birthdate, gender, units, weight_units,
          currency, height, weight_kg, max_hr, ftp, preferred_language, first_day_of_week,
          timezone, photo_path, preferences_json, privacy_json, default_gear_json,
          sync_seq, updated_at, field_clocks_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          LOCAL_USER_ID,
          1,
          'Rider',
          'local',
          'local@velotrace.app',
          null,
          null,
          'unspecified',
          'metric',
          null,
          'euro',
          null,
          null,
          null,
          null,
          detectInitialLanguage(),
          'monday',
          detectInitialTimezone(),
          null,
          JSON.stringify({}),
          JSON.stringify(defaultPrivacy),
          JSON.stringify(defaultGear),
          0,
          nowIso,
          serializeFieldClocks(clocks),
        ],
      )
    }

    const existingTargets = await this.queryOne<{ id: string }>(
      'SELECT id FROM health_targets WHERE id = ?',
      [LOCAL_HEALTH_TARGETS_ID],
    )
    if (!existingTargets) {
      await this.driver.execute(
        `INSERT INTO health_targets (
          id, user_id, version, sleep_seconds, steps, weight_kg, fasting_seconds,
          water_ml, poop_count, updated_at, sync_seq, field_clocks_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          LOCAL_HEALTH_TARGETS_ID,
          LOCAL_USER_ID,
          1,
          null,
          null,
          null,
          null,
          null,
          null,
          nowIso,
          0,
          '{}',
        ],
      )
    }
  }
}
