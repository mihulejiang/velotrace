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
  analyzeExplorerTiles,
  computeDailyTrainingLoads,
  computeEddingtonScore,
  computeRideLoad,
  DEFAULT_RESTING_HEART_RATE,
  EXPLORER_ZOOM,
  formatUtcSecond,
  parseTimestampMs,
  POWER_BEST_DURATIONS_SECONDS,
  PRODUCT_ACTIVITY_TYPES,
  resampleTrackByDistance,
  resolveMaxHeartRate,
  sportOfActivityType,
  toLocalDateTimeString,
  TRAINING_LOAD_WARMUP_DAYS,
} from '../compute/metrics'
import type { SqlRow } from '../db/driver'
import { imageDimensions } from '../parsers/imageDimensions'
import type { ActivityRow } from './activities'
import { trainingLoadWindow } from './dateWindows'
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

function accumulateMetrics(acc: SummaryMetrics, row: ActivityRow): void {
  acc.total_distance += Number(row.distance ?? 0)
  acc.total_duration += Number(row.total_timer_time ?? 0)
  acc.total_elevation_gain += Number(row.elevation_gain ?? 0)
  acc.total_calories += Number(row.calories ?? 0)
  acc.activity_count += 1
}

function buildTypeBreakdown(
  rows: readonly ActivityRow[],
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
  endExclusive = false,
): T[] {
  return rows.filter((r) => {
    if (startDate && r.local_date < startDate) return false
    if (endDate) {
      if (endExclusive ? r.local_date >= endDate : r.local_date > endDate) return false
    }
    return true
  })
}

type HeatmapRow = Pick<
  ActivityRow,
  Exclude<keyof Schemas['HeatmapActivityTrack'], 'points'> | 'local_date'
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

