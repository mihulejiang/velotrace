/**
 * Local API handlers for on-device bulk ZIP import (`POST /activities/bulk-import?source=strava|generic`)
 * and Strava gear CSV import (`POST /strava/import/gear`, `/strava/import/bikes`, `/strava/import/shoes`).
 *
 * Supports English, Simplified Chinese, and Traditional Chinese Strava exports end-to-end:
 * auto-imports bundled `bikes.csv`/`shoes.csv` idempotently, maps localized headers/dates/sport
 * types from `activities.csv`, ingests `activities/*.fit|gpx|tcx|gz` with SHA-256 deduplication,
 * attaches validated `media/*` photos, and skips `routes/*.gpx` and video files safely.
 */

import type { ActivityType } from '@/features/activities/types'
import type { IngestionJobErrorCode } from '@/features/upload/types'

import { parseTimestampMs } from '../compute/metrics'
import { LOCAL_USER_ID } from '../db/database'
import type { SqlRow } from '../db/driver'
import { serializeFieldClocks, stampFieldClocks } from '../db/hlc'
import { ActivityParseError, type ParsedActivityPayload } from '../parsers/activityParsers'
import {
  openZipArchive,
  openZipBlob,
  type ZipArchive,
  type ZipEntry,
  ZipFormatError,
} from '../parsers/zipReader'
import {
  attachLocalActivityMediaBytes,
  ingestActivityFileBytes,
  type IngestActivityOptions,
} from './activities'
import {
  asUploadedFile,
  jsonResponse,
  type LocalEngineContext,
  type LocalJobRecord,
  problemResponse,
  readFormData,
  withLocalWrite,
} from './httpHelpers'

const SUPPORTED_ACTIVITY_EXTS = new Set(['.fit', '.gpx', '.tcx', '.gz'])
const MAX_GEAR_CSV_BYTES = 2 * 1024 * 1024
const MAX_MANIFEST_BYTES = 20 * 1024 * 1024
const MAX_MEDIA_BYTES = 50 * 1024 * 1024
const UNNAMED_SHOE_PREFIX = 'Unnamed Shoe '

export class BulkImportError extends Error {
  constructor(
    readonly status: number,
    readonly problemSlug: string,
    message: string,
  ) {
    super(message)
    this.name = 'BulkImportError'
  }
}

export interface StravaManifestRow {
  activityId: string
  activityDate: string
  activityName: string
  activityType: string
  activityDescription: string
  activityGear: string
  filename: string
  media: string
}

export interface BulkImportArchiveResult {
  job: LocalJobRecord
  source: 'strava' | 'generic'
  gearsCreated: number
  mediaAttached: number
  createdCount: number
  duplicateCount: number
  failedCount: number
}

interface GearRow extends SqlRow {
  id: string
  gear_type: string
  nickname: string
  brand: string | null
  model: string | null
}

const STRAVA_HEADER_ALIASES: Record<keyof StravaManifestRow, readonly string[]> = {
  filename: ['Filename', '文件名', '檔案名稱'],
  activityId: ['Activity ID', '活动 ID', '活動 ID'],
  activityDate: ['Activity Date', '活动日期', '活動日期'],
  activityName: ['Activity Name', '活动名称', '活動名稱'],
  activityType: ['Activity Type', '活动类型', '活動類型'],
  activityDescription: ['Activity Description', '活动描述', '活動描述'],
  activityGear: ['Activity Gear', '活动装备', '活動裝備'],
  media: ['Media', '媒体', '媒體'],
}

const REQUIRED_STRAVA_FIELDS: readonly (keyof StravaManifestRow)[] = [
  'filename',
  'activityId',
  'activityDate',
  'activityName',
  'activityType',
  'activityDescription',
  'activityGear',
]

const HEADER_ALIAS_TO_FIELD = new Map<string, keyof StravaManifestRow>()
for (const [field, aliases] of Object.entries(STRAVA_HEADER_ALIASES) as Array<
  [keyof StravaManifestRow, readonly string[]]
>) {
  for (const alias of aliases) {
    HEADER_ALIAS_TO_FIELD.set(alias, field)
  }
}

const GEAR_CSV_ALIASES: Record<
  'bike' | 'shoes',
  ReadonlyArray<readonly [string, string, string]>
> = {
  bike: [
    ['Bike Name', 'Bike Brand', 'Bike Model'],
    ['自行车名', '自行车品牌', '自行车型号'],
    ['自行車名', '自行車品牌', '自行車型號'],
  ],
  shoes: [
    ['Shoe Name', 'Shoe Brand', 'Shoe Model'],
    ['鞋名', '鞋品牌', '鞋型号'],
    ['鞋名', '鞋品牌', '鞋型號'],
  ],
}

