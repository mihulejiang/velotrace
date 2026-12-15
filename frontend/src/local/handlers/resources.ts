/**
 * Local API handlers for gears, gear components, user goals & goal progress,
 * and health tracking (targets, dashboard, weight, sleep, steps, water, poop, fasting).
 */

import type { ActivityType } from '@/features/activities/types'
import { bristolNumber } from '@/features/health/utils/bristol'
import type { Schemas } from '@/types'

import { roundHalfEven, sportOfActivityType, toLocalDateString } from '../compute/metrics'
import { LOCAL_HEALTH_TARGETS_ID, LOCAL_USER_ID } from '../db/database'
import type { SqlRow } from '../db/driver'
import { parseFieldClocks, serializeFieldClocks, stampFieldClocks } from '../db/hlc'
import type { ActivityRow } from './activities'
import { healthIntervalCutoff } from './dateWindows'
import { fastingDuration, fastingOverlaps, type FastingInterval } from './fasting'
import {
  addDaysIsoDate,
  buildPage,
  checkIfMatch,
  jsonResponse,
  type LocalEngineContext,
  type LocalJobRecord,
  parseIntParam,
  preconditionFailedResponse,
  problemResponse,
  readJsonBody,
  startOfWeekIso,
  todayLocalDate,
  versionedJsonResponse,
} from './httpHelpers'
import { getLocalProfileRow } from './profile'

const GEAR_COMPONENT_TYPES = {
  bike: [
    'back_break_oil',
    'back_break_pads',
    'back_break_rotor',
    'back_tire',
    'back_tube',
    'back_tubeless_sealant',
    'back_tubeless_rim_tape',
    'back_wheel',
    'back_wheel_valve',
    'bottom_bracket',
    'bottle_cage',
    'cassette',
    'chain',
    'computer_mount',
    'crank_left_power_meter',
    'crank_right_power_meter',
    'crankset',
    'crankset_power_meter',
    'fork',
    'frame',
    'front_break_oil',
    'front_break_pads',
    'front_break_rotor',
    'front_derailleur',
    'front_shifter',
    'front_tire',
    'front_tube',
    'front_tubeless_sealant',
    'front_tubeless_rim_tape',
    'front_wheel',
    'front_wheel_valve',
    'grips',
    'handlebar',
    'handlebar_tape',
    'headset',
    'pedals',
    'pedals_left_power_meter',
    'pedals_power_meter',
    'pedals_right_power_meter',
    'rear_derailleur',
    'rear_shifter',
    'saddle',
    'seatpost',
    'stem',
  ],
  shoes: ['cleats', 'insoles', 'laces'],
  racquet: ['basegrip', 'bumpers', 'grommets', 'overgrip', 'strings'],
  windsurf: [
    'sail',
    'board',
    'mast',
    'boom',
    'mast_extension',
    'mast_base',
    'mast_universal_joint',
    'fin',
    'footstraps',
    'harness_lines',
    'rigging_lines',
    'footpad',
    'impact_vest',
    'lifeguard_vest',
    'helmet',
    'wing',
    'front_foil',
    'stabilizer',
    'fuselage',
  ],
}

interface GearRow extends SqlRow {
  id: string
  user_id: string
  version: number
  gear_type: string
  nickname: string
  brand: string | null
  model: string | null
  active: number
  acquired_on: string | null
  initial_distance: number | null
  purchase_value: string | null
  strava_gear_id: string | null
  garminconnect_gear_id: string | null
  field_clocks_json: string
}

interface GearComponentRow extends SqlRow {
  id: string
  user_id: string
  gear_id: string
  version: number
  type: string
  brand: string
  model: string
  purchase_date: string | null
  retired_date: string | null
  active: number
  expected_usage: number | null
  purchase_value: string | null
  field_clocks_json: string
}

interface GoalRow extends SqlRow {
  id: string
  user_id: string
  version: number
  interval: string
  activity_type: string
  goal_type: string
  goal_calories: number | null
  goal_activities_number: number | null
  goal_distance: number | null
  goal_elevation: number | null
  goal_duration: number | null
  field_clocks_json: string
}

interface HealthTargetsRow extends SqlRow {
  id: string
  user_id: string
  version: number
  sleep_seconds: number | null
  steps: number | null
  weight_kg: number | null
  fasting_seconds: number | null
  water_ml: number | null
  poop_count: number | null
  field_clocks_json: string
}

interface HealthWeightRow extends SqlRow {
  id: string
  user_id: string
  version: number
  date: string
  weight_kg: number
  bmi: number | null
  body_fat_percent: number | null
  body_water_percent: number | null
  bone_mass_kg: number | null
  muscle_mass_kg: number | null
  source: string | null
  field_clocks_json: string
}

interface HealthSleepRow extends SqlRow {
  id: string
  user_id: string
  version: number
  date: string
  total_sleep_seconds: number | null
  deep_sleep_seconds: number | null
  light_sleep_seconds: number | null
  rem_sleep_seconds: number | null
  awake_seconds: number | null
  resting_heart_rate: number | null
  avg_spo2: number | null
  avg_respiration: number | null
  hrv_status: string | null
  avg_skin_temp_deviation: number | null
  sleep_score: number | null
  sleep_stages_json: string | null
  source: string | null
  field_clocks_json: string
}

interface HealthStepsRow extends SqlRow {
  id: string
  user_id: string
  version: number
  date: string
  steps: number
  source: string | null
  field_clocks_json: string
}

interface HealthWaterRow extends SqlRow {
  id: string
  user_id: string
  version: number
  date: string
  amount_ml: number
  source: string | null
  field_clocks_json: string
}

type HealthSyncColumns = { sync_seq: number; field_clocks_json: string }
type HealthPoopRow = Omit<Required<Schemas['HealthPoopRead']>, 'bristol_type'> &
  HealthSyncColumns & { bristol_type: number | null }
type HealthFastingRow = Required<Schemas['HealthFastingRead']> &
  HealthSyncColumns & { status: Schemas['FastingStatus'] }
type HealthEventRow = HealthPoopRow | HealthFastingRow
type PoopFields = Pick<HealthPoopRow, 'date_time' | 'bristol_type' | 'color' | 'notes'>
type FastingFields = Pick<
  HealthFastingRow,
  | 'fast_start_time'
  | 'fast_end_time'
  | 'fasting_type'
  | 'target_duration_seconds'
  | 'actual_duration_seconds'
  | 'status'
  | 'notes'
>

const BRISTOL_TYPES: readonly Schemas['BristolType'][] = [
  'type_1',
  'type_2',
  'type_3',
  'type_4',
  'type_5',
  'type_6',
  'type_7',
]
const POOP_COLORS: readonly Schemas['Color'][] = [
  'brown',
  'dark_brown',
  'light_brown',
  'yellow',
  'green',
  'black',
  'red',
  'white',
]
const FASTING_TYPES: readonly Schemas['FastingType'][] = [
  '16:8',
  '18:6',
  '20:4',
  'OMAD',
  '24h',
  '36h',
  '48h',
  '72h',
  'custom',
]
const FASTING_STATUSES: readonly Schemas['FastingStatus'][] = [
  'in_progress',
  'completed',
  'broken',
  'cancelled',
]

function mapHealthEvent(
  row: HealthEventRow,
): Schemas['HealthPoopRead'] | Schemas['HealthFastingRead'] {
  const { field_clocks_json: _clocks, sync_seq: _seq, ...dto } = row
  if ('date_time' in dto) {
    return {
      ...dto,
      bristol_type: dto.bristol_type === null ? null : BRISTOL_TYPES[dto.bristol_type - 1],
      source: 'manual',
    }
  }
  return { ...dto, source: dto.source ?? 'manual' }
}

function isChoice<T extends string>(value: unknown, choices: readonly T[]): value is T {
  return choices.some((choice) => choice === value)
}

// Use one UTC representation so SQLite's text ordering compares instants across offsets.
function eventTime(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)
  )
    return null
  const time = Date.parse(value)
  const day = value.slice(0, 10)
  // Date.parse rolls invalid calendar days such as February 30 into the next month.
  if (!Number.isFinite(time) || new Date(day).toISOString().slice(0, 10) !== day) return null
  return new Date(time).toISOString()
}

