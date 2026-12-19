/**
 * Local API handlers for summaries (week/month/year/lifetime + daily), Eddington,
 * training load (CTL/ATL/TSB), personal records, power curve, heatmap, route previews,
 * explorer tiles, and footprint photos.
 *
 * Totals read only visible activities (`is_hidden = 0`): a hidden one is a duplicate import of a stored ride.
 */

import type { ActivityType } from '@/features/activities/types'
import type { Schemas } from '@/types'

import {
  ACTIVITY_TYPES_BY_SPORT,
  analyzeExplorerTiles,
  computeDailyTrainingLoads,
  computeEddingtonScore,
  computeRideLoad,
  DEFAULT_RESTING_HEART_RATE,
  EXPLORER_ZOOM,
  parseTimestampMs,
  POWER_BEST_DURATIONS_SECONDS,
  PRODUCT_ACTIVITY_TYPES,
  simplifyGpsTrack,
  type GpsTrack,
  ROUTE_PREVIEW_MAX_POINTS,
  resolveMaxHeartRate,
  roundHalfEven,
  resolveRideWallTime,
  RESTING_HEART_RATE_LOOKBACK_DAYS,
  toLocalDateTimeString,
  TRAINING_LOAD_WARMUP_DAYS,
  wallClockOffsetMs,
} from '../compute/metrics'
import { MemoryLocalSqlDriver, type SqlRow } from '../db/driver'
import { imageDimensions } from '../parsers/imageDimensions'
import type { ActivityRow } from './activities'
import { performanceWindow, trainingLoadWindow } from './dateWindows'
import {
  addDaysIsoDate,
  asUploadedFile,
  cleanupUnreferencedMediaFile,
  jsonResponse,
  type LocalEngineContext,
  parseIntParam,
  problemResponse,
  readFormData,
  resolveLocalMediaUrl,
  startOfWeekIso,
  todayLocalDate,
  weekDayIndex,
} from './httpHelpers'
import { getLocalProfileRow } from './profile'

const HEATMAP_READ_BATCH_SIZE = 25

interface SummaryMetrics {
  total_distance: number
  total_duration: number
  total_elevation_gain: number
  total_calories: number
  activity_count: number
}

function emptyMetrics(): SummaryMetrics {
  return {
    total_distance: 0,
    total_duration: 0,
    total_elevation_gain: 0,
    total_calories: 0,
    activity_count: 0,
  }
}

type SummaryRow = Pick<
  ActivityRow,
  'local_date' | 'activity_type' | 'distance' | 'total_timer_time' | 'elevation_gain' | 'calories'
>

function accumulateMetrics(acc: SummaryMetrics, row: SummaryRow): void {
  acc.total_distance += Number(row.distance ?? 0)
  acc.total_duration += Number(row.total_timer_time ?? 0)
  acc.total_elevation_gain += Number(row.elevation_gain ?? 0)
  acc.total_calories += Number(row.calories ?? 0)
  acc.activity_count += 1
}

function buildTypeBreakdown(
  rows: readonly SummaryRow[],
): Array<SummaryMetrics & { activity_type: string }> {
  const byType = new Map<string, SummaryMetrics>()
  for (const row of rows) {
    let bucket = byType.get(row.activity_type)
    if (!bucket) {
      bucket = emptyMetrics()
      byType.set(row.activity_type, bucket)
    }
    accumulateMetrics(bucket, row)
  }
  return Array.from(byType.entries())
    .map(([activity_type, metrics]) => ({ activity_type, ...metrics }))
    .sort(
      (a, b) =>
        b.activity_count - a.activity_count || a.activity_type.localeCompare(b.activity_type),
    )
}

/** Limit SQLite results before pagination or aggregation, using the server's cycling default. */
function activityTypeSql(typeParam: string | null, sport: string | null = null) {
  const values = typeParam
    ? [typeParam]
    : sport
      ? [
          ...(Object.hasOwn(ACTIVITY_TYPES_BY_SPORT, sport)
            ? ACTIVITY_TYPES_BY_SPORT[sport]!
            : ['']),
        ]
      : [...PRODUCT_ACTIVITY_TYPES]
  return { clause: 'activity_type IN (' + values.map(() => '?').join(', ') + ')', values }
}

function filterByActivityType<T extends Pick<ActivityRow, 'activity_type'>>(
  rows: readonly T[],
  typeParam: string | null,
): T[] {
  if (typeParam) {
    return rows.filter((r) => r.activity_type === typeParam)
  }
  return rows.filter((r) => PRODUCT_ACTIVITY_TYPES.has(r.activity_type as ActivityType))
}