export const STRAVA_ZH_SPORT_TO_EN: Record<string, string> = {
  骑行: 'Ride',
  騎行: 'Ride',
  虚拟骑行: 'VirtualRide',
  虛擬騎行: 'VirtualRide',
  砾石骑行: 'GravelRide',
  礫石騎行: 'GravelRide',
  山地骑行: 'MountainBikeRide',
  山地騎行: 'MountainBikeRide',
  电动自行车骑行: 'EBikeRide',
  電動自行車騎行: 'EBikeRide',
  电动山地自行车骑行: 'EMountainBikeRide',
  電動山地自行車騎行: 'EMountainBikeRide',
  室内骑行: 'IndoorRide',
  室內騎行: 'IndoorRide',
  通勤骑行: 'CommutingRide',
  通勤騎行: 'CommutingRide',
  跑步: 'Run',
  越野跑: 'TrailRun',
  越野跑步: 'TrailRun',
  虚拟跑步: 'VirtualRun',
  虛擬跑步: 'VirtualRun',
  健走: 'Walk',
  步行: 'Walk',
  远足: 'Hike',
  遠足: 'Hike',
  徒步: 'Hike',
  健行: 'Hike',
  游泳: 'Swim',
  划船: 'Rowing',
  划船机: 'Rowing',
  划船機: 'Rowing',
  椭圆机: 'Elliptical',
  橢圓機: 'Elliptical',
  跳台阶: 'StairStepper',
  跳台階: 'StairStepper',
  登阶机: 'StairStepper',
  登階機: 'StairStepper',
  举重训练: 'WeightTraining',
  舉重訓練: 'WeightTraining',
  力量训练: 'WeightTraining',
  力量訓練: 'WeightTraining',
  瑜伽: 'Yoga',
  体能训练: 'Workout',
  體能訓練: 'Workout',
  锻炼: 'Workout',
  鍛煉: 'Workout',
  高山滑雪: 'AlpineSki',
  滑雪: 'AlpineSki',
  越野滑雪: 'NordicSki',
  单板滑雪: 'Snowboard',
  單板滑雪: 'Snowboard',
  网球: 'Tennis',
  網球: 'Tennis',
  乒乓球: 'TableTennis',
  羽毛球: 'Badminton',
  足球: 'Soccer',
  滑冰: 'IceSkate',
  轮滑: 'InlineSkate',
  直排輪: 'InlineSkate',
  高强度间歇训练: 'HighIntensityIntervalTraining',
  高強度間歇訓練: 'HighIntensityIntervalTraining',
  跳绳: 'JumpRope',
  跳繩: 'JumpRope',
  风帆冲浪: 'Windsurf',
  風帆衝浪: 'Windsurf',
  冲浪: 'Surfing',
  衝浪: 'Surfing',
  立桨冲浪: 'StandUpPaddling',
  立槳衝浪: 'StandUpPaddling',
  皮划艇: 'Kayaking',
  獨木舟: 'Kayaking',
  帆船: 'Sailing',
  雪鞋健行: 'Snowshoe',
}

const STRAVA_EN_TO_VELOTRACE_TYPE: Record<string, ActivityType> = {
  ride: 'ride',
  virtualride: 'virtual_ride',
  virtual_ride: 'virtual_ride',
  gravelride: 'gravel_ride',
  gravel_ride: 'gravel_ride',
  mountainbikeride: 'mtb_ride',
  mtb_ride: 'mtb_ride',
  ebikeride: 'ebike_ride',
  ebike_ride: 'ebike_ride',
  emountainbikeride: 'ebike_mountain_ride',
  ebike_mountain_ride: 'ebike_mountain_ride',
  indoorride: 'indoor_ride',
  indoor_ride: 'indoor_ride',
  commutingride: 'commuting_ride',
  commuting_ride: 'commuting_ride',
  run: 'run',
  trailrun: 'trail_run',
  trail_run: 'trail_run',
  virtualrun: 'virtual_run',
  virtual_run: 'virtual_run',
  walk: 'walk',
  hike: 'hike',
  swim: 'lap_swimming',
  rowing: 'rowing',
  elliptical: 'cardio_training',
  stairstepper: 'cardio_training',
  weighttraining: 'strength_training',
  strength_training: 'strength_training',
  yoga: 'yoga',
  workout: 'workout',
  alpineski: 'alpine_ski',
  alpine_ski: 'alpine_ski',
  nordicski: 'nordic_ski',
  nordic_ski: 'nordic_ski',
  snowboard: 'snowboard',
  tennis: 'tennis',
  tabletennis: 'table_tennis',
  badminton: 'badminton',
  soccer: 'soccer',
  iceskate: 'ice_skate',
  inlineskate: 'inline_skating',
  inline_skating: 'inline_skating',
  highintensityintervaltraining: 'hiit',
  hiit: 'hiit',
  jumprope: 'jump_rope',
  jump_rope: 'jump_rope',
  windsurf: 'windsurf',
  surfing: 'surf',
  surf: 'surf',
  standuppaddling: 'stand_up_paddling',
  stand_up_paddling: 'stand_up_paddling',
  kayaking: 'kayaking',
  sailing: 'sailing',
  snowshoe: 'snow_shoeing',
  snow_shoeing: 'snow_shoeing',
}