function validNotes(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= 500)
}

function poopFields(body: Record<string, unknown>, row: HealthPoopRow | null): PoopFields | null {
  const {
    date_time = row?.date_time ?? new Date().toISOString(),
    bristol_type = row?.bristol_type ?? null,
    color = row?.color ?? null,
    notes = row?.notes ?? null,
  } = body
  const time = eventTime(date_time)
  const bristol = isChoice(bristol_type, BRISTOL_TYPES) ? bristolNumber(bristol_type) : bristol_type
  if (
    !time ||
    !validNotes(notes) ||
    (color !== null && !isChoice(color, POOP_COLORS)) ||
    (bristol !== null &&
      (typeof bristol !== 'number' || !Number.isInteger(bristol) || bristol < 1 || bristol > 7))
  )
    return null
  return { date_time: time, bristol_type: bristol, color, notes }
}

function fastingFields(
  body: Record<string, unknown>,
  row: HealthFastingRow | null,
  complete: boolean,
): FastingFields | Response | null {
  const {
    fast_start_time = row?.fast_start_time,
    fast_end_time = row?.fast_end_time ?? null,
    fasting_type = row?.fasting_type ?? null,
    target_duration_seconds = row?.target_duration_seconds ?? null,
    notes = row?.notes ?? null,
    status = complete ? 'completed' : row?.status,
  } = body
  const start = eventTime(complete ? row?.fast_start_time : fast_start_time)
  const end = fast_end_time !== null ? eventTime(fast_end_time) : null
  const state = row ? status : (status ?? 'in_progress')
  const target = complete ? row?.target_duration_seconds : target_duration_seconds
  const type = complete ? row?.fasting_type : fasting_type
  if (
    !start ||
    !validNotes(notes) ||
    !isChoice(state, FASTING_STATUSES) ||
    (fast_end_time !== null && !end) ||
    (complete && (!end || state === 'in_progress')) ||
    (type !== null && !isChoice(type, FASTING_TYPES)) ||
    (target !== null &&
      (typeof target !== 'number' || !Number.isInteger(target) || target < 0 || target > 259200))
  )
    return null
  const interval = { fast_start_time: start, fast_end_time: end, status: state }
  const duration = fastingDuration(interval)
  if (typeof duration === 'string') return problemResponse(400, 'invalid-input', duration)
  return {
    ...interval,
    fasting_type: type,
    target_duration_seconds: target,
    actual_duration_seconds: duration,
    notes,
  }
}

function activeFast(ctx: LocalEngineContext) {
  return ctx.db.queryOne<HealthFastingRow>(
    'SELECT * FROM health_fasting WHERE status = ? ORDER BY fast_start_time DESC LIMIT 1',
    ['in_progress'],
  )
}

function activeFastConflict(): Response {
  return problemResponse(409, 'conflict', 'An active fasting session already exists')
}

async function saveHealthEvent(
  ctx: LocalEngineContext,
  row: HealthEventRow | null,
  fields: PoopFields | FastingFields | Response | null,
): Promise<Response> {
  if (fields instanceof Response) return fields
  if (!fields) return problemResponse(422, 'validation-failed', 'Invalid health event fields')
  const table = 'date_time' in fields ? 'health_poop' : 'health_fasting'
  const starting = 'status' in fields && fields.status === 'in_progress'
  if ('status' in fields) {
    const fasts = await ctx.db.query<FastingInterval & { id: string }>(
      'SELECT id, fast_start_time, fast_end_time, status FROM health_fasting',
    )
    for (const fast of fasts) {
      if (fast.id === row?.id) continue
      if ((!row || starting) && fast.status === 'in_progress') return activeFastConflict()
      if (fastingOverlaps(fields, fast)) {
        return problemResponse(409, 'conflict', 'Another fasting session overlaps these times')
      }
    }
  }
  const previous: SqlRow | null = row
  const edited = Object.entries(fields)
    .filter(([key, value]) => previous?.[key] !== value)
    .map(([key]) => key)
  const stamp = await ctx.db.tickHlc()
  const values = {
    ...fields,
    version: (row?.version ?? 0) + 1,
    updated_at: new Date().toISOString(),
    sync_seq: await ctx.db.nextSyncSeq(),
    field_clocks_json: serializeFieldClocks(
      stampFieldClocks(parseFieldClocks(row?.field_clocks_json), edited, stamp),
    ),
  }
  // Only the explicit columns assembled by poopFields / fastingFields become SQL identifiers.
  const columns = Object.keys(values)
  const id = row?.id ?? ctx.db.newId()
  try {
    if (row) {
      const result = await ctx.db.execute(
        `UPDATE ${table} SET ${columns.map((col) => `${col} = ?`).join(', ')} WHERE id = ? AND version = ?`,
        [...Object.values(values), id, row.version],
      )
      if (result.changes !== 1) return preconditionFailedResponse()
    } else {
      await ctx.db.execute(
        `INSERT INTO ${table} (id, user_id, source, ${columns.join(', ')}) VALUES (?, ?, ?, ${columns.map(() => '?').join(', ')})`,
        [id, LOCAL_USER_ID, 'manual', ...Object.values(values)],
      )
    }
  } catch (error) {
    // Two starts can pass the active check before either reaches the unique index.
    if (
      starting &&
      error instanceof Error &&
      error.message.includes('UNIQUE constraint failed: health_fasting.status')
    ) {
      return activeFastConflict()
    }
    throw error
  }
  const saved = await ctx.db.queryOne<HealthEventRow>(`SELECT * FROM ${table} WHERE id = ?`, [id])
  return versionedJsonResponse(mapHealthEvent(saved!), values.version, row ? 200 : 201)
}

function fastingStats(
  rows: HealthFastingRow[],
  timezone: string,
): Schemas['HealthFastingStatsResponse'] {
  const completed = rows.filter((row) => row.status === 'completed')
  const dates = [
    ...new Set(completed.map((row) => toLocalDateString(row.fast_start_time, timezone))),
  ].sort()
  const today = todayLocalDate(timezone)
  let streak = 0
  let longest = 0
  let previous: string | undefined
  for (const date of dates) {
    streak = previous && addDaysIsoDate(previous, 1) === date ? streak + 1 : 1
    longest = Math.max(longest, streak)
    previous = date
  }
  const durations = completed.map((row) => row.actual_duration_seconds).filter((v) => v !== null)
  const total = durations.reduce((sum, duration) => sum + duration, 0)
  return {
    total_fasts: completed.length,
    current_streak: previous === today || previous === addDaysIsoDate(today, -1) ? streak : 0,
    longest_streak: longest,
    avg_duration_seconds: total ? Math.trunc(total / durations.length) : null,
    total_fasting_seconds: total,
    completion_rate: rows.length ? roundHalfEven((completed.length / rows.length) * 1000) / 10 : 0,
  }
}

function mapGearRow(row: GearRow): Record<string, unknown> {
  return {
    id: row.id,
    user_id: row.user_id,
    version: row.version,
    gear_type: row.gear_type,
    nickname: row.nickname,
    brand: row.brand,
    model: row.model,
    active: Boolean(row.active),
    acquired_on: row.acquired_on,
    initial_distance: row.initial_distance,
    purchase_value: row.purchase_value,
    strava_gear_id: row.strava_gear_id,
    garminconnect_gear_id: row.garminconnect_gear_id,
  }
}

function mapGoalRow(row: GoalRow): Record<string, unknown> {
  return {
    id: row.id,
    user_id: row.user_id,
    version: row.version,
    interval: row.interval,
    activity_type: row.activity_type,
    goal_type: row.goal_type,
    goal_calories: row.goal_calories,
    goal_activities_number: row.goal_activities_number,
    goal_distance: row.goal_distance,
    goal_elevation: row.goal_elevation,
    goal_duration: row.goal_duration,
  }
}

function computeBmi(weightKg: number, heightCm: number | null): number | null {
  if (!heightCm || heightCm <= 0) return null
  const m = heightCm / 100
  return Math.round((weightKg / (m * m)) * 10) / 10
}

