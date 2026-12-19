import type { Schemas } from '@/types'
import {
  ACTIVITY_TYPES_BY_SPORT,
  analyzeExplorerTiles,
  computeDailyTrainingLoads,
  computeEddingtonScore,
  computeRideLoad,
  DEFAULT_RESTING_HEART_RATE,
  EXPLORER_ZOOM,
  simplifyGpsTrack,
  sportOfActivityType,
  tilesOfTrack,
  toLocalDateString,
  TRAINING_LOAD_WARMUP_DAYS,
} from '@/local/compute/metrics'
import { addDaysIsoDate, parseIntParam, startOfWeekIso } from '@/local/handlers/httpHelpers'

type Activity = Schemas['ActivitySummaryRead']
type Track = Schemas['HeatmapActivityTrack']
type Totals = Omit<Schemas['DaySummary'], 'day_of_week'>

/** Use the ride's calendar day, regardless of the demo visitor's timezone. */
export function rideDate(ride: Activity | Track): string {
  return toLocalDateString(ride.start_time ?? '', ride.timezone ?? 'UTC')
}

function totals(rows: (Activity | Track)[]): Totals {
  const result = {
    activity_count: rows.length,
    total_distance: 0,
    total_duration: 0,
    total_elevation_gain: 0,
    total_calories: 0,
  }
  for (const row of rows) {
    result.total_distance += row.distance
    result.total_duration += row.total_timer_time ?? 0
    result.total_elevation_gain += row.elevation_gain ?? 0
    if ('calories' in row) result.total_calories += row.calories ?? 0
  }
  return result
}

/** Aggregate only the tracks actually returned, after applying the point budget. */
export function demoHeatmap(
  rows: Track[],
  search: URLSearchParams,
): Schemas['HeatmapResponse'] & { ride_count: number } {
  const limit = Math.max(0, parseIntParam(search, 'limit', 500))
  const budget = parseIntParam(search, 'max_points_per_track', Infinity)
  const offset = parseIntParam(search, 'offset', 0)
  const reference = Number(search.get('compare_distance'))
  const candidates =
    reference > 0
      ? rows.filter(
          ({ distance }) =>
            !distance || (distance >= reference * 0.3 && distance <= reference / 0.3),
        )
      : rows
  const tracks = candidates.slice(offset, offset + limit).map((track) => {
    const points = track.points ?? []
    return points.length > budget
      ? { ...track, ...simplifyGpsTrack({ points, breaks: track.breaks ?? [] }, budget) }
      : track
  })
  const { total_distance, total_duration, total_elevation_gain } = totals(tracks)
  return {
    tracks,
    ride_count: tracks.length,
    total_activities: tracks.length,
    total_distance,
    total_duration,
    total_elevation_gain,
    total_points: tracks.reduce((sum, track) => sum + (track.points?.length ?? 0), 0),
    truncated: candidates.length > offset + limit,
    next_offset: candidates.length > offset + limit ? offset + limit : null,
  }
}

/** Rebuild the explorer union from the matching tracks, before any display resampling. */
export function demoExplorer(tracks: Track[]): Schemas['ExplorerResponse'] {
  const rides = tracks.filter((track) => track.points?.length)
  const { tiles, clusterTiles, square } = analyzeExplorerTiles(
    rides.flatMap((track) => tilesOfTrack(track.points!)),
  )
  return {
    zoom: EXPLORER_ZOOM,
    rides: rides.length,
    tile_count: tiles.length,
    cluster_size: clusterTiles.length,
    square_size: square?.size ?? 0,
    square,
    tiles,
    cluster_tiles: clusterTiles,
    truncated: false,
  }
}

function groupBy<K>(rows: Activity[], key: (row: Activity) => K) {
  const groups = new Map<K, Activity[]>()
  for (const row of rows) {
    const index = key(row)
    const group = groups.get(index)
    if (group) group.push(row)
    else groups.set(index, [row])
  }
  return groups
}

/** Count local ride days, adding together multiple rides on the same day. */
export function demoEddington(rows: Activity[]): Schemas['EddingtonResponse'] {
  const distances = Array.from(
    groupBy(rows, rideDate).values(),
    (day) => totals(day).total_distance,
  )
  return {
    ride_days: distances.length,
    km: computeEddingtonScore(distances, 'km'),
    mi: computeEddingtonScore(distances, 'mi'),
  }
}