function rideWindow(ride: PhotoRide): Schemas['RideWindow'] {
  return {
    start_time: ride.start_time,
    end_time: ride.end_time,
    start_local: toLocalDateTimeString(ride.start_time, ride.timezone),
    end_local: toLocalDateTimeString(ride.end_time, ride.timezone),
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
  // Only wall-clock matches need the backend's 15-hour timezone search window.
  const center = instant ?? wallMs
  const margin = instant === null ? 15 * 3_600_000 : 0
  for (const ride of rides) {
    const start = parseTimestampMs(ride.start_time)
    const end = parseTimestampMs(ride.end_time)
    if (start === null || end === null || start > center + margin || end < center - margin) continue
    if (instant !== null) return { activityId: ride.id, takenAt }

    const window = rideWindow(ride)
    const wall = formatUtcSecond(wallMs)
    if (wall < window.start_local || wall > window.end_local) continue

    // A ride can straddle a DST transition. Check both offsets against the actual local clock.
    for (const [local, utc] of [
      [window.start_local, start],
      [window.end_local, end],
    ] as const) {
      // Local window strings are precise to the second. Preserve the camera's milliseconds.
      const zoneShift = Date.parse(local + 'Z') - Math.floor(utc / 1000) * 1000
      const ms = wallMs - zoneShift
      if (ms < start || ms > end) continue
      const iso = new Date(ms).toISOString()
      if (toLocalDateTimeString(iso, ride.timezone) === wall) {
        return { activityId: ride.id, takenAt: iso }
      }
    }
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
    const allRows = filterByActivityType(
      await ctx.db.query<ActivityRow>(
        'SELECT * FROM activities WHERE is_hidden = 0 ORDER BY start_time DESC',
      ),
      typeParam,
    )

    if (period === 'week') {
      const firstIdx = weekDayIndex(profile.first_day_of_week)
      const start = startOfWeekIso(anchor, profile.first_day_of_week)
      const endExcl = addDaysIsoDate(start, 7)
      const inRange = filterByLocalDateWindow(allRows, start, endExcl, true)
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
      const inRange = filterByLocalDateWindow(allRows, start, endExcl, true)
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
      const inRange = filterByLocalDateWindow(allRows, start, endExcl, true)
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
      await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = 0'),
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

  // Training load (CTL / ATL / TSB)
  if (method === 'GET' && path === '/activities/summaries/training-load') {
    const profile = await getLocalProfileRow(ctx)
    const window = trainingLoadWindow(search, todayLocalDate(profile.timezone))
    if (window instanceof Response) return window
    const { startDate, endDate } = window
    const maxHr = resolveMaxHeartRate(profile.max_hr, profile.birthdate, profile.timezone)
    const warmupStart = addDaysIsoDate(startDate, -TRAINING_LOAD_WARMUP_DAYS)
    const rhrLookback = addDaysIsoDate(endDate, -90)

    const sleepRows = await ctx.db.query<{ date: string; resting_heart_rate: number | null }>(
      'SELECT date, resting_heart_rate FROM health_sleep WHERE date >= ? AND date <= ? ORDER BY date DESC',
      [rhrLookback, endDate],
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
          load: Math.round(computed.load * 10) / 10,
          intensity_factor:
            computed.intensityFactor === null
              ? null
              : Math.round(computed.intensityFactor * 100) / 100,
          source: computed.source,
        })
      }
    }

    return jsonResponse({
      start_date: startDate,
      end_date: endDate,
      ftp_watts: profile.ftp,
      max_heart_rate_bpm: maxHr,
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
      await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = 0'),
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
        await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = 0'),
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
    const row = await ctx.db.queryOne<ActivityRow>('SELECT * FROM activities WHERE id = ?', [id])
    if (!row) return problemResponse(404, 'not-found', 'Activity not found')
    let points: Array<[number, number]> = []
    if (row.route_preview_json) {
      try {
        points = JSON.parse(row.route_preview_json) as Array<[number, number]>
      } catch {
        points = []
      }
    }
    return jsonResponse({ id, points })
  }

  // Explorer tiles (zoom 14)
  if (method === 'GET' && path === '/activities/heatmap/explorer') {
    const startDate = search.get('start_date')
    const endDate = search.get('end_date')
    const typeParam = search.get('type')
    const rows = filterByLocalDateWindow(
      filterByActivityType(
        await ctx.db.query<ActivityRow>('SELECT * FROM activities WHERE is_hidden = 0'),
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
      const photoRows = await ctx.db.query<FootprintPhotoRow>(
        'SELECT * FROM footprint_photos ORDER BY taken_local DESC, created_at DESC',
      )
      const activities = await ctx.db.query<{ id: string; name: string }>(
        'SELECT id, name FROM activities',
      )
      const actNameById = new Map(activities.map((a) => [a.id, a.name]))
      const filtered = photoRows.filter((p) => {
        const day = (p.taken_local ?? p.taken_at ?? p.created_at).slice(0, 10)
        if (startDate && day < startDate) return false
        if (endDate && day > endDate) return false
        return true
      })
      const photos = await Promise.all(
        filtered.map(async (p) => {
          const url = await resolveLocalMediaUrl(ctx, p.file_path, p.mime_type)
          return {
            id: p.id,
            latitude: p.latitude,
            longitude: p.longitude,
            taken_at: p.taken_at,
            taken_local: p.taken_local,
            activity_id: p.activity_id,
            activity_name: p.activity_id ? (actNameById.get(p.activity_id) ?? null) : null,
            url,
            thumb_url: url,
            width: p.width,
            height: p.height,
          }
        }),
      )
      return jsonResponse({ photos, truncated: false })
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
    const limit = parseIntParam(search, 'limit', 500)
    const maxPtsParam = search.get('max_points_per_track')
    const maxPoints = maxPtsParam === null ? null : Number(maxPtsParam)
    if (maxPoints !== null && (!Number.isInteger(maxPoints) || maxPoints < 20 || maxPoints > 600)) {
      return problemResponse(
        422,
        'invalid-input',
        'max_points_per_track must be an integer from 20 to 600',
      )
    }

    let rows = await ctx.db.query<HeatmapRow>(
      `SELECT id, name, activity_type, start_time, timezone, local_date, distance,
              elevation_gain, total_timer_time, average_speed, average_hr, average_power
       FROM activities WHERE has_gps = ? AND is_hidden = ? ORDER BY start_time DESC`,
      [1, 0],
    )
    if (typeParam) {
      rows = rows.filter((r) => r.activity_type === typeParam)
    } else if (sportParam) {
      rows = rows.filter((r) => sportOfActivityType(r.activity_type as ActivityType) === sportParam)
    } else {
      rows = rows.filter((r) => PRODUCT_ACTIVITY_TYPES.has(r.activity_type as ActivityType))
    }
    rows = filterByLocalDateWindow(rows, startDate, endDate)
    const truncated = rows.length > limit
    const selected = rows.slice(0, limit)

    const tracks: Array<Record<string, unknown>> = []
    let totalDistance = 0
    let totalElevationGain = 0
    let totalDuration = 0
    let totalPoints = 0

    for (let from = 0; from < selected.length; from += HEATMAP_READ_BATCH_SIZE) {
      const batch = selected.slice(from, from + HEATMAP_READ_BATCH_SIZE)
      const coordinates = await Promise.all(
        batch.map((row) => ctx.db.readActivityGpsCoordinates(row.id)),
      )
      for (const [index, row] of batch.entries()) {
        const recorded = coordinates[index]
        if (!recorded || recorded.length < 2) continue
        const points = maxPoints === null ? recorded : resampleTrackByDistance(recorded, maxPoints)
        const { local_date: _localDate, ...track } = row
        tracks.push({ ...track, points })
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
      truncated,
    })
  }

  return null
}