function filterByLocalDateWindow<T extends Pick<ActivityRow, 'local_date'>>(
  rows: readonly T[],
  startDate: string | null,
  endDate: string | null,
): T[] {
  return rows.filter((r) => {
    if (startDate && r.local_date < startDate) return false
    if (endDate && r.local_date > endDate) return false
    return true
  })
}

type HeatmapRow = Pick<
  ActivityRow,
  | Exclude<keyof Schemas['HeatmapActivityTrack'], 'points' | 'breaks' | 'hidden_fields'>
  | 'privacy_json'
>

type TrainingRide = Pick<
  ActivityRow,
  | 'id'
  | 'name'
  | 'activity_type'
  | 'local_date'
  | 'total_timer_time'
  | 'normalized_power'
  | 'average_hr'
>

type PhotoRide = Pick<ActivityRow, 'id' | 'activity_type' | 'start_time' | 'timezone'> & {
  end_time: string
}

async function photoRides(ctx: LocalEngineContext): Promise<PhotoRide[]> {
  const rows = await ctx.db.query<PhotoRide>(
    `SELECT id, activity_type, start_time, end_time, timezone FROM activities
     WHERE is_hidden = ? AND end_time IS NOT NULL ORDER BY start_time DESC`,
    [0],
  )
  return filterByActivityType(rows, null)
}

function rideWindow(ride: PhotoRide): Schemas['RideWindow'] & { timezone?: string } {
  const startLocal = toLocalDateTimeString(ride.start_time, ride.timezone)
  const endLocal = toLocalDateTimeString(ride.end_time, ride.timezone)
  const start = parseTimestampMs(ride.start_time)
  const end = parseTimestampMs(ride.end_time)
  // The photo picker needs the zone only when the endpoint clocks have different offsets.
  const offsetChanged =
    start !== null &&
    end !== null &&
    wallClockOffsetMs(startLocal, start) !== wallClockOffsetMs(endLocal, end)
  return {
    start_time: ride.start_time,
    end_time: ride.end_time,
    start_local: startLocal,
    end_local: endLocal,
    ...(offsetChanged ? { timezone: ride.timezone } : {}),
  }
}

/** Resolve the capture instant without ever applying the device's current timezone. */
function matchPhoto(
  rides: readonly PhotoRide[],
  takenLocal: string | null | undefined,
  offset: string | null | undefined,
): { activityId: string | null; takenAt: string | null } {
  const wallMs = parseTimestampMs(takenLocal)
  if (wallMs === null) return { activityId: null, takenAt: null }
  const instant = offset ? parseTimestampMs(`${takenLocal}${offset}`) : null
  const takenAt = instant === null ? null : new Date(instant).toISOString()
  for (const ride of rides) {
    const start = parseTimestampMs(ride.start_time)
    const end = parseTimestampMs(ride.end_time)
    if (start === null || end === null) continue
    if (instant !== null) {
      if (start <= instant && instant <= end) return { activityId: ride.id, takenAt }
      continue
    }
    const candidate = resolveRideWallTime(wallMs, start, end, ride.timezone)
    if (candidate !== null) return { activityId: ride.id, takenAt: candidate }
  }
  return { activityId: null, takenAt }
}

interface FootprintPhotoRow extends SqlRow {
  id: string
  activity_id: string | null
  content_hash: string
  source_hash: string | null
  mime_type: string
  file_path: string
  latitude: number
  longitude: number
  taken_at: string | null
  taken_local: string | null
  width: number | null
  height: number | null
  created_at: string
}