/** Build the per-sport totals shared by a user's overview and stats. */
export function demoStats(activities: Activity[], period: Schemas['StatsPeriod'], date: string) {
  const first = period === 'week' ? startOfWeekIso(date, 'monday') : date.slice(0, 7)
  const rows = activities.filter((row) => {
    if (row.is_hidden) return false
    const day = rideDate(row)
    return period === 'week' ? startOfWeekIso(day, 'monday') === first : day.startsWith(first)
  })
  const groups = groupBy(rows, (row) => sportOfActivityType(row.activity_type))
  const stats: Record<string, Schemas['ActivitySportStats']> = {}
  for (const sport of [...Object.keys(ACTIVITY_TYPES_BY_SPORT), 'other']) {
    const aggregate = totals(groups.get(sport) ?? [])
    stats[sport] = {
      distance: aggregate.total_distance,
      time: aggregate.total_duration,
      calories: aggregate.total_calories,
    }
  }
  return { stats, count: rows.length }
}

function best(rows: Activity[], metric: 'distance' | 'elevation_gain' | 'total_timer_time') {
  let record: Schemas['PersonalRecord'] | null = null
  for (const row of rows) {
    const value = row[metric] ?? 0
    if (value > (record?.value ?? 0)) {
      record = { activity_id: row.id, name: row.name, date: rideDate(row), value }
    }
  }
  return record
}

/** The recorded profile starts weeks on Monday. Explicit bounds select a custom range. */
export function demoSummary(activities: Activity[], search: URLSearchParams, today: string) {
  const custom = search.has('start_date') || search.has('end_date')
  const period = search.get('period') ?? (custom ? 'day' : 'week')
  const anchor = search.get('date') ?? search.get('start_date') ?? search.get('end_date') ?? today
  const year = search.get('year') ?? anchor.slice(0, 4)
  const month = anchor.slice(0, 7)
  const week = startOfWeekIso(anchor, 'monday')
  const rows = activities.filter((row) => {
    if (custom || period === 'lifetime') return true
    const day = rideDate(row)
    if (period === 'year') return day.startsWith(year + '-')
    if (period === 'month') return day.startsWith(month + '-')
    if (period === 'week') return startOfWeekIso(day, 'monday') === week
    return day === anchor
  })
  const overall = totals(rows)
  function datedTotals(key: (row: Activity) => string) {
    return Array.from(groupBy(rows, key), ([date, items]) => ({ date, ...totals(items) })).sort(
      (a, b) => a.date.localeCompare(b.date),
    )
  }
  const calendar = datedTotals(rideDate)
  const byType = groupBy(rows, (row) => row.activity_type)
  const type_breakdown = Array.from(byType, ([activity_type, items]) => ({
    activity_type,
    ...totals(items),
  })).sort(
    (a, b) => b.activity_count - a.activity_count || a.activity_type.localeCompare(b.activity_type),
  )
  const bySport = groupBy(rows, (row) => sportOfActivityType(row.activity_type))
  const sport_breakdown = Array.from(bySport, ([sport, items]) => ({ sport, ...totals(items) }))

  function breakdown() {
    if (period === 'week') {
      const groups = groupBy(rows, (row) => (new Date(rideDate(row)).getUTCDay() + 6) % 7)
      return Array.from({ length: 7 }, (_, day_of_week) => ({
        day_of_week,
        ...totals(groups.get(day_of_week) ?? []),
      }))
    }
    if (period === 'month') {
      const groups = groupBy(rows, (row) => {
        const day = rideDate(row)
        const first = startOfWeekIso(day.slice(0, 7) + '-01', 'monday')
        return Math.floor((Date.parse(day) - Date.parse(first)) / (7 * 86_400_000)) + 1
      })
      return Array.from(groups, ([week_number, items]) => ({ week_number, ...totals(items) })).sort(
        (a, b) => a.week_number - b.week_number,
      )
    }
    if (period === 'year') {
      const groups = groupBy(rows, (row) => Number(rideDate(row).slice(5, 7)))
      return Array.from({ length: 12 }, (_, i) => ({
        month_number: i + 1,
        ...totals(groups.get(i + 1) ?? []),
      }))
    }
    if (period === 'lifetime') {
      const groups = groupBy(rows, (row) => Number(rideDate(row).slice(0, 4)))
      return Array.from(groups, ([year_number, items]) => ({ year_number, ...totals(items) })).sort(
        (a, b) => b.year_number - a.year_number,
      )
    }
    return calendar
  }

  // A range can span multiple weeks, months or years. Keep the date in each bucket
  // instead of folding together, for example, all Mondays in two different weeks.
  const breakdownRows = breakdown()
  const buckets = custom
    ? datedTotals((row) => {
        const date = rideDate(row)
        if (period === 'week') return startOfWeekIso(date, 'monday')
        if (period === 'month') return date.slice(0, 7) + '-01'
        if (period === 'year') return date.slice(0, 4) + '-01-01'
        return date
      })
    : breakdownRows
  return {
    ...overall,
    breakdown: breakdownRows,
    daily: calendar,
    type_breakdown,
    totals: overall,
    buckets,
    calendar,
    highlights: {
      longest_distance: best(rows, 'distance'),
      most_elevation_gain: best(rows, 'elevation_gain'),
      longest_moving_time: best(rows, 'total_timer_time'),
    },
    sport_breakdown,
  }
}