const ENGLISH_MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
}

const EN_DATE_RE =
  /^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4}),\s*(\d{1,2}):(\d{2}):(\d{2})(?:\s*(AM|PM))?$/i
const ZH_DATE_RE =
  /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*[,，])?\s*(?:(上午|下午)\s*)?(\d{1,2}):(\d{2}):(\d{2})$/

/** RFC 4180 CSV parser supporting UTF-8 BOM, quoted commas, doubled quotes, and multiline cells. */
export function parseCsvTable(text: string): string[][] {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0

  while (i < clean.length) {
    const ch = clean[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true
      i += 1
      continue
    }
    if (ch === ',') {
      row.push(field)
      field = ''
      i += 1
      continue
    }
    if (ch === '\r' || ch === '\n') {
      row.push(field)
      field = ''
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row)
      }
      row = []
      if (ch === '\r' && clean[i + 1] === '\n') {
        i += 2
      } else {
        i += 1
      }
      continue
    }
    field += ch
    i += 1
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row)
    }
  }
  return rows
}

/** Normalizes a localized Strava sport name (Chinese or English) to its canonical English Strava name. */
export function normalizeStravaSportName(raw: string | null | undefined): string {
  const cleaned = (raw ?? '').trim()
  if (!cleaned) return ''
  return STRAVA_ZH_SPORT_TO_EN[cleaned] ?? cleaned
}

function normalizeActivityTypeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
}

/** Maps a localized Strava sport name to a VeloTrace `ActivityType`, or `null` when unrecognized. */
export function resolveStravaActivityType(raw: string | null | undefined): ActivityType | null {
  const en = normalizeStravaSportName(raw)
  if (!en) return null
  return STRAVA_EN_TO_VELOTRACE_TYPE[normalizeActivityTypeKey(en)] ?? null
}

/** Parses English, Chinese (24h & 上午/下午 12h), or ISO-8601 Strava `activities.csv` timestamps to UTC ms. */
export function parseStravaCsvDateMs(raw: string | null | undefined): number | null {
  const cleaned = (raw ?? '').trim()
  if (!cleaned) return null

  const enMatch = EN_DATE_RE.exec(cleaned)
  if (enMatch) {
    const month = ENGLISH_MONTHS[enMatch[1]!.toLowerCase()]
    if (month === undefined) return null
    const day = Number.parseInt(enMatch[2]!, 10)
    const year = Number.parseInt(enMatch[3]!, 10)
    let hour = Number.parseInt(enMatch[4]!, 10)
    const minute = Number.parseInt(enMatch[5]!, 10)
    const second = Number.parseInt(enMatch[6]!, 10)
    const meridiem = enMatch[7]?.toUpperCase()
    if (meridiem === 'AM') {
      if (hour === 12) hour = 0
    } else if (meridiem === 'PM' && hour >= 1 && hour <= 11) {
      hour += 12
    }
    return Date.UTC(year, month, day, hour, minute, second)
  }

  const zhMatch = ZH_DATE_RE.exec(cleaned)
  if (zhMatch) {
    const year = Number.parseInt(zhMatch[1]!, 10)
    const month = Number.parseInt(zhMatch[2]!, 10) - 1
    const day = Number.parseInt(zhMatch[3]!, 10)
    const meridiem = zhMatch[4]
    let hour = Number.parseInt(zhMatch[5]!, 10)
    const minute = Number.parseInt(zhMatch[6]!, 10)
    const second = Number.parseInt(zhMatch[7]!, 10)
    if (meridiem === '上午') {
      if (hour === 12) hour = 0
    } else if (meridiem === '下午' && hour >= 1 && hour <= 11) {
      hour += 12
    }
    return Date.UTC(year, month, day, hour, minute, second)
  }

  // ISO-8601 fallback
  if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}/.test(cleaned)) {
    return parseTimestampMs(cleaned.replace(' ', 'T'))
  }
  return null
}

function fileBasename(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim()
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function fileExtensionLower(filename: string): string {
  const base = fileBasename(filename)
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot).toLowerCase() : ''
}

function decodeCsvBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: false }).decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

/**
 * Parses an English, Simplified Chinese, or Traditional Chinese Strava `activities.csv` into
 * a map keyed by activity base filename (e.g. `12345.fit.gz`).
 */
export function parseStravaActivitiesCsv(bytes: Uint8Array): Map<string, StravaManifestRow> | null {
  const table = parseCsvTable(decodeCsvBytes(bytes))
  if (table.length === 0) return null

  const headers = table[0]!.map((h) => h.trim())
  const colIndex = new Map<keyof StravaManifestRow, number>()
  for (let i = 0; i < headers.length; i += 1) {
    const field = HEADER_ALIAS_TO_FIELD.get(headers[i]!)
    if (field && !colIndex.has(field)) {
      colIndex.set(field, i)
    }
  }

  for (const required of REQUIRED_STRAVA_FIELDS) {
    if (!colIndex.has(required)) {
      return null
    }
  }

  const manifest = new Map<string, StravaManifestRow>()
  const fnIdx = colIndex.get('filename')!
  const idIdx = colIndex.get('activityId')!
  const dateIdx = colIndex.get('activityDate')!
  const nameIdx = colIndex.get('activityName')!
  const typeIdx = colIndex.get('activityType')!
  const descIdx = colIndex.get('activityDescription')!
  const gearIdx = colIndex.get('activityGear')!
  const mediaIdx = colIndex.get('media')

  for (let r = 1; r < table.length; r += 1) {
    const cells = table[r]!
    if (fnIdx >= cells.length) {
      continue
    }
    const rawFilename = (cells[fnIdx] ?? '').trim()
    const baseName = fileBasename(rawFilename)
    if (!baseName) continue

    manifest.set(baseName, {
      filename: rawFilename,
      activityId: (cells[idIdx] ?? '').trim(),
      activityDate: (cells[dateIdx] ?? '').trim(),
      activityName: (cells[nameIdx] ?? '').trim(),
      activityType: normalizeStravaSportName(cells[typeIdx] ?? ''),
      activityDescription: (cells[descIdx] ?? '').trim(),
      activityGear: (cells[gearIdx] ?? '').trim(),
      media: mediaIdx !== undefined ? (cells[mediaIdx] ?? '').trim() : '',
    })
  }

  return manifest
}

/**
 * Idempotently imports bikes or shoes from English or Chinese Strava gear CSV bytes.
 * Skips entries whose `(gear_type, nickname.trim())` already exists in local SQLite.
 */
export async function importStravaGearCsvBytes(
  ctx: LocalEngineContext,
  gearType: 'bike' | 'shoes',
  bytes: Uint8Array,
): Promise<{ created: number; skipped: number }> {
  if (bytes.byteLength > MAX_GEAR_CSV_BYTES) {
    throw new BulkImportError(413, 'payload-too-large', 'Gear CSV exceeds maximum allowed size')
  }
  if (bytes.byteLength === 0) {
    return { created: 0, skipped: 0 }
  }

  const table = parseCsvTable(decodeCsvBytes(bytes))
  if (table.length <= 1) {
    return { created: 0, skipped: 0 }
  }

  return withLocalWrite(ctx, (locked) => importStravaGearTable(locked, gearType, table))
}