/** Handles summary, training, power-curve, heatmap, explorer, and footprint photo endpoints. */
export async function handleAnalyticsRoutes(
  ctx: LocalEngineContext,
  method: string,
  path: string,
  search: URLSearchParams,
  request: Request,
): Promise<Response | null> {
  // Summaries: week / month / year / lifetime
  if (method === 'GET' && path === '/activities/summaries') {
    const profile = await getLocalProfileRow(ctx)
    const period = search.get('period') || 'week'
    const typeParam = search.get('type')
    const anchor = search.get('date') || todayLocalDate(profile.timezone)
    async function summaryRows(range?: { start: string; endExcl: string }) {
      const rows = await ctx.db.query<SummaryRow>(
        `SELECT local_date, activity_type, distance, total_timer_time, elevation_gain, calories
         FROM activities WHERE is_hidden = ?${range ? ' AND local_date >= ? AND local_date < ?' : ''}`,
        range ? [0, range.start, range.endExcl] : [0],
      )
      return filterByActivityType(rows, typeParam)
    }

    if (period === 'week') {
      const firstIdx = weekDayIndex(profile.first_day_of_week)
      const start = startOfWeekIso(anchor, profile.first_day_of_week)
      const endExcl = addDaysIsoDate(start, 7)
      const inRange = await summaryRows({ start, endExcl })
      const overall = emptyMetrics()
      const byDow = new Map<number, SummaryMetrics>()
      for (const row of inRange) {
        const d = new Date(`${row.local_date}T00:00:00Z`)
        const dow = (d.getUTCDay() + 6) % 7
        let bucket = byDow.get(dow)
        if (!bucket) {
          bucket = emptyMetrics()
          byDow.set(dow, bucket)
        }
        accumulateMetrics(bucket, row)
        accumulateMetrics(overall, row)
      }
      const breakdown = []
      for (let offset = 0; offset < 7; offset += 1) {
        const dayIndex = (firstIdx + offset) % 7
        breakdown.push({ day_of_week: dayIndex, ...(byDow.get(dayIndex) ?? emptyMetrics()) })
      }
      return jsonResponse({
        ...overall,
        breakdown,
        type_breakdown: buildTypeBreakdown(inRange),
      })
    }

    if (period === 'month') {
      const start = `${anchor.slice(0, 7)}-01`
      const startDateObj = new Date(`${start}T00:00:00Z`)
      const endDateObj = new Date(startDateObj)
      endDateObj.setUTCMonth(endDateObj.getUTCMonth() + 1)
      const endExcl = endDateObj.toISOString().slice(0, 10)

      const firstIdx = weekDayIndex(profile.first_day_of_week)
      const leadingDays = (((startDateObj.getUTCDay() + 6) % 7) - firstIdx + 7) % 7
      const inRange = await summaryRows({ start, endExcl })
      const overall = emptyMetrics()
      const byWeek = new Map<number, SummaryMetrics>()
      for (const row of inRange) {
        const dom = Number.parseInt(row.local_date.slice(8, 10), 10) || 1
        const weekNum = Math.floor((dom + leadingDays - 1) / 7) + 1
        let bucket = byWeek.get(weekNum)
        if (!bucket) {
          bucket = emptyMetrics()
          byWeek.set(weekNum, bucket)
        }
        accumulateMetrics(bucket, row)
        accumulateMetrics(overall, row)
      }
      const breakdown = Array.from(byWeek.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([week_number, m]) => ({ week_number, ...m }))
      return jsonResponse({
        ...overall,
        breakdown,
        type_breakdown: buildTypeBreakdown(inRange),
      })
    }

    if (period === 'year') {
      const year = parseIntParam(search, 'year', Number.parseInt(anchor.slice(0, 4), 10) || 2026)
      const start = `${String(year).padStart(4, '0')}-01-01`
      const endExcl = `${String(year + 1).padStart(4, '0')}-01-01`
      const inRange = await summaryRows({ start, endExcl })
      const overall = emptyMetrics()
      const byMonth = new Map<number, SummaryMetrics>()
      const byDay = new Map<string, SummaryMetrics>()
      for (const row of inRange) {
        const m = Number.parseInt(row.local_date.slice(5, 7), 10) || 1
        let mb = byMonth.get(m)
        if (!mb) {
          mb = emptyMetrics()
          byMonth.set(m, mb)
        }
        accumulateMetrics(mb, row)
        let db = byDay.get(row.local_date)
        if (!db) {
          db = emptyMetrics()
          byDay.set(row.local_date, db)
        }
        accumulateMetrics(db, row)
        accumulateMetrics(overall, row)
      }
      const breakdown = []
      for (let m = 1; m <= 12; m += 1) {
        breakdown.push({ month_number: m, ...(byMonth.get(m) ?? emptyMetrics()) })
      }
      const daily = Array.from(byDay.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, metrics]) => ({ date, ...metrics }))
      return jsonResponse({
        ...overall,
        breakdown,
        daily,
        type_breakdown: buildTypeBreakdown(inRange),
      })
    }

    // lifetime
    const allRows = await summaryRows()
    const overall = emptyMetrics()
    const byYear = new Map<number, SummaryMetrics>()
    for (const row of allRows) {
      const y = Number.parseInt(row.local_date.slice(0, 4), 10)
      if (!Number.isFinite(y)) continue
      let yb = byYear.get(y)
      if (!yb) {
        yb = emptyMetrics()
        byYear.set(y, yb)
      }
      accumulateMetrics(yb, row)
      accumulateMetrics(overall, row)
    }
    const breakdown = Array.from(byYear.entries())
      .sort((a, b) => b[0] - a[0])
      .map(([year_number, m]) => ({ year_number, ...m }))
    return jsonResponse({
      ...overall,
      breakdown,
      type_breakdown: buildTypeBreakdown(allRows),
    })
  }

  // Eddington
  if (method === 'GET' && path === '/activities/summaries/eddington') {
    const typeParam = search.get('type')
    const rows = filterByActivityType(
      await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = ?', [0]),
      typeParam,
    )
    const dailyTotals = new Map<string, number>()
    for (const row of rows) {
      dailyTotals.set(
        row.local_date,
        (dailyTotals.get(row.local_date) ?? 0) + Number(row.distance ?? 0),
      )
    }
    const dayMeters = Array.from(dailyTotals.values())
    return jsonResponse({
      ride_days: dayMeters.length,
      km: computeEddingtonScore(dayMeters, 'km'),
      mi: computeEddingtonScore(dayMeters, 'mi'),
    })
  }

  if (method === 'GET' && path === '/activities/summaries/performance') {
    const window = performanceWindow(search)
    if (window instanceof Response) return window
    const { clause, values } = activityTypeSql(search.get('type'))
    // The browser preview has no SQL window functions. Native SQLite ranks the same filtered rows.
    const ranks =
      ctx.db.driver instanceof MemoryLocalSqlDriver
        ? ''
        : `,
              ROW_NUMBER() OVER (ORDER BY distance DESC, start_time, id) AS position,
              MAX(average_speed) OVER () AS best_speed, MAX(elevation_gain) OVER () AS best_gain,
              MAX(COALESCE(total_timer_time, total_elapsed_time)) OVER () AS best_time`
    type Row = Schemas['SummaryPerformanceRide'] & {
      position: number
      best_speed: number | null
      best_gain: number | null
      best_time: number | null
    }
    const rows = await ctx.db.query<Row>(
      `SELECT id, name, start_time, timezone, distance, total_elapsed_time,
              total_timer_time, elevation_gain, average_speed, average_hr, max_hr,
              average_power, max_power, average_cad, max_cad${ranks}
       FROM activities WHERE is_hidden = ? AND local_date >= ? AND local_date <= ? AND ${clause}
       ORDER BY start_time ASC, id ASC`,
      [0, window.startDate, window.endDate, ...values],
    )
    if (!ranks || !rows.length) return jsonResponse({ rides: rows })
    const distance: string[] = []
    const ranking: Schemas['SummaryRanking'] = {
      distance,
      fastest: null,
      climbiest: null,
      longest_time: null,
    }
    const rides = rows.map(({ position, best_speed, best_gain, best_time, ...ride }) => {
      if (position <= 6) distance[position - 1] = ride.id
      if (best_speed && best_speed > 0 && ride.average_speed === best_speed)
        ranking.fastest ??= ride.id
      if (best_gain && best_gain > 0 && ride.elevation_gain === best_gain)
        ranking.climbiest ??= ride.id
      if (
        best_time &&
        best_time > 0 &&
        (ride.total_timer_time ?? ride.total_elapsed_time) === best_time
      )
        ranking.longest_time ??= ride.id
      return ride
    })
    return jsonResponse({ rides, ranking } satisfies Schemas['SummaryPerformanceResponse'])
  }

  // Training load (CTL / ATL / TSB)
  if (method === 'GET' && path === '/activities/summaries/training-load') {
    const profile = await getLocalProfileRow(ctx)
    const today = todayLocalDate(profile.timezone)
    const window = trainingLoadWindow(search, today)
    if (window instanceof Response) return window
    const { startDate, endDate } = window
    const maxHr = resolveMaxHeartRate(profile.max_hr, profile.birthdate, profile.timezone, today)
    const warmupStart = addDaysIsoDate(startDate, -TRAINING_LOAD_WARMUP_DAYS)
    const rhrLookback = addDaysIsoDate(today, 1 - RESTING_HEART_RATE_LOOKBACK_DAYS)

    const sleepRows = await ctx.db.query<{ date: string; resting_heart_rate: number | null }>(
      'SELECT date, resting_heart_rate FROM health_sleep WHERE date >= ? AND date <= ? ORDER BY date DESC',
      [rhrLookback, today],
    )
    const measuredRhr =
      sleepRows.find((s) => s.resting_heart_rate !== null)?.resting_heart_rate ?? null
    const restingHr = measuredRhr ?? DEFAULT_RESTING_HEART_RATE

    const rows = filterByActivityType(
      await ctx.db.query<TrainingRide>(
        `SELECT id, name, activity_type, local_date, total_timer_time, normalized_power, average_hr
         FROM activities WHERE is_hidden = ? AND local_date >= ? AND local_date <= ?
         ORDER BY start_time ASC`,
        [0, warmupStart, endDate],
      ),
      null,
    )

    const loadsByDate = new Map<string, number>()
    const rides: Array<Record<string, unknown>> = []
    let withoutLoad = 0

    for (const row of rows) {
      const timerSeconds = Number(row.total_timer_time ?? 0)
      const computed = computeRideLoad(
        {
          timerSeconds,
          normalizedPower: row.normalized_power,
          averageHr: row.average_hr,
        },
        {
          ftp: profile.ftp,
          maxHr,
          restingHr,
        },
      )
      if (!computed) {
        if (row.local_date >= startDate) withoutLoad += 1
        continue
      }
      loadsByDate.set(row.local_date, (loadsByDate.get(row.local_date) ?? 0) + computed.load)
      if (row.local_date >= startDate) {
        rides.push({
          activity_id: row.id,
          name: row.name,
          date: row.local_date,
          load: roundHalfEven(computed.load * 10) / 10,
          intensity_factor: computed.intensityFactor,
          source: computed.source,
        })
      }
    }

    return jsonResponse({
      start_date: startDate,
      end_date: endDate,
      ftp_watts: profile.ftp,
      max_heart_rate_bpm: maxHr,
      max_heart_rate_estimated: !profile.max_hr && maxHr !== null,
      resting_heart_rate_bpm: restingHr,
      has_measured_resting_heart_rate: measuredRhr !== null,
      rides_without_load: withoutLoad,
      days: computeDailyTrainingLoads(loadsByDate, startDate, endDate),
      rides,
    })
  }

  // Personal records
  if (method === 'GET' && path === '/activities/summaries/personal-records') {
    const rows = filterByActivityType(
      await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = ?', [0]),
      null,
    )
    const pickBest = (
      selector: (row: ActivityRow) => number,
    ): { activity_id: string; name: string; date: string; value: number } | null => {
      let bestRow: ActivityRow | null = null
      let bestVal = 0
      for (const row of rows) {
        const val = selector(row)
        if (val > bestVal) {
          bestVal = val
          bestRow = row
        }
      }
      if (!bestRow) return null
      return {
        activity_id: bestRow.id,
        name: bestRow.name,
        date: bestRow.local_date,
        value: bestVal,
      }
    }
    return jsonResponse({
      longest_distance: pickBest((r) => Number(r.distance ?? 0)),
      most_elevation_gain: pickBest((r) => Number(r.elevation_gain ?? 0)),
      longest_moving_time: pickBest((r) => Number(r.total_timer_time ?? 0)),
    })
  }

  // Global power curve across date window
  if (method === 'GET' && path === '/activities/power-curve') {
    const startDate = search.get('start_date')
    const endDate = search.get('end_date')
    const rows = filterByLocalDateWindow(
      filterByActivityType(
        await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = ?', [0]),
        null,
      ),
      startDate,
      endDate,
    )
    const byId = new Map(rows.map((r) => [r.id, r]))
    const bestRows = await ctx.db.query<{
      activity_id: string
      duration_seconds: number
      watts: number
    }>('SELECT activity_id, duration_seconds, watts FROM activity_power_bests')

    const ridesWithPower = new Set<string>()
    const bestByDuration = new Map<
      number,
      { watts: number; activity_id: string; name: string; date: string }
    >()

    for (const br of bestRows) {
      const act = byId.get(br.activity_id)
      if (!act) continue
      ridesWithPower.add(act.id)
      const current = bestByDuration.get(br.duration_seconds)
      if (!current || br.watts > current.watts) {
        bestByDuration.set(br.duration_seconds, {
          watts: br.watts,
          activity_id: act.id,
          name: act.name,
          date: act.local_date,
        })
      }
    }

    const points = POWER_BEST_DURATIONS_SECONDS.filter((d) => bestByDuration.has(d)).map((d) => {
      const b = bestByDuration.get(d)!
      return {
        duration_seconds: d,
        watts: b.watts,
        activity_id: b.activity_id,
        name: b.name,
        date: b.date,
      }
    })
    return jsonResponse({ rides_with_power: ridesWithPower.size, points })
  }

  // Route preview for card map thumbnail
  const previewMatch = /^\/activities\/heatmap\/previews\/([^/]+)$/.exec(path)
  if (method === 'GET' && previewMatch) {
    const id = decodeURIComponent(previewMatch[1]!)
    const row = await ctx.db.queryOne<Pick<ActivityRow, 'has_gps' | 'route_preview_json'>>(
      'SELECT has_gps, route_preview_json FROM activities WHERE id = ?',
      [id],
    )
    if (!row) return problemResponse(404, 'not-found', 'Activity not found')
    if (row.has_gps) {
      // Legacy previews were flat arrays with lines interpolated through stops. Rebuild those from GPS.
      if (row.route_preview_json?.startsWith('{')) {
        const cached = JSON.parse(row.route_preview_json) as GpsTrack
        return jsonResponse({ id, points: cached.points, breaks: cached.breaks })
      }
      const track = await ctx.db.readActivityGpsTrack(id)
      if (track && track.points.length > 1)
        return jsonResponse({ id, ...simplifyGpsTrack(track, ROUTE_PREVIEW_MAX_POINTS) })
    }
    return jsonResponse({ id, points: [], breaks: [] })
  }

  // Explorer tiles (zoom 14)
  if (method === 'GET' && path === '/activities/heatmap/explorer') {
    const startDate = search.get('start_date')
    const endDate = search.get('end_date')
    const typeParam = search.get('type')
    const rows = filterByLocalDateWindow(
      filterByActivityType(
        await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = ?', [0]),
        typeParam,
      ),
      startDate,
      endDate,
    )
    const allowedIds = new Set(rows.map((r) => r.id))
    const tileRows = await ctx.db.query<{ activity_id: string; tile_x: number; tile_y: number }>(
      'SELECT activity_id, tile_x, tile_y FROM explorer_tiles',
    )
    const matchedTiles: Array<[number, number]> = []
    const ridesWithTiles = new Set<string>()
    for (const tr of tileRows) {
      if (!allowedIds.has(tr.activity_id)) continue
      ridesWithTiles.add(tr.activity_id)
      matchedTiles.push([tr.tile_x, tr.tile_y])
    }
    const analysis = analyzeExplorerTiles(matchedTiles)
    return jsonResponse({
      zoom: EXPLORER_ZOOM,
      rides: ridesWithTiles.size,
      tile_count: analysis.tiles.length,
      cluster_size: analysis.clusterTiles.length,
      square_size: analysis.square?.size ?? 0,
      square: analysis.square,
      tiles: analysis.tiles,
      cluster_tiles: analysis.clusterTiles,
      truncated: false,
    })
  }

  // Footprint photos ride windows
  if (method === 'GET' && path === '/activities/heatmap/photos/ride-windows') {
    const startDate = search.get('start_date')
    const endDate = search.get('end_date')
    const rides = await photoRides(ctx)
    const windows = rides
      .map(rideWindow)
      .filter(
        (window) =>
          (!startDate || window.end_local.slice(0, 10) >= startDate) &&
          (!endDate || window.start_local.slice(0, 10) <= endDate),
      )
    return jsonResponse({ windows })
  }

  // Footprint photos list & upload
  if (path === '/activities/heatmap/photos') {
    if (method === 'GET') {
      const startDate = search.get('start_date')
      const endDate = search.get('end_date')
      const offset = Number(search.get('offset') ?? 0)
      if (!Number.isInteger(offset) || offset < 0)
        return problemResponse(422, 'invalid-input', 'Invalid photo offset')
      const limit = 5000
      const columns = 'id, latitude, longitude, taken_at, taken_local, activity_id, width, height'
      const conditions: string[] = []
      const args: string[] = []
      if (startDate) {
        conditions.push('COALESCE(taken_local, taken_at) >= ?')
        args.push(startDate)
      }
      if (endDate) {
        conditions.push('COALESCE(taken_local, taken_at) < ?')
        args.push(addDaysIsoDate(endDate, 1))
      }
      const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : ''
      const rows = await ctx.db.query<
        Pick<
          FootprintPhotoRow,
          | 'id'
          | 'latitude'
          | 'longitude'
          | 'taken_at'
          | 'taken_local'
          | 'activity_id'
          | 'width'
          | 'height'
        >
      >(
        `SELECT ${columns} FROM footprint_photos${where}
         ORDER BY taken_local DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`,
        [...args, limit + 1, offset],
      )
      const page = rows.slice(0, limit)
      const ids = [...new Set(page.flatMap((p) => (p.activity_id ? [p.activity_id] : [])))]
      const names = new Map<string, string>()
      for (let start = 0; start < ids.length; start += 500) {
        const batch = ids.slice(start, start + 500)
        const activities = await ctx.db.query<{ id: string; name: string }>(
          `SELECT id, name FROM activities WHERE id IN (${batch.map(() => '?').join(', ')})`,
          batch,
        )
        for (const row of activities) names.set(row.id, row.name)
      }
      const photos = page.map((p) => {
        // Resolve only visible images. A list can outlive the bounded blob URL cache.
        const url = `/activities/heatmap/photos/${encodeURIComponent(p.id)}/url`
        return {
          ...p,
          activity_name: p.activity_id ? (names.get(p.activity_id) ?? null) : null,
          url,
          thumb_url: url,
        }
      })
      const truncated = rows.length > limit
      return jsonResponse({ photos, truncated, next_offset: truncated ? offset + limit : null })
    }

    if (method === 'POST') {
      const form = await readFormData(request)
      const files = form
        .getAll('files')
        .map((entry) => asUploadedFile(entry))
        .filter((f): f is NonNullable<typeof f> => f !== null)
      const metaRaw = form.get('metadata')
      const metas: Array<{
        latitude: number
        longitude: number
        taken_local?: string | null
        offset?: string | null
        source_hash?: string | null
      }> = typeof metaRaw === 'string' ? JSON.parse(metaRaw) : []

      let imported = 0
      let duplicates = 0
      const failed: Array<{ index: number; reason: string }> = []
      const nowIso = new Date().toISOString()
      let rides: PhotoRide[] | undefined

      for (let i = 0; i < files.length; i += 1) {
        const file = files[i]!
        const meta = metas[i]
        if (!meta || !Number.isFinite(meta.latitude) || !Number.isFinite(meta.longitude)) {
          failed.push({ index: i, reason: 'invalid_metadata' })
          continue
        }
        const existingSource = () =>
          meta.source_hash &&
          ctx.db.queryOne('SELECT id FROM footprint_photos WHERE source_hash = ?', [
            meta.source_hash,
          ])
        if (await existingSource()) {
          duplicates += 1
          continue
        }
        rides ??= await photoRides(ctx)
        const { activityId, takenAt } = matchPhoto(rides, meta.taken_local, meta.offset)
        const bytes = new Uint8Array(await file.arrayBuffer())
        const { width, height } = imageDimensions(bytes)
        const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
        const stored = await ctx.db.writeMediaFile(bytes, ext)
        try {
          const existing = await ctx.db.queryOne(
            'SELECT id FROM footprint_photos WHERE content_hash = ?',
            [stored.hash],
          )
          if (existing || (await existingSource())) {
            duplicates += 1
            await cleanupUnreferencedMediaFile(ctx, stored.path)
            continue
          }
          const seq = await ctx.db.nextSyncSeq()
          await ctx.db.execute(
            `INSERT INTO footprint_photos (
              id, activity_id, content_hash, source_hash, mime_type, file_path,
              latitude, longitude, taken_at, taken_local, width, height,
              created_at, updated_at, sync_seq
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              ctx.db.newId(),
              activityId,
              stored.hash,
              meta.source_hash ?? null,
              file.type || 'image/jpeg',
              stored.path,
              meta.latitude,
              meta.longitude,
              takenAt,
              meta.taken_local ?? null,
              width,
              height,
              nowIso,
              nowIso,
              seq,
            ],
          )
        } catch (error) {
          await cleanupUnreferencedMediaFile(ctx, stored.path)
          throw error
        }
        imported += 1
      }
      return jsonResponse({ imported, duplicates, failed }, 201)
    }
  }

  const source = /^\/activities\/heatmap\/photos\/([^/]+)\/url$/.exec(path)
  if (method === 'GET' && source) {
    const photo = await ctx.db.queryOne<Pick<FootprintPhotoRow, 'file_path' | 'mime_type'>>(
      'SELECT file_path, mime_type FROM footprint_photos WHERE id = ?',
      [decodeURIComponent(source[1]!)],
    )
    if (!photo) return problemResponse(404, 'not-found', 'Photo not found')
    const url = await resolveLocalMediaUrl(ctx, photo.file_path, photo.mime_type)
    return url ? jsonResponse({ url }) : problemResponse(404, 'not-found', 'Photo file not found')
  }

  const photoDeleteMatch = /^\/activities\/heatmap\/photos\/([^/]+)$/.exec(path)
  if (method === 'DELETE' && photoDeleteMatch) {
    const photoId = decodeURIComponent(photoDeleteMatch[1]!)
    const existingPhoto = await ctx.db.queryOne<{ file_path: string }>(
      'SELECT file_path FROM footprint_photos WHERE id = ?',
      [photoId],
    )
    await ctx.db.execute('DELETE FROM footprint_photos WHERE id = ?', [photoId])
    await ctx.db.recordTombstone('footprint_photo', photoId)
    await cleanupUnreferencedMediaFile(ctx, existingPhoto?.file_path)
    return new Response(null, { status: 204 })
  }

  // Heatmap tracks
  if (method === 'GET' && path === '/activities/heatmap') {
    const startDate = search.get('start_date')
    const endDate = search.get('end_date')
    const typeParam = search.get('type')
    const sportParam = search.get('sport')
    const limit = Number(search.get('limit') ?? 500)
    const offset = Number(search.get('offset') ?? 0)
    const compareDistance = search.has('compare_distance')
      ? Number(search.get('compare_distance'))
      : null
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 500 ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      (compareDistance !== null && (!Number.isFinite(compareDistance) || compareDistance <= 0))
    ) {
      return problemResponse(422, 'invalid-input', 'Invalid heatmap range')
    }
    const maxPtsParam = search.get('max_points_per_track')
    const maxPoints = maxPtsParam === null ? null : Number(maxPtsParam)
    if (maxPoints !== null && (!Number.isInteger(maxPoints) || maxPoints < 20 || maxPoints > 600)) {
      return problemResponse(
        422,
        'invalid-input',
        'max_points_per_track must be an integer from 20 to 600',
      )
    }

    const { clause, values } = activityTypeSql(typeParam, sportParam)
    const conditions = ['has_gps = ?', 'is_hidden = ?', clause]
    const args: (string | number)[] = [1, 0, ...values]
    if (startDate) {
      conditions.push('local_date >= ?')
      args.push(startDate)
    }
    if (endDate) {
      conditions.push('local_date <= ?')
      args.push(endDate)
    }
    if (compareDistance !== null) {
      // Unknown distances are stored as zero. They can still share a measured section.
      conditions.push('distance <= ? AND (distance <= ? OR distance >= ?)')
      args.push(compareDistance / 0.3, 0, compareDistance * 0.3)
    }
    const rows = await ctx.db.query<HeatmapRow>(
      `SELECT id, name, activity_type, start_time, timezone, distance,
              elevation_gain, total_timer_time, average_speed, average_hr, average_power, privacy_json
       FROM activities WHERE ${conditions.join(' AND ')}
       ORDER BY start_time DESC, id DESC LIMIT ? OFFSET ?`,
      [...args, limit + 1, offset],
    )
    const truncated = rows.length > limit
    const selected = rows.slice(0, limit)

    const tracks: Array<Record<string, unknown>> = []
    let totalDistance = 0
    let totalElevationGain = 0
    let totalDuration = 0
    let totalPoints = 0

    for (let from = 0; from < selected.length; from += HEATMAP_READ_BATCH_SIZE) {
      const batch = selected.slice(from, from + HEATMAP_READ_BATCH_SIZE)
      const coordinates = await Promise.all(batch.map((row) => ctx.db.readActivityGpsTrack(row.id)))
      for (const [index, row] of batch.entries()) {
        const recorded = coordinates[index]
        if (!recorded || recorded.points.length < 2) continue
        const { points, breaks } =
          maxPoints === null ? recorded : simplifyGpsTrack(recorded, maxPoints)
        const { privacy_json, ...track } = row
        const flags = JSON.parse(privacy_json || '{}') as Record<string, boolean>
        tracks.push({
          ...track,
          points,
          breaks,
          hidden_fields: Object.keys(flags).filter((k) => k.startsWith('hide_') && flags[k]),
        })
        totalDistance += Number(row.distance ?? 0)
        totalElevationGain += Number(row.elevation_gain ?? 0)
        totalDuration += Number(row.total_timer_time ?? 0)
        totalPoints += points.length
      }
    }

    return jsonResponse({
      tracks,
      total_activities: tracks.length,
      total_distance: totalDistance,
      total_elevation_gain: totalElevationGain,
      total_duration: totalDuration,
      total_points: totalPoints,
      next_offset: truncated ? offset + limit : null,
      truncated,
    })
  }

  return null
}