/** Seed the daily chart with matching rides from the training warmup period. */
export function demoTrainingLoad(
  activities: Activity[],
  reference: Schemas['TrainingLoadResponse'] | undefined,
  start: string,
  end: string,
): Schemas['TrainingLoadResponse'] {
  const athlete = {
    ftp: reference?.ftp_watts ?? null,
    maxHr: reference?.max_heart_rate_bpm ?? null,
    restingHr: reference?.resting_heart_rate_bpm ?? DEFAULT_RESTING_HEART_RATE,
  }
  const warmup = addDaysIsoDate(start, -TRAINING_LOAD_WARMUP_DAYS)
  const loads = new Map<string, number>()
  const rides: Schemas['TrainingLoadRide'][] = []
  const recorded = new Map(reference?.rides?.map((ride) => [ride.activity_id, ride]))
  let withoutLoad = 0
  for (const row of activities) {
    const date = rideDate(row)
    if (date < warmup || date > end) continue
    const computed = computeRideLoad(
      {
        timerSeconds: row.total_timer_time ?? 0,
        normalizedPower: row.normalized_power ?? null,
        averageHr: row.average_hr ?? null,
      },
      athlete,
    )
    const ride =
      recorded.get(row.id) ??
      (computed && {
        activity_id: row.id,
        name: row.name,
        date,
        load: Math.round(computed.load * 10) / 10,
        intensity_factor:
          computed.intensityFactor === null
            ? null
            : Math.round(computed.intensityFactor * 100) / 100,
        source: computed.source,
      })
    if (!ride) {
      if (date >= start) withoutLoad++
      continue
    }
    loads.set(date, (loads.get(date) ?? 0) + (computed?.load ?? ride.load))
    if (date >= start) rides.push(ride)
  }
  return {
    start_date: start,
    end_date: end,
    ftp_watts: athlete.ftp,
    max_heart_rate_bpm: athlete.maxHr,
    max_heart_rate_estimated: reference?.max_heart_rate_estimated ?? false,
    resting_heart_rate_bpm: athlete.restingHr,
    has_measured_resting_heart_rate: reference?.has_measured_resting_heart_rate ?? false,
    rides_without_load: withoutLoad,
    days: computeDailyTrainingLoads(loads, start, end),
    rides: rides.sort((a, b) => a.date.localeCompare(b.date)),
  }
}

/** Select each duration's best within the requested window, including previously losing rides. */
export async function demoPowerCurve(
  rows: Activity[],
  curve: (id: string) => Promise<Schemas['ActivityPowerCurve'] | undefined>,
  start: string | null,
  end: string,
): Promise<Schemas['PowerCurveResponse']> {
  const bests = new Map<number, Schemas['PowerCurvePoint']>()
  const curves = await Promise.all(rows.map((row) => curve(row.id)))
  let count = 0
  for (const [index, row] of rows.entries()) {
    const points = curves[index]?.points
    if (!points?.length) continue
    count++
    for (const point of points) {
      const current = bests.get(point.duration_seconds)
      if (!current || point.watts > current.watts) {
        bests.set(point.duration_seconds, {
          ...point,
          activity_id: row.id,
          name: row.name,
          date: rideDate(row),
        })
      }
    }
  }
  return {
    start_date: start,
    end_date: end,
    rides_with_power: count,
    points: [...bests.values()].sort((a, b) => a.duration_seconds - b.duration_seconds),
  }
}