/** Handles gears, gear components, goals, and health routes. */
export async function handleResourceRoutes(
  ctx: LocalEngineContext,
  method: string,
  path: string,
  search: URLSearchParams,
  request: Request,
): Promise<Response | null> {
  // --- GEARS ---
  if (method === 'GET' && path === '/gear-components/types') {
    return jsonResponse(GEAR_COMPONENT_TYPES)
  }

  if (path === '/gears') {
    if (method === 'GET') {
      let rows = await ctx.db.query<GearRow>('SELECT * FROM gears ORDER BY nickname ASC')
      const activeOnly = search.get('active')
      const gearType = search.get('gear_type')
      const nickname = search.get('nickname_contains')?.trim().toLowerCase()
      if (activeOnly === 'true') rows = rows.filter((r) => Boolean(r.active))
      if (gearType) rows = rows.filter((r) => r.gear_type === gearType)
      if (nickname) rows = rows.filter((r) => r.nickname.toLowerCase().includes(nickname))

      const pageNumber = parseIntParam(search, 'page_number', 1)
      const numRecords = parseIntParam(search, 'num_records', 25)
      const page = buildPage(rows.map(mapGearRow), pageNumber, numRecords)
      return jsonResponse(page)
    }

    if (method === 'POST') {
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const id = ctx.db.newId()
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const nowIso = new Date().toISOString()
      const clocks = stampFieldClocks({}, Object.keys(body), stamp)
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
          String(body.gear_type ?? 'bike'),
          String(body.nickname ?? 'Bike'),
          (body.brand as string | null) ?? null,
          (body.model as string | null) ?? null,
          body.active === false ? 0 : 1,
          (body.acquired_on as string | null) ?? null,
          body.initial_distance != null ? Number(body.initial_distance) : null,
          body.purchase_value != null ? String(body.purchase_value) : null,
          null,
          null,
          nowIso,
          nowIso,
          seq,
          serializeFieldClocks(clocks),
        ],
      )
      const created = (await ctx.db.queryOne<GearRow>('SELECT * FROM gears WHERE id = ?', [id]))!
      return versionedJsonResponse(mapGearRow(created), created.version, 201)
    }
  }

  const gearComponentsListMatch = /^\/gears\/([^/]+)\/components$/.exec(path)
  if (method === 'GET' && gearComponentsListMatch) {
    const gearId = decodeURIComponent(gearComponentsListMatch[1]!)
    const components = await ctx.db.query<GearComponentRow>(
      'SELECT * FROM gear_components WHERE gear_id = ? ORDER BY created_at ASC',
      [gearId],
    )
    const gearActivities = await ctx.db.query<ActivityRow>(
      'SELECT local_date, distance, total_timer_time FROM activities WHERE gear_id = ? AND is_hidden = ?',
      [gearId, 0],
    )
    const items = components.map((comp) => {
      let currentDistance = 0
      let currentTime = 0
      for (const act of gearActivities) {
        if (comp.purchase_date && act.local_date < comp.purchase_date.slice(0, 10)) continue
        if (comp.retired_date && act.local_date > comp.retired_date.slice(0, 10)) continue
        currentDistance += Number(act.distance ?? 0)
        currentTime += Number(act.total_timer_time ?? 0)
      }
      return {
        id: comp.id,
        user_id: comp.user_id,
        gear_id: comp.gear_id,
        version: comp.version,
        type: comp.type,
        brand: comp.brand,
        model: comp.model,
        purchase_date: comp.purchase_date,
        retired_date: comp.retired_date,
        active: Boolean(comp.active),
        expected_usage: comp.expected_usage,
        purchase_value: comp.purchase_value,
        current_distance: currentDistance,
        current_time: currentTime,
      }
    })
    return jsonResponse(buildPage(items, 1, 200))
  }

  const gearSingleMatch = /^\/gears\/([^/]+)$/.exec(path)
  if (gearSingleMatch) {
    const id = decodeURIComponent(gearSingleMatch[1]!)
    const row = await ctx.db.queryOne<GearRow>('SELECT * FROM gears WHERE id = ?', [id])
    if (!row) return problemResponse(404, 'not-found', 'Gear not found')

    if (method === 'GET') {
      const [acts, comps] = await Promise.all([
        ctx.db.query<{ distance: number; total_timer_time: number | null }>(
          'SELECT distance, total_timer_time FROM activities WHERE gear_id = ? AND is_hidden = ?',
          [id, 0],
        ),
        ctx.db.query<{ purchase_value: string | null }>(
          'SELECT purchase_value FROM gear_components WHERE gear_id = ?',
          [id],
        ),
      ])
      const actDist = acts.reduce((sum, a) => sum + Number(a.distance ?? 0), 0)
      const actTime = acts.reduce((sum, a) => sum + Number(a.total_timer_time ?? 0), 0)
      const compCost = comps.reduce((sum, c) => {
        const n = c.purchase_value ? Number.parseFloat(c.purchase_value) : 0
        return sum + (Number.isFinite(n) ? n : 0)
      }, 0)
      return versionedJsonResponse(
        {
          ...mapGearRow(row),
          total_distance: actDist + Number(row.initial_distance ?? 0),
          total_time: actTime,
          total_components_cost: compCost.toFixed(2),
        },
        row.version,
      )
    }

    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const clocks = stampFieldClocks(
        parseFieldClocks(row.field_clocks_json),
        Object.keys(body),
        stamp,
      )
      const nextVersion = row.version + 1
      const res = await ctx.db.execute(
        `UPDATE gears SET
          version = ?, gear_type = ?, nickname = ?, brand = ?, model = ?, active = ?,
          acquired_on = ?, initial_distance = ?, purchase_value = ?,
          updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ? AND version = ?`,
        [
          nextVersion,
          typeof body.gear_type === 'string' ? body.gear_type : row.gear_type,
          typeof body.nickname === 'string' ? body.nickname : row.nickname,
          'brand' in body ? ((body.brand as string | null) ?? null) : row.brand,
          'model' in body ? ((body.model as string | null) ?? null) : row.model,
          'active' in body ? (body.active ? 1 : 0) : row.active,
          'acquired_on' in body ? ((body.acquired_on as string | null) ?? null) : row.acquired_on,
          'initial_distance' in body
            ? body.initial_distance === null
              ? null
              : Number(body.initial_distance)
            : row.initial_distance,
          'purchase_value' in body
            ? body.purchase_value === null
              ? null
              : String(body.purchase_value)
            : row.purchase_value,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(clocks),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<GearRow>('SELECT * FROM gears WHERE id = ?', [id]))!
      return versionedJsonResponse(mapGearRow(updated), updated.version)
    }

    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const comps = await ctx.db.query<{ id: string }>(
        'SELECT id FROM gear_components WHERE gear_id = ?',
        [id],
      )
      const delRes = await ctx.db.execute('DELETE FROM gears WHERE id = ? AND version = ?', [
        id,
        row.version,
      ])
      if (delRes.changes !== 1) return preconditionFailedResponse()
      await ctx.db.executeBatch([
        { sql: 'UPDATE activities SET gear_id = ? WHERE gear_id = ?', params: [null, id] },
        { sql: 'DELETE FROM gear_components WHERE gear_id = ?', params: [id] },
      ])
      for (const comp of comps) {
        await ctx.db.recordTombstone('gear_component', comp.id)
      }
      await ctx.db.recordTombstone('gear', id)
      const nowIso = new Date().toISOString()
      const jobId = ctx.db.newId()
      const job: LocalJobRecord = {
        id: jobId,
        kind: 'gear_deletion',
        status: 'succeeded',
        gear_id: id,
        created_at: nowIso,
        updated_at: nowIso,
        finished_at: nowIso,
      }
      ctx.jobs.set(jobId, job)
      return jsonResponse(job, 202)
    }
  }

  // Gear components CRUD
  if (method === 'POST' && path === '/gear-components') {
    const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
    const id = ctx.db.newId()
    const seq = await ctx.db.nextSyncSeq()
    const stamp = await ctx.db.tickHlc()
    const nowIso = new Date().toISOString()
    await ctx.db.execute(
      `INSERT INTO gear_components (
        id, user_id, gear_id, version, type, brand, model, purchase_date,
        retired_date, active, expected_usage, purchase_value,
        created_at, updated_at, sync_seq, field_clocks_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        LOCAL_USER_ID,
        String(body.gear_id ?? ''),
        1,
        String(body.type ?? 'chain'),
        String(body.brand ?? ''),
        String(body.model ?? ''),
        (body.purchase_date as string | null) ?? null,
        (body.retired_date as string | null) ?? null,
        body.active === false ? 0 : 1,
        body.expected_usage != null ? Number(body.expected_usage) : null,
        body.purchase_value != null ? String(body.purchase_value) : null,
        nowIso,
        nowIso,
        seq,
        serializeFieldClocks(stampFieldClocks({}, Object.keys(body), stamp)),
      ],
    )
    const created = (await ctx.db.queryOne<GearComponentRow>(
      'SELECT * FROM gear_components WHERE id = ?',
      [id],
    ))!
    return versionedJsonResponse(
      {
        id: created.id,
        user_id: created.user_id,
        gear_id: created.gear_id,
        version: created.version,
        type: created.type,
        brand: created.brand,
        model: created.model,
        purchase_date: created.purchase_date,
        retired_date: created.retired_date,
        active: Boolean(created.active),
        expected_usage: created.expected_usage,
        purchase_value: created.purchase_value,
        current_distance: 0,
        current_time: 0,
      },
      created.version,
      201,
    )
  }

  const gearCompSingleMatch = /^\/gear-components\/([^/]+)$/.exec(path)
  if (gearCompSingleMatch) {
    const id = decodeURIComponent(gearCompSingleMatch[1]!)
    const row = await ctx.db.queryOne<GearComponentRow>(
      'SELECT * FROM gear_components WHERE id = ?',
      [id],
    )
    if (!row) return problemResponse(404, 'not-found', 'Gear component not found')

    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const clocks = stampFieldClocks(
        parseFieldClocks(row.field_clocks_json),
        Object.keys(body),
        stamp,
      )
      const nextVersion = row.version + 1
      const res = await ctx.db.execute(
        `UPDATE gear_components SET
          version = ?, type = ?, brand = ?, model = ?, purchase_date = ?, retired_date = ?,
          active = ?, expected_usage = ?, purchase_value = ?,
          updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ? AND version = ?`,
        [
          nextVersion,
          typeof body.type === 'string' ? body.type : row.type,
          typeof body.brand === 'string' ? body.brand : row.brand,
          typeof body.model === 'string' ? body.model : row.model,
          'purchase_date' in body
            ? ((body.purchase_date as string | null) ?? null)
            : row.purchase_date,
          'retired_date' in body
            ? ((body.retired_date as string | null) ?? null)
            : row.retired_date,
          'active' in body ? (body.active ? 1 : 0) : row.active,
          'expected_usage' in body
            ? body.expected_usage === null
              ? null
              : Number(body.expected_usage)
            : row.expected_usage,
          'purchase_value' in body
            ? body.purchase_value === null
              ? null
              : String(body.purchase_value)
            : row.purchase_value,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(clocks),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<GearComponentRow>(
        'SELECT * FROM gear_components WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(
        {
          id: updated.id,
          user_id: updated.user_id,
          gear_id: updated.gear_id,
          version: updated.version,
          type: updated.type,
          brand: updated.brand,
          model: updated.model,
          purchase_date: updated.purchase_date,
          retired_date: updated.retired_date,
          active: Boolean(updated.active),
          expected_usage: updated.expected_usage,
          purchase_value: updated.purchase_value,
        },
        updated.version,
      )
    }

    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const delRes = await ctx.db.execute(
        'DELETE FROM gear_components WHERE id = ? AND version = ?',
        [id, row.version],
      )
      if (delRes.changes !== 1) return preconditionFailedResponse()
      await ctx.db.recordTombstone('gear_component', id)
      return new Response(null, { status: 204 })
    }
  }

  // --- GOALS ---
  if (method === 'GET' && path === '/profile/goals/results') {
    const profile = await getLocalProfileRow(ctx)
    const today = todayLocalDate(profile.timezone)
    const [goals, activities] = await Promise.all([
      ctx.db.query<GoalRow>('SELECT * FROM goals ORDER BY created_at ASC'),
      ctx.db.query<ActivityRow>(
        'SELECT local_date, activity_type, distance, total_timer_time, elevation_gain, calories FROM activities WHERE is_hidden = ?',
        [0],
      ),
    ])

    const results = goals.map((goal) => {
      let startDate = today
      let endDateExcl = addDaysIsoDate(today, 1)
      if (goal.interval === 'weekly') {
        startDate = startOfWeekIso(today, profile.first_day_of_week)
        endDateExcl = addDaysIsoDate(startDate, 7)
      } else if (goal.interval === 'monthly') {
        startDate = `${today.slice(0, 7)}-01`
        const d = new Date(`${startDate}T00:00:00Z`)
        d.setUTCMonth(d.getUTCMonth() + 1)
        endDateExcl = d.toISOString().slice(0, 10)
      } else if (goal.interval === 'yearly') {
        const y = Number.parseInt(today.slice(0, 4), 10)
        startDate = `${y}-01-01`
        endDateExcl = `${y + 1}-01-01`
      }

      const matching = activities.filter((a) => {
        if (a.local_date < startDate || a.local_date >= endDateExcl) return false
        if (goal.activity_type === 'all') return true
        return sportOfActivityType(a.activity_type as ActivityType) === goal.activity_type
      })

      const totalDistance = matching.reduce((s, a) => s + Number(a.distance ?? 0), 0)
      const totalDuration = matching.reduce((s, a) => s + Number(a.total_timer_time ?? 0), 0)
      const totalElevation = matching.reduce((s, a) => s + Number(a.elevation_gain ?? 0), 0)
      const totalCalories = matching.reduce((s, a) => s + Number(a.calories ?? 0), 0)
      const totalCount = matching.length

      let total = 0
      let target: number | null = null
      if (goal.goal_type === 'distance') {
        total = totalDistance
        target = goal.goal_distance
      } else if (goal.goal_type === 'duration') {
        total = totalDuration
        target = goal.goal_duration
      } else if (goal.goal_type === 'elevation') {
        total = totalElevation
        target = goal.goal_elevation
      } else if (goal.goal_type === 'calories') {
        total = totalCalories
        target = goal.goal_calories
      } else {
        total = totalCount
        target = goal.goal_activities_number
      }
      const pct = target && target > 0 ? Math.round((total / target) * 1000) / 10 : 0

      return {
        goal_id: goal.id,
        interval: goal.interval,
        activity_type: goal.activity_type,
        goal_type: goal.goal_type,
        total_calories: totalCalories,
        goal_calories: goal.goal_calories,
        total_activities_number: totalCount,
        goal_activities_number: goal.goal_activities_number,
        total_distance: totalDistance,
        goal_distance: goal.goal_distance,
        total_elevation: totalElevation,
        goal_elevation: goal.goal_elevation,
        total_duration: totalDuration,
        goal_duration: goal.goal_duration,
        percentage_completed: pct,
      }
    })
    return jsonResponse(buildPage(results, 1, 200))
  }

  if (path === '/profile/goals') {
    if (method === 'GET') {
      let rows = await ctx.db.query<GoalRow>('SELECT * FROM goals ORDER BY created_at ASC')
      const interval = search.get('interval')
      const actType = search.get('activity_type')
      const goalType = search.get('goal_type')
      if (interval) rows = rows.filter((r) => r.interval === interval)
      if (actType) rows = rows.filter((r) => r.activity_type === actType)
      if (goalType) rows = rows.filter((r) => r.goal_type === goalType)
      return jsonResponse(buildPage(rows.map(mapGoalRow), 1, 200))
    }

    if (method === 'POST') {
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const id = ctx.db.newId()
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const nowIso = new Date().toISOString()
      await ctx.db.execute(
        `INSERT INTO goals (
          id, user_id, version, interval, activity_type, goal_type,
          goal_calories, goal_activities_number, goal_distance, goal_elevation,
          goal_duration, created_at, updated_at, sync_seq, field_clocks_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          LOCAL_USER_ID,
          1,
          String(body.interval ?? 'weekly'),
          String(body.activity_type ?? 'bike'),
          String(body.goal_type ?? 'distance'),
          body.goal_calories != null ? Number(body.goal_calories) : null,
          body.goal_activities_number != null ? Number(body.goal_activities_number) : null,
          body.goal_distance != null ? Number(body.goal_distance) : null,
          body.goal_elevation != null ? Number(body.goal_elevation) : null,
          body.goal_duration != null ? Number(body.goal_duration) : null,
          nowIso,
          nowIso,
          seq,
          serializeFieldClocks(stampFieldClocks({}, Object.keys(body), stamp)),
        ],
      )
      const created = (await ctx.db.queryOne<GoalRow>('SELECT * FROM goals WHERE id = ?', [id]))!
      return versionedJsonResponse(mapGoalRow(created), created.version, 201)
    }
  }

  const goalSingleMatch = /^\/profile\/goals\/([^/]+)$/.exec(path)
  if (goalSingleMatch) {
    const id = decodeURIComponent(goalSingleMatch[1]!)
    const row = await ctx.db.queryOne<GoalRow>('SELECT * FROM goals WHERE id = ?', [id])
    if (!row) return problemResponse(404, 'not-found', 'Goal not found')

    if (method === 'PUT') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const clocks = stampFieldClocks(
        parseFieldClocks(row.field_clocks_json),
        Object.keys(body),
        stamp,
      )
      const res = await ctx.db.execute(
        `UPDATE goals SET
          version = ?, interval = ?, activity_type = ?, goal_type = ?,
          goal_calories = ?, goal_activities_number = ?, goal_distance = ?,
          goal_elevation = ?, goal_duration = ?, updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ? AND version = ?`,
        [
          row.version + 1,
          String(body.interval ?? row.interval),
          String(body.activity_type ?? row.activity_type),
          String(body.goal_type ?? row.goal_type),
          body.goal_calories != null ? Number(body.goal_calories) : null,
          body.goal_activities_number != null ? Number(body.goal_activities_number) : null,
          body.goal_distance != null ? Number(body.goal_distance) : null,
          body.goal_elevation != null ? Number(body.goal_elevation) : null,
          body.goal_duration != null ? Number(body.goal_duration) : null,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(clocks),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<GoalRow>('SELECT * FROM goals WHERE id = ?', [id]))!
      return versionedJsonResponse(mapGoalRow(updated), updated.version)
    }

    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const delRes = await ctx.db.execute('DELETE FROM goals WHERE id = ? AND version = ?', [
        id,
        row.version,
      ])
      if (delRes.changes !== 1) return preconditionFailedResponse()
      await ctx.db.recordTombstone('goal', id)
      return new Response(null, { status: 204 })
    }
  }

  // --- HEALTH ---
  if (path === '/health/targets') {
    const row = (await ctx.db.queryOne<HealthTargetsRow>(
      'SELECT * FROM health_targets WHERE id = ?',
      [LOCAL_HEALTH_TARGETS_ID],
    ))!
    if (method === 'GET') {
      return versionedJsonResponse(
        {
          id: row.id,
          user_id: row.user_id,
          version: row.version,
          sleep_seconds: row.sleep_seconds,
          steps: row.steps,
          weight_kg: row.weight_kg,
          fasting_seconds: row.fasting_seconds,
          water_ml: row.water_ml,
          poop_count: row.poop_count,
        },
        row.version,
      )
    }
    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const clocks = stampFieldClocks(
        parseFieldClocks(row.field_clocks_json),
        Object.keys(body),
        stamp,
      )
      const nextVersion = row.version + 1
      const res = await ctx.db.execute(
        `UPDATE health_targets SET
          version = ?, sleep_seconds = ?, steps = ?, weight_kg = ?,
          fasting_seconds = ?, water_ml = ?, poop_count = ?,
          updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ? AND version = ?`,
        [
          nextVersion,
          'sleep_seconds' in body
            ? ((body.sleep_seconds as number | null) ?? null)
            : row.sleep_seconds,
          'steps' in body ? ((body.steps as number | null) ?? null) : row.steps,
          'weight_kg' in body ? ((body.weight_kg as number | null) ?? null) : row.weight_kg,
          'fasting_seconds' in body
            ? ((body.fasting_seconds as number | null) ?? null)
            : row.fasting_seconds,
          'water_ml' in body ? ((body.water_ml as number | null) ?? null) : row.water_ml,
          'poop_count' in body ? ((body.poop_count as number | null) ?? null) : row.poop_count,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(clocks),
          LOCAL_HEALTH_TARGETS_ID,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<HealthTargetsRow>(
        'SELECT * FROM health_targets WHERE id = ?',
        [LOCAL_HEALTH_TARGETS_ID],
      ))!
      return versionedJsonResponse(
        {
          id: updated.id,
          user_id: updated.user_id,
          version: updated.version,
          sleep_seconds: updated.sleep_seconds,
          steps: updated.steps,
          weight_kg: updated.weight_kg,
          fasting_seconds: updated.fasting_seconds,
          water_ml: updated.water_ml,
          poop_count: updated.poop_count,
        },
        updated.version,
      )
    }
  }

  if (method === 'GET' && path === '/health/stats/daily') {
    const profile = await getLocalProfileRow(ctx)
    const today = todayLocalDate(profile.timezone)
    const [targets, latestWeight, latestSleep, todaySteps, todayWater, movements, fasts] =
      await Promise.all([
        ctx.db.queryOne<HealthTargetsRow>('SELECT * FROM health_targets WHERE id = ?', [
          LOCAL_HEALTH_TARGETS_ID,
        ]),
        ctx.db.queryOne<HealthWeightRow>('SELECT * FROM health_weight ORDER BY date DESC LIMIT 1'),
        ctx.db.queryOne<HealthSleepRow>('SELECT * FROM health_sleep ORDER BY date DESC LIMIT 1'),
        ctx.db.queryOne<HealthStepsRow>('SELECT * FROM health_steps WHERE date = ?', [today]),
        ctx.db.queryOne<HealthWaterRow>('SELECT * FROM health_water WHERE date = ?', [today]),
        ctx.db.query<{ date_time: string }>('SELECT date_time FROM health_poop'),
        ctx.db.query<Required<Schemas['HealthFastingDashboard']>>(
          'SELECT id, fast_start_time, fast_end_time, status, actual_duration_seconds FROM health_fasting ORDER BY fast_start_time DESC',
        ),
      ])
    const isToday = (time: string) => toLocalDateString(time, profile.timezone) === today
    const todayCount = movements.filter((row) => isToday(row.date_time)).length
    const fasting =
      fasts.find((row) => row.status === 'in_progress') ??
      fasts.find(
        (row) => isToday(row.fast_start_time) || (row.fast_end_time && isToday(row.fast_end_time)),
      )
    return jsonResponse({
      sleep: latestSleep
        ? {
            total_sleep_seconds: latestSleep.total_sleep_seconds,
            resting_heart_rate: latestSleep.resting_heart_rate,
            hrv_status: latestSleep.hrv_status,
            avg_skin_temp_deviation: latestSleep.avg_skin_temp_deviation,
          }
        : null,
      weight: latestWeight
        ? {
            weight_kg: latestWeight.weight_kg,
            bmi: latestWeight.bmi,
          }
        : null,
      steps: todaySteps ? { steps: todaySteps.steps } : null,
      water: todayWater ? { amount_ml: todayWater.amount_ml } : null,
      fasting: fasting ?? null,
      poop: todayCount > 0 ? { count: todayCount } : null,
      targets: targets
        ? {
            id: targets.id,
            user_id: targets.user_id,
            version: targets.version,
            sleep_seconds: targets.sleep_seconds,
            steps: targets.steps,
            weight_kg: targets.weight_kg,
            fasting_seconds: targets.fasting_seconds,
            water_ml: targets.water_ml,
            poop_count: targets.poop_count,
          }
        : null,
    })
  }

  // Health Weight CRUD & chart
  if (method === 'GET' && path === '/health/weight/chart') {
    const profile = await getLocalProfileRow(ctx)
    const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
    const rows = (
      await ctx.db.query<HealthWeightRow>('SELECT * FROM health_weight ORDER BY date ASC')
    ).filter((r) => !cutoff || r.date >= cutoff)
    return jsonResponse({
      bucket: 'day',
      points: rows.map((r) => ({ date: r.date, value: r.weight_kg })),
    })
  }

  if (path === '/health/weight') {
    const profile = await getLocalProfileRow(ctx)
    if (method === 'GET') {
      const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
      const rows = (
        await ctx.db.query<HealthWeightRow>('SELECT * FROM health_weight ORDER BY date DESC')
      ).filter((r) => !cutoff || r.date >= cutoff)
      const page = buildPage(
        rows,
        parseIntParam(search, 'page_number', 1),
        parseIntParam(search, 'num_records', 25),
      )
      return jsonResponse({ total: page.total, items: page.items })
    }
    if (method === 'POST') {
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const date = String(body.date ?? todayLocalDate(profile.timezone))
      const existing = await ctx.db.queryOne<{ id: string }>(
        'SELECT id FROM health_weight WHERE date = ?',
        [date],
      )
      if (existing)
        return problemResponse(409, 'conflict', 'A weight entry already exists for this day')
      const weightKg = Number(body.weight_kg)
      const id = ctx.db.newId()
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const nowIso = new Date().toISOString()
      await ctx.db.execute(
        `INSERT INTO health_weight (
          id, user_id, version, date, weight_kg, bmi, body_fat_percent,
          body_water_percent, bone_mass_kg, muscle_mass_kg, source,
          updated_at, sync_seq, field_clocks_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          LOCAL_USER_ID,
          1,
          date,
          weightKg,
          computeBmi(weightKg, profile.height),
          body.body_fat_percent != null ? Number(body.body_fat_percent) : null,
          body.body_water_percent != null ? Number(body.body_water_percent) : null,
          body.bone_mass_kg != null ? Number(body.bone_mass_kg) : null,
          body.muscle_mass_kg != null ? Number(body.muscle_mass_kg) : null,
          'manual',
          nowIso,
          seq,
          serializeFieldClocks(stampFieldClocks({}, Object.keys(body), stamp)),
        ],
      )
      const created = (await ctx.db.queryOne<HealthWeightRow>(
        'SELECT * FROM health_weight WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(created, created.version, 201)
    }
  }

  const weightSingleMatch = /^\/health\/weight\/([^/]+)$/.exec(path)
  if (weightSingleMatch) {
    const id = decodeURIComponent(weightSingleMatch[1]!)
    const row = await ctx.db.queryOne<HealthWeightRow>('SELECT * FROM health_weight WHERE id = ?', [
      id,
    ])
    if (!row) return problemResponse(404, 'not-found', 'Weight entry not found')
    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const profile = await getLocalProfileRow(ctx)
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const weightKg = 'weight_kg' in body ? Number(body.weight_kg) : row.weight_kg
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const clocks = stampFieldClocks(
        parseFieldClocks(row.field_clocks_json),
        Object.keys(body),
        stamp,
      )
      const res = await ctx.db.execute(
        `UPDATE health_weight SET
          version = ?, date = ?, weight_kg = ?, bmi = ?, body_fat_percent = ?,
          body_water_percent = ?, bone_mass_kg = ?, muscle_mass_kg = ?,
          updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ? AND version = ?`,
        [
          row.version + 1,
          typeof body.date === 'string' ? body.date : row.date,
          weightKg,
          computeBmi(weightKg, profile.height),
          'body_fat_percent' in body
            ? ((body.body_fat_percent as number | null) ?? null)
            : row.body_fat_percent,
          'body_water_percent' in body
            ? ((body.body_water_percent as number | null) ?? null)
            : row.body_water_percent,
          'bone_mass_kg' in body
            ? ((body.bone_mass_kg as number | null) ?? null)
            : row.bone_mass_kg,
          'muscle_mass_kg' in body
            ? ((body.muscle_mass_kg as number | null) ?? null)
            : row.muscle_mass_kg,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(clocks),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<HealthWeightRow>(
        'SELECT * FROM health_weight WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(updated, updated.version)
    }
    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const delRes = await ctx.db.execute(
        'DELETE FROM health_weight WHERE id = ? AND version = ?',
        [id, row.version],
      )
      if (delRes.changes !== 1) return preconditionFailedResponse()
      await ctx.db.recordTombstone('health_weight', id)
      return new Response(null, { status: 204 })
    }
  }

  // Health Sleep CRUD & chart
  if (method === 'GET' && path === '/health/sleep/chart') {
    const profile = await getLocalProfileRow(ctx)
    const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
    const rows = (
      await ctx.db.query<HealthSleepRow>('SELECT * FROM health_sleep ORDER BY date ASC')
    ).filter((r) => (!cutoff || r.date >= cutoff) && r.total_sleep_seconds !== null)
    return jsonResponse({
      bucket: 'day',
      points: rows.map((r) => ({ date: r.date, value: r.total_sleep_seconds! })),
    })
  }
  if (method === 'GET' && path === '/health/sleep/chart/resting-heart-rate') {
    const profile = await getLocalProfileRow(ctx)
    const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
    const rows = (
      await ctx.db.query<HealthSleepRow>('SELECT * FROM health_sleep ORDER BY date ASC')
    ).filter((r) => (!cutoff || r.date >= cutoff) && r.resting_heart_rate !== null)
    return jsonResponse({
      bucket: 'day',
      points: rows.map((r) => ({ date: r.date, value: r.resting_heart_rate! })),
    })
  }

  if (path === '/health/sleep') {
    const profile = await getLocalProfileRow(ctx)
    if (method === 'GET') {
      const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
      const hasRhr = search.get('has_resting_heart_rate') === 'true'
      const rows = (
        await ctx.db.query<HealthSleepRow>('SELECT * FROM health_sleep ORDER BY date DESC')
      ).filter((r) => (!cutoff || r.date >= cutoff) && (!hasRhr || r.resting_heart_rate !== null))
      const items = rows.map((r) => ({
        ...r,
        has_sleep_stages: Boolean(r.sleep_stages_json),
      }))
      const page = buildPage(
        items,
        parseIntParam(search, 'page_number', 1),
        parseIntParam(search, 'num_records', 25),
      )
      return jsonResponse({ total: page.total, items: page.items })
    }
    if (method === 'POST') {
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const date = String(body.date ?? todayLocalDate(profile.timezone))
      const existing = await ctx.db.queryOne<{ id: string }>(
        'SELECT id FROM health_sleep WHERE date = ?',
        [date],
      )
      if (existing)
        return problemResponse(409, 'conflict', 'A sleep entry already exists for this day')
      const id = ctx.db.newId()
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const nowIso = new Date().toISOString()
      await ctx.db.execute(
        `INSERT INTO health_sleep (
          id, user_id, version, date, total_sleep_seconds, deep_sleep_seconds,
          light_sleep_seconds, rem_sleep_seconds, awake_seconds, resting_heart_rate,
          avg_spo2, avg_respiration, hrv_status, avg_skin_temp_deviation, sleep_score,
          sleep_stages_json, source, updated_at, sync_seq, field_clocks_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          LOCAL_USER_ID,
          1,
          date,
          body.total_sleep_seconds != null ? Number(body.total_sleep_seconds) : null,
          body.deep_sleep_seconds != null ? Number(body.deep_sleep_seconds) : null,
          body.light_sleep_seconds != null ? Number(body.light_sleep_seconds) : null,
          body.rem_sleep_seconds != null ? Number(body.rem_sleep_seconds) : null,
          body.awake_seconds != null ? Number(body.awake_seconds) : null,
          body.resting_heart_rate != null ? Number(body.resting_heart_rate) : null,
          body.avg_spo2 != null ? Number(body.avg_spo2) : null,
          body.avg_respiration != null ? Number(body.avg_respiration) : null,
          (body.hrv_status as string | null) ?? null,
          body.avg_skin_temp_deviation != null ? Number(body.avg_skin_temp_deviation) : null,
          body.sleep_score != null ? Number(body.sleep_score) : null,
          body.sleep_stages ? JSON.stringify(body.sleep_stages) : null,
          'manual',
          nowIso,
          seq,
          serializeFieldClocks(stampFieldClocks({}, Object.keys(body), stamp)),
        ],
      )
      const created = (await ctx.db.queryOne<HealthSleepRow>(
        'SELECT * FROM health_sleep WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(
        {
          ...created,
          sleep_stages: created.sleep_stages_json ? JSON.parse(created.sleep_stages_json) : [],
        },
        created.version,
        201,
      )
    }
  }

  const sleepSingleMatch = /^\/health\/sleep\/([^/]+)$/.exec(path)
  if (sleepSingleMatch) {
    const id = decodeURIComponent(sleepSingleMatch[1]!)
    const row = await ctx.db.queryOne<HealthSleepRow>('SELECT * FROM health_sleep WHERE id = ?', [
      id,
    ])
    if (!row) return problemResponse(404, 'not-found', 'Sleep entry not found')
    if (method === 'GET') {
      return versionedJsonResponse(
        {
          ...row,
          sleep_stages: row.sleep_stages_json ? JSON.parse(row.sleep_stages_json) : [],
        },
        row.version,
      )
    }
    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const clocks = stampFieldClocks(
        parseFieldClocks(row.field_clocks_json),
        Object.keys(body),
        stamp,
      )
      const res = await ctx.db.execute(
        `UPDATE health_sleep SET
          version = ?, date = ?, total_sleep_seconds = ?, deep_sleep_seconds = ?,
          light_sleep_seconds = ?, rem_sleep_seconds = ?, awake_seconds = ?,
          resting_heart_rate = ?, avg_spo2 = ?, avg_respiration = ?, hrv_status = ?,
          avg_skin_temp_deviation = ?, sleep_score = ?, updated_at = ?, sync_seq = ?, field_clocks_json = ?
         WHERE id = ? AND version = ?`,
        [
          row.version + 1,
          typeof body.date === 'string' ? body.date : row.date,
          'total_sleep_seconds' in body
            ? ((body.total_sleep_seconds as number | null) ?? null)
            : row.total_sleep_seconds,
          'deep_sleep_seconds' in body
            ? ((body.deep_sleep_seconds as number | null) ?? null)
            : row.deep_sleep_seconds,
          'light_sleep_seconds' in body
            ? ((body.light_sleep_seconds as number | null) ?? null)
            : row.light_sleep_seconds,
          'rem_sleep_seconds' in body
            ? ((body.rem_sleep_seconds as number | null) ?? null)
            : row.rem_sleep_seconds,
          'awake_seconds' in body
            ? ((body.awake_seconds as number | null) ?? null)
            : row.awake_seconds,
          'resting_heart_rate' in body
            ? ((body.resting_heart_rate as number | null) ?? null)
            : row.resting_heart_rate,
          'avg_spo2' in body ? ((body.avg_spo2 as number | null) ?? null) : row.avg_spo2,
          'avg_respiration' in body
            ? ((body.avg_respiration as number | null) ?? null)
            : row.avg_respiration,
          'hrv_status' in body ? ((body.hrv_status as string | null) ?? null) : row.hrv_status,
          'avg_skin_temp_deviation' in body
            ? ((body.avg_skin_temp_deviation as number | null) ?? null)
            : row.avg_skin_temp_deviation,
          'sleep_score' in body ? ((body.sleep_score as number | null) ?? null) : row.sleep_score,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(clocks),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<HealthSleepRow>(
        'SELECT * FROM health_sleep WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(
        {
          ...updated,
          sleep_stages: updated.sleep_stages_json ? JSON.parse(updated.sleep_stages_json) : [],
        },
        updated.version,
      )
    }
    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const delRes = await ctx.db.execute('DELETE FROM health_sleep WHERE id = ? AND version = ?', [
        id,
        row.version,
      ])
      if (delRes.changes !== 1) return preconditionFailedResponse()
      await ctx.db.recordTombstone('health_sleep', id)
      return new Response(null, { status: 204 })
    }
  }

  // Health Steps CRUD & chart
  if (method === 'GET' && path === '/health/steps/chart') {
    const profile = await getLocalProfileRow(ctx)
    const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
    const rows = (
      await ctx.db.query<HealthStepsRow>('SELECT * FROM health_steps ORDER BY date ASC')
    ).filter((r) => !cutoff || r.date >= cutoff)
    return jsonResponse({
      bucket: 'day',
      points: rows.map((r) => ({ date: r.date, value: r.steps })),
    })
  }
  if (path === '/health/steps') {
    const profile = await getLocalProfileRow(ctx)
    if (method === 'GET') {
      const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
      const rows = (
        await ctx.db.query<HealthStepsRow>('SELECT * FROM health_steps ORDER BY date DESC')
      ).filter((r) => !cutoff || r.date >= cutoff)
      const page = buildPage(
        rows,
        parseIntParam(search, 'page_number', 1),
        parseIntParam(search, 'num_records', 25),
      )
      return jsonResponse({ total: page.total, items: page.items })
    }
    if (method === 'POST') {
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const date = String(body.date ?? todayLocalDate(profile.timezone))
      const steps = Math.round(Number(body.steps ?? 0))
      const existing = await ctx.db.queryOne<HealthStepsRow>(
        'SELECT * FROM health_steps WHERE date = ?',
        [date],
      )
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const nowIso = new Date().toISOString()
      if (existing) {
        await ctx.db.execute(
          'UPDATE health_steps SET version = ?, steps = ?, updated_at = ?, sync_seq = ?, field_clocks_json = ? WHERE id = ?',
          [
            existing.version + 1,
            steps,
            nowIso,
            seq,
            serializeFieldClocks(
              stampFieldClocks(parseFieldClocks(existing.field_clocks_json), ['steps'], stamp),
            ),
            existing.id,
          ],
        )
        const updated = (await ctx.db.queryOne<HealthStepsRow>(
          'SELECT * FROM health_steps WHERE id = ?',
          [existing.id],
        ))!
        return versionedJsonResponse(updated, updated.version)
      }
      const id = ctx.db.newId()
      await ctx.db.execute(
        `INSERT INTO health_steps (
          id, user_id, version, date, steps, source, updated_at, sync_seq, field_clocks_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          LOCAL_USER_ID,
          1,
          date,
          steps,
          'manual',
          nowIso,
          seq,
          serializeFieldClocks(stampFieldClocks({}, ['date', 'steps'], stamp)),
        ],
      )
      const created = (await ctx.db.queryOne<HealthStepsRow>(
        'SELECT * FROM health_steps WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(created, created.version, 201)
    }
  }
  const stepsSingleMatch = /^\/health\/steps\/([^/]+)$/.exec(path)
  if (stepsSingleMatch) {
    const id = decodeURIComponent(stepsSingleMatch[1]!)
    const row = await ctx.db.queryOne<HealthStepsRow>('SELECT * FROM health_steps WHERE id = ?', [
      id,
    ])
    if (!row) return problemResponse(404, 'not-found', 'Steps entry not found')
    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const res = await ctx.db.execute(
        'UPDATE health_steps SET version = ?, date = ?, steps = ?, updated_at = ?, sync_seq = ?, field_clocks_json = ? WHERE id = ? AND version = ?',
        [
          row.version + 1,
          typeof body.date === 'string' ? body.date : row.date,
          'steps' in body ? Math.round(Number(body.steps)) : row.steps,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(
            stampFieldClocks(parseFieldClocks(row.field_clocks_json), Object.keys(body), stamp),
          ),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<HealthStepsRow>(
        'SELECT * FROM health_steps WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(updated, updated.version)
    }
    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const delRes = await ctx.db.execute('DELETE FROM health_steps WHERE id = ? AND version = ?', [
        id,
        row.version,
      ])
      if (delRes.changes !== 1) return preconditionFailedResponse()
      await ctx.db.recordTombstone('health_steps', id)
      return new Response(null, { status: 204 })
    }
  }

  // Health Water CRUD & chart
  if (method === 'GET' && path === '/health/water/chart') {
    const profile = await getLocalProfileRow(ctx)
    const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
    const rows = (
      await ctx.db.query<HealthWaterRow>('SELECT * FROM health_water ORDER BY date ASC')
    ).filter((r) => !cutoff || r.date >= cutoff)
    return jsonResponse({
      bucket: 'day',
      points: rows.map((r) => ({ date: r.date, value: r.amount_ml })),
    })
  }
  if (path === '/health/water') {
    const profile = await getLocalProfileRow(ctx)
    if (method === 'GET') {
      const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(profile.timezone))
      const rows = (
        await ctx.db.query<HealthWaterRow>('SELECT * FROM health_water ORDER BY date DESC')
      ).filter((r) => !cutoff || r.date >= cutoff)
      const page = buildPage(
        rows,
        parseIntParam(search, 'page_number', 1),
        parseIntParam(search, 'num_records', 25),
      )
      return jsonResponse({ total: page.total, items: page.items })
    }
    if (method === 'POST') {
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const date = String(body.date ?? todayLocalDate(profile.timezone))
      const existing = await ctx.db.queryOne<{ id: string }>(
        'SELECT id FROM health_water WHERE date = ?',
        [date],
      )
      if (existing)
        return problemResponse(409, 'conflict', 'A water entry already exists for this day')
      const id = ctx.db.newId()
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const nowIso = new Date().toISOString()
      await ctx.db.execute(
        `INSERT INTO health_water (
          id, user_id, version, date, amount_ml, source, updated_at, sync_seq, field_clocks_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          LOCAL_USER_ID,
          1,
          date,
          Math.round(Number(body.amount_ml ?? 0)),
          'manual',
          nowIso,
          seq,
          serializeFieldClocks(stampFieldClocks({}, ['date', 'amount_ml'], stamp)),
        ],
      )
      const created = (await ctx.db.queryOne<HealthWaterRow>(
        'SELECT * FROM health_water WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(created, created.version, 201)
    }
  }
  const waterSingleMatch = /^\/health\/water\/([^/]+)$/.exec(path)
  if (waterSingleMatch) {
    const id = decodeURIComponent(waterSingleMatch[1]!)
    const row = await ctx.db.queryOne<HealthWaterRow>('SELECT * FROM health_water WHERE id = ?', [
      id,
    ])
    if (!row) return problemResponse(404, 'not-found', 'Water entry not found')
    if (method === 'PATCH') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
      const seq = await ctx.db.nextSyncSeq()
      const stamp = await ctx.db.tickHlc()
      const res = await ctx.db.execute(
        'UPDATE health_water SET version = ?, date = ?, amount_ml = ?, updated_at = ?, sync_seq = ?, field_clocks_json = ? WHERE id = ? AND version = ?',
        [
          row.version + 1,
          typeof body.date === 'string' ? body.date : row.date,
          'amount_ml' in body ? Math.round(Number(body.amount_ml)) : row.amount_ml,
          new Date().toISOString(),
          seq,
          serializeFieldClocks(
            stampFieldClocks(parseFieldClocks(row.field_clocks_json), Object.keys(body), stamp),
          ),
          id,
          row.version,
        ],
      )
      if (res.changes !== 1) return preconditionFailedResponse()
      const updated = (await ctx.db.queryOne<HealthWaterRow>(
        'SELECT * FROM health_water WHERE id = ?',
        [id],
      ))!
      return versionedJsonResponse(updated, updated.version)
    }
    if (method === 'DELETE') {
      const stale = checkIfMatch(request.headers, row.version)
      if (stale) return stale
      const delRes = await ctx.db.execute('DELETE FROM health_water WHERE id = ? AND version = ?', [
        id,
        row.version,
      ])
      if (delRes.changes !== 1) return preconditionFailedResponse()
      await ctx.db.recordTombstone('health_water', id)
      return new Response(null, { status: 204 })
    }
  }

  // Timestamped health events are filtered by the profile's local calendar day.
  if (method === 'GET' && path === '/health/fasting/active') {
    const row = await activeFast(ctx)
    return row ? versionedJsonResponse(mapHealthEvent(row), row.version) : jsonResponse(null)
  }
  if (method === 'GET' && path === '/health/fasting/stats') {
    const { timezone } = await getLocalProfileRow(ctx)
    const rows = await ctx.db.query<HealthFastingRow>('SELECT * FROM health_fasting')
    return jsonResponse(fastingStats(rows, timezone))
  }
  if (
    method === 'GET' &&
    (path === '/health/poop' || path === '/health/poop/chart' || path === '/health/fasting')
  ) {
    const { timezone } = await getLocalProfileRow(ctx)
    const cutoff = healthIntervalCutoff(search.get('interval'), todayLocalDate(timezone))
    if (path === '/health/poop/chart') {
      const rows = await ctx.db.query<{ date_time: string }>(
        'SELECT date_time FROM health_poop ORDER BY date_time ASC',
      )
      const counts = new Map<string, number>()
      for (const row of rows) {
        const date = toLocalDateString(row.date_time, timezone)
        if (!cutoff || date >= cutoff) counts.set(date, (counts.get(date) ?? 0) + 1)
      }
      return jsonResponse({
        bucket: 'day',
        points: Array.from(counts, ([date, value]) => ({ date, value })),
      })
    }
    const rows =
      path === '/health/poop'
        ? await ctx.db.query<HealthPoopRow>('SELECT * FROM health_poop ORDER BY date_time DESC')
        : await ctx.db.query<HealthFastingRow>(
            'SELECT * FROM health_fasting ORDER BY fast_start_time DESC',
          )
    const filtered = rows.filter(
      (row) =>
        !cutoff ||
        toLocalDateString('date_time' in row ? row.date_time : row.fast_start_time, timezone) >=
          cutoff,
    )
    const { total, items } = buildPage(
      filtered,
      parseIntParam(search, 'page_number', 1),
      parseIntParam(search, 'num_records', 25),
    )
    return jsonResponse({ total, items: items.map(mapHealthEvent) })
  }

  if (method === 'POST' && (path === '/health/poop' || path === '/health/fasting')) {
    const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
    const fields =
      path === '/health/poop' ? poopFields(body, null) : fastingFields(body, null, false)
    return saveHealthEvent(ctx, null, fields)
  }

  const eventMatch = /^\/health\/(poop|fasting)\/([^/]+)(\/complete)?$/.exec(path)
  if (eventMatch) {
    const table = eventMatch[1] === 'poop' ? 'health_poop' : 'health_fasting'
    const id = decodeURIComponent(eventMatch[2]!)
    const complete = Boolean(eventMatch[3])
    if (complete && (table !== 'health_fasting' || method !== 'POST')) return null
    const row = await ctx.db.queryOne<HealthEventRow>(`SELECT * FROM ${table} WHERE id = ?`, [id])
    if (!row) return problemResponse(404, 'not-found', 'Health event not found')
    if (method === 'GET') return versionedJsonResponse(mapHealthEvent(row), row.version)
    if (method !== 'PATCH' && method !== 'DELETE' && !complete) return null
    const stale = checkIfMatch(request.headers, row.version)
    if (stale) return stale
    if (method === 'DELETE') {
      const removed = await ctx.db.execute(`DELETE FROM ${table} WHERE id = ? AND version = ?`, [
        id,
        row.version,
      ])
      if (removed.changes !== 1) return preconditionFailedResponse()
      await ctx.db.recordTombstone(table, id)
      return new Response(null, { status: 204 })
    }
    if (complete && 'status' in row && row.status !== 'in_progress') {
      return problemResponse(409, 'conflict', 'Fasting session is not in progress')
    }
    const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
    const fields = 'date_time' in row ? poopFields(body, row) : fastingFields(body, row, complete)
    return saveHealthEvent(ctx, row, fields)
  }

  return null
}