async function importStravaGearTable(
  ctx: LocalEngineContext,
  gearType: 'bike' | 'shoes',
  table: string[][],
): Promise<{ created: number; skipped: number }> {
  const headers = table[0]!.map((h) => h.trim())
  const headerIndex = new Map<string, number>()
  headers.forEach((h, idx) => {
    if (!headerIndex.has(h)) headerIndex.set(h, idx)
  })

  const matched = GEAR_CSV_ALIASES[gearType].find((cols) => cols.every((c) => headerIndex.has(c)))
  if (!matched) {
    throw new BulkImportError(
      400,
      'invalid-input',
      `Invalid Strava ${gearType} CSV: required headers not found`,
    )
  }

  const nameIdx = headerIndex.get(matched[0])!
  const brandIdx = headerIndex.get(matched[1])!
  const modelIdx = headerIndex.get(matched[2])!

  const existingRows = await ctx.db.query<GearRow>(
    'SELECT id, gear_type, nickname, brand, model FROM gears',
  )
  const existingKeys = new Set(
    existingRows.map((row) => `${row.gear_type}::${row.nickname.trim()}`),
  )
  const existingUnnamedShoeSpecs = new Map<string, number>()
  for (const row of existingRows) {
    if (row.gear_type === 'shoes' && row.nickname.trim().startsWith(UNNAMED_SHOE_PREFIX)) {
      const brand = row.brand?.trim() || ''
      const model = row.model?.trim() || ''
      if (brand || model) {
        const specKey = `${brand}\u0000${model}`
        existingUnnamedShoeSpecs.set(specKey, (existingUnnamedShoeSpecs.get(specKey) ?? 0) + 1)
      }
    }
  }

  const candidates: Array<{
    nickname: string
    brand: string | null
    model: string | null
    wasUnnamed: boolean
  }> = []
  if (gearType === 'bike') {
    const byName = new Map<
      string,
      { nickname: string; brand: string | null; model: string | null; wasUnnamed: boolean }
    >()
    for (let r = 1; r < table.length; r += 1) {
      const cells = table[r]!
      const name = (cells[nameIdx] ?? '').trim()
      if (!name) continue
      const brand = (cells[brandIdx] ?? '').trim() || null
      const model = (cells[modelIdx] ?? '').trim() || null
      byName.set(name, { nickname: name, brand, model, wasUnnamed: false })
    }
    candidates.push(...byName.values())
  } else {
    // Assign deterministic CSV-local names (`Unnamed Shoe 1..k`), avoiding only named shoes
    // in the same CSV so repeated/multi-batch imports match existing rows instead of renumbering.
    const csvNamed = new Set<string>()
    for (let r = 1; r < table.length; r += 1) {
      const rawName = table[r]![nameIdx] ?? ''
      if (rawName.replace(/\+/g, ' ').trim()) {
        csvNamed.add(rawName.trim())
      }
    }
    let nextNum = 1
    for (let r = 1; r < table.length; r += 1) {
      const cells = table[r]!
      const rawName = cells[nameIdx] ?? ''
      const cleaned = rawName.replace(/\+/g, ' ').trim() ? rawName.trim() : ''
      const wasUnnamed = !cleaned
      let name = cleaned
      if (wasUnnamed) {
        while (csvNamed.has(`${UNNAMED_SHOE_PREFIX}${nextNum}`)) {
          nextNum += 1
        }
        name = `${UNNAMED_SHOE_PREFIX}${nextNum}`
        nextNum += 1
      }
      const brand = (cells[brandIdx] ?? '').trim() || null
      const model = (cells[modelIdx] ?? '').trim() || null
      candidates.push({ nickname: name, brand, model, wasUnnamed })
    }
  }

  let created = 0
  let skipped = 0
  for (const item of candidates) {
    const key = `${gearType}::${item.nickname.trim()}`
    const specKey =
      item.wasUnnamed && (item.brand || item.model)
        ? `${item.brand ?? ''}\u0000${item.model ?? ''}`
        : null
    if (existingKeys.has(key)) {
      if (specKey) {
        const count = existingUnnamedShoeSpecs.get(specKey) ?? 0
        if (count > 0) existingUnnamedShoeSpecs.set(specKey, count - 1)
      }
      skipped += 1
      continue
    }
    if (specKey) {
      const count = existingUnnamedShoeSpecs.get(specKey) ?? 0
      if (count > 0) {
        existingUnnamedShoeSpecs.set(specKey, count - 1)
        skipped += 1
        continue
      }
    }
    existingKeys.add(key)

    const id = ctx.db.newId()
    const seq = await ctx.db.nextSyncSeq()
    const stamp = await ctx.db.tickHlc()
    const nowIso = new Date().toISOString()
    const clocks = stampFieldClocks(
      {},
      ['gear_type', 'nickname', 'brand', 'model', 'active'],
      stamp,
    )
    await ctx.db.execute(
      `INSERT INTO gears (
        id, user_id, version, gear_type, nickname, brand, model, active,
        acquired_on, initial_distance, purchase_value, strava_gear_id,
        garminconnect_gear_id, created_at, updated_at, sync_seq, field_clocks_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        LOCAL_USER_ID,
        1,
        gearType,
        item.nickname,
        item.brand,
        item.model,
        1,
        null,
        null,
        null,
        null,
        null,
        nowIso,
        nowIso,
        seq,
        serializeFieldClocks(clocks),
      ],
    )
    created += 1
  }

  return { created, skipped }
}

async function buildLocalGearLookup(ctx: LocalEngineContext): Promise<Map<string, string>> {
  const rows = await ctx.db.query<GearRow>(
    'SELECT id, gear_type, nickname, brand, model FROM gears',
  )
  const map = new Map<string, string>()
  for (const row of rows) {
    map.set(row.nickname, row.id)
    const trimmed = row.nickname.trim()
    if (trimmed && !map.has(trimmed)) {
      map.set(trimmed, row.id)
    }
    const smoosh = [row.brand?.trim(), row.model?.trim(), trimmed].filter(Boolean).join(' ')
    if (smoosh && !map.has(smoosh)) {
      map.set(smoosh, row.id)
    }
  }
  return map
}

function isStravaActivityEntry(entry: ZipEntry): boolean {
  const norm = entry.normalizedName
  if (norm.startsWith('__MACOSX/')) return false
  const parts = norm.split('/')
  if (parts.length !== 2 || parts[0] !== 'activities') return false
  const base = parts[1]!
  if (!base || base.startsWith('.')) return false
  return SUPPORTED_ACTIVITY_EXTS.has(fileExtensionLower(base))
}

function isGenericActivityEntry(entry: ZipEntry): boolean {
  const norm = entry.normalizedName
  if (norm.startsWith('__MACOSX/')) return false
  const parts = norm.split('/')
  if (parts.some((p) => !p || p.startsWith('.'))) return false
  const base = parts[parts.length - 1]!
  return SUPPORTED_ACTIVITY_EXTS.has(fileExtensionLower(base))
}

function parseMediaFilenames(mediaField: string): string[] {
  if (!mediaField.trim()) return []
  const out: string[] = []
  for (const raw of mediaField.split('|')) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const base = fileBasename(trimmed)
    if (base) out.push(base)
  }
  return out
}

function doesParsedActivityMatchStravaDate(
  payload: ParsedActivityPayload,
  csvDateRaw: string,
): boolean {
  const csvMs = parseStravaCsvDateMs(csvDateRaw)
  if (csvMs === null) {
    // Unreadable date falls back to importing instead of dropping data (matches backend).
    return true
  }
  const actMs = parseTimestampMs(payload.activity.start_time)
  if (actMs === null) return false
  return Math.floor(actMs / 1000) === Math.floor(csvMs / 1000)
}

/** Detects whether a ZIP archive is a Strava bulk export (`activities.csv` present). */
export function isStravaExportArchive(archive: ZipArchive): boolean {
  return archive.has('activities.csv')
}

interface PreparedBulkImport {
  archive: ZipArchive
  resolvedSource: 'strava' | 'generic'
  manifest: Map<string, StravaManifestRow> | null
  gearsCreated: number
  gearLookup: Map<string, string>
  activityEntries: ZipEntry[]
  job: LocalJobRecord
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

async function prepareBulkImportArchive(
  ctx: LocalEngineContext,
  zipSource: Uint8Array | Blob,
  filename: string,
  source: 'strava' | 'generic' | 'auto',
): Promise<PreparedBulkImport> {
  let archive: ZipArchive
  try {
    // A native fetch response can supply a Blob from a different JavaScript realm.
    archive = ArrayBuffer.isView(zipSource)
      ? openZipArchive(zipSource)
      : await openZipBlob(zipSource)
  } catch (err) {
    if (err instanceof ZipFormatError) {
      const status = err.code === 'too_large' ? 413 : 400
      const slug = err.code === 'too_large' ? 'payload-too-large' : 'invalid-input'
      throw new BulkImportError(status, slug, err.message)
    }
    throw err
  }

  const resolvedSource: 'strava' | 'generic' =
    source === 'auto' ? (isStravaExportArchive(archive) ? 'strava' : 'generic') : source

  let manifest: Map<string, StravaManifestRow> | null = null
  if (resolvedSource === 'strava') {
    const manifestBytes = await archive.readEntry('activities.csv', MAX_MANIFEST_BYTES)
    if (!manifestBytes) {
      throw new BulkImportError(400, 'invalid-input', 'The export has no activities.csv')
    }
    manifest = parseStravaActivitiesCsv(manifestBytes)
    if (!manifest) {
      throw new BulkImportError(
        400,
        'invalid-input',
        "The export's activities.csv could not be read",
      )
    }
  }

  const activityEntries = archive.entries
    .filter((entry) =>
      resolvedSource === 'strava' ? isStravaActivityEntry(entry) : isGenericActivityEntry(entry),
    )
    .sort((a, b) => a.normalizedName.localeCompare(b.normalizedName))

  if (activityEntries.length === 0) {
    throw new BulkImportError(400, 'invalid-input', 'The archive contains no importable files')
  }

  let gearsCreated = 0
  let gearLookup = new Map<string, string>()
  if (manifest) {
    // Auto-import bundled bikes.csv & shoes.csv idempotently before resolving activity gear.
    for (const [csvName, gearType] of [
      ['bikes.csv', 'bike'],
      ['shoes.csv', 'shoes'],
    ] as const) {
      const gearBytes = await archive.readEntry(csvName, MAX_GEAR_CSV_BYTES)
      if (gearBytes && gearBytes.byteLength > 0) {
        try {
          const res = await importStravaGearCsvBytes(ctx, gearType, gearBytes)
          gearsCreated += res.created
        } catch {
          // Malformed optional gear CSV never blocks activity import.
        }
      }
    }
    gearLookup = await buildLocalGearLookup(ctx)
  }

  const nowIso = new Date().toISOString()
  const jobId = ctx.db.newId()
  const job: LocalJobRecord = {
    id: jobId,
    kind: 'activity_bulk_import',
    status: 'running',
    filename,
    import_source: resolvedSource,
    files_total: activityEntries.length,
    files_done: 0,
    files_failed: 0,
    activity_ids: [],
    created_at: nowIso,
    updated_at: nowIso,
    finished_at: null,
  }
  ctx.jobs.set(jobId, job)

  return {
    archive,
    resolvedSource,
    manifest,
    gearsCreated,
    gearLookup,
    activityEntries,
    job,
  }
}

async function executePreparedBulkImport(
  ctx: LocalEngineContext,
  prepared: PreparedBulkImport,
): Promise<BulkImportArchiveResult> {
  const { archive, resolvedSource, manifest, gearsCreated, gearLookup, activityEntries, job } =
    prepared

  const createdIds: string[] = []
  let duplicateCount = 0
  let mediaAttached = 0
  let filesDone = 0
  let filesFailed = 0
  const failedFiles: { name: string; error_code: IngestionJobErrorCode }[] = []

  try {
    for (let idx = 0; idx < activityEntries.length; idx += 1) {
      const entry = activityEntries[idx]!
      const baseName = fileBasename(entry.normalizedName)
      let errorCode: IngestionJobErrorCode | undefined
      try {
        const rawBytes = await archive.readEntry(entry)
        if (!rawBytes || rawBytes.byteLength === 0) {
          errorCode = 'invalid_file'
        } else {
          const row = manifest?.get(baseName) ?? null
          const ingestOptions: IngestActivityOptions = { transferBytes: true }
          if (row) {
            const gearName = row.activityGear.replace(/\+/g, ' ').trim()
            const matchedGearId = gearName ? (gearLookup.get(gearName) ?? null) : null
            ingestOptions.stravaActivityId = row.activityId || null
            ingestOptions.nameOverride = row.activityName || null
            ingestOptions.descriptionOverride = row.activityDescription || null
            ingestOptions.activityTypeOverride = resolveStravaActivityType(row.activityType)
            ingestOptions.gearIdOverride = matchedGearId
            ingestOptions.shouldImport = (payload, activitiesInFile) =>
              activitiesInFile <= 1 || doesParsedActivityMatchStravaDate(payload, row.activityDate)
          }

          const ingested = await ingestActivityFileBytes(ctx, rawBytes, baseName, ingestOptions)
          createdIds.push(...ingested.activityIds)
          duplicateCount += ingested.duplicateIds.length

          // Attach sidecar photos from `media/` (idempotent on content hash; safely skips .mp4).
          const targetActivityId =
            ingested.activityIds[ingested.activityIds.length - 1] ??
            ingested.duplicateIds[ingested.duplicateIds.length - 1] ??
            null
          if (row && targetActivityId && row.media) {
            const mediaNames = parseMediaFilenames(row.media)
            for (const mediaName of mediaNames) {
              const mediaBytes = await archive.readEntry(`media/${mediaName}`, MAX_MEDIA_BYTES)
              if (!mediaBytes) continue
              const attached = await attachLocalActivityMediaBytes(
                ctx,
                targetActivityId,
                mediaName,
                mediaBytes,
              )
              if (attached) mediaAttached += 1
            }
          }
          filesDone += 1
        }
      } catch (error) {
        errorCode = error instanceof ActivityParseError ? error.code : 'processing_failed'
      }

      if (errorCode) {
        filesFailed += 1
        if (failedFiles.length < 100 && entry.name.length <= 255) {
          failedFiles.push({ name: entry.name, error_code: errorCode })
        }
      }
      job.import_receipt = {
        created_count: createdIds.length,
        duplicate_count: duplicateCount,
        failed_files: failedFiles,
      }
      job.files_done = filesDone
      job.files_failed = filesFailed
      job.activity_ids = [...createdIds]
      job.updated_at = new Date().toISOString()

      // Yield a real macrotask turn between activities so the mobile WebView can paint live progress.
      await yieldToEventLoop()
    }

    const finishedIso = new Date().toISOString()
    job.status = 'succeeded'
    job.updated_at = finishedIso
    job.finished_at = finishedIso
    job.files_done = filesDone
    job.files_failed = filesFailed
    job.activity_ids = [...createdIds]

    return {
      job: { ...job, activity_ids: [...createdIds] },
      source: resolvedSource,
      gearsCreated,
      mediaAttached,
      createdCount: createdIds.length,
      duplicateCount,
      failedCount: filesFailed,
    }
  } catch (err) {
    const finishedIso = new Date().toISOString()
    job.status = 'failed'
    job.error_code = 'processing_failed'
    job.updated_at = finishedIso
    job.finished_at = finishedIso
    throw err
  }
}

/**
 * Runs an end-to-end on-device bulk import from a `.zip` file or byte buffer into local SQLite,
 * awaiting completion (used by native incoming-file ingestion and scripts).
 *
 * When `source === 'auto'`, inspects the ZIP for `activities.csv` and selects `'strava'` or `'generic'`.
 */
export async function bulkImportArchiveBytes(
  ctx: LocalEngineContext,
  zipSource: Uint8Array | Blob,
  filename: string,
  source: 'strava' | 'generic' | 'auto',
): Promise<BulkImportArchiveResult> {
  const prepared = await prepareBulkImportArchive(ctx, zipSource, filename, source)
  return executePreparedBulkImport(ctx, prepared)
}

/** Handles local bulk ZIP import and Strava gear CSV import endpoints. */
export async function handleBulkImportRoutes(
  ctx: LocalEngineContext,
  method: string,
  path: string,
  search: URLSearchParams,
  request: Request,
): Promise<Response | null> {
  if (method === 'POST' && path === '/activities/bulk-import') {
    const rawSource = (search.get('source') ?? 'generic').trim().toLowerCase()
    if (rawSource !== 'generic' && rawSource !== 'strava') {
      return problemResponse(400, 'invalid-input', 'Unknown bulk import source')
    }

    let file = null
    try {
      const form = await readFormData(request)
      file = asUploadedFile(form.get('file'))
    } catch {
      return problemResponse(422, 'invalid-input', 'Invalid multipart upload')
    }
    if (!file?.blob) {
      return problemResponse(422, 'invalid-input', 'Missing file field')
    }
    const { blob, name } = file
    if (fileExtensionLower(name) !== '.zip') {
      return problemResponse(400, 'invalid-input', 'A bulk import takes a .zip archive')
    }

    try {
      const prepared = await withLocalWrite(ctx, (locked) => {
        for (const existing of locked.jobs.values()) {
          if (
            existing.kind === 'activity_bulk_import' &&
            (existing.status === 'pending' || existing.status === 'running')
          ) {
            throw new BulkImportError(409, 'conflict', 'A bulk import is already in progress')
          }
        }
        return prepareBulkImportArchive(locked, blob, name, rawSource)
      })
      const initialSnapshot: LocalJobRecord = {
        ...prepared.job,
        activity_ids: [...(prepared.job.activity_ids ?? [])],
      }
      // Run the ingestion loop asynchronously on macrotask ticks so 202 returns immediately
      // and the WebView stays responsive while polling live job progress.
      void executePreparedBulkImport(ctx, prepared).catch(() => {})
      return jsonResponse(initialSnapshot, 202)
    } catch (error) {
      if (error instanceof BulkImportError) {
        return problemResponse(error.status, error.problemSlug, error.message)
      }
      const message = error instanceof Error ? error.message : String(error)
      return problemResponse(500, 'internal-error', message)
    }
  }

  if (method === 'POST' && path === '/activities/bulk-import/folder') {
    return problemResponse(
      400,
      'invalid-input',
      'Server folder import is not available in local mobile mode; upload a ZIP archive instead.',
    )
  }

  if (
    method === 'POST' &&
    (path === '/strava/import/gear' ||
      path === '/strava/import/bikes' ||
      path === '/strava/import/shoes')
  ) {
    let gearType: 'bike' | 'shoes'
    if (path === '/strava/import/bikes') {
      gearType = 'bike'
    } else if (path === '/strava/import/shoes') {
      gearType = 'shoes'
    } else {
      const rawType = (search.get('gear_type') ?? '').trim().toLowerCase()
      if (rawType !== 'bike' && rawType !== 'shoes') {
        return problemResponse(422, 'invalid-input', 'gear_type must be "bike" or "shoes"')
      }
      gearType = rawType
    }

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

    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const { created } = await importStravaGearCsvBytes(ctx, gearType, bytes)
      return jsonResponse({ imported: created }, 200)
    } catch (error) {
      if (error instanceof BulkImportError) {
        return problemResponse(error.status, error.problemSlug, error.message)
      }
      const message = error instanceof Error ? error.message : String(error)
      return problemResponse(500, 'internal-error', message)
    }
  }

  return null
}
