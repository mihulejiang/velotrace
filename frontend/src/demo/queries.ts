import type { Schemas } from '@/types'
import { sportOfActivityType, toLocalDateTimeString } from '@/local/compute/metrics'
import { healthIntervalCutoff, trainingLoadWindow } from '@/local/handlers/dateWindows'
import { buildPage, parseIntParam } from '@/local/handlers/httpHelpers'

import {
  demoExplorer,
  demoHeatmap,
  demoPowerCurve,
  demoSummary,
  demoTrainingLoad,
  rideDate,
} from './analytics'

const ACTIVITIES = '/api/v1/activities'
const GEARS = '/api/v1/gears'
const HEATMAP = ACTIVITIES + '/heatmap'
const PHOTOS = HEATMAP + '/photos'
const TRAINING = ACTIVITIES + '/summaries/training-load'
type Activity = Schemas['ActivitySummaryRead']
type Track = Schemas['HeatmapActivityTrack']
type Recording = { path: string; search: URLSearchParams; file: string }

function paginate<T>(rows: T[], search: URLSearchParams) {
  const { items, total, page, page_size, next } = buildPage(
    rows,
    parseIntParam(search, 'page_number', 1),
    parseIntParam(search, 'num_records', 25),
  )
  return { items, total, page, num_records: page_size, next }
}

function sortValue(row: Activity, field: string | null, displayName: (value: string) => string) {
  switch (field) {
    case 'type':
    case 'activity_type':
      return row.activity_type
    case 'name':
      return displayName(row.name).toLowerCase()
    case 'location':
      return [row.country, row.city, row.town].filter(Boolean).join(', ')
    case 'duration':
    case 'total_timer_time':
      return row.total_timer_time
    case 'elevation':
    case 'elevation_gain':
      return row.elevation_gain
    case 'distance':
    case 'pace':
    case 'calories':
    case 'average_hr':
      return row[field]
    default:
      return row.start_time
  }
}

function activityList(
  rows: Activity[],
  search: URLSearchParams,
  englishName: (name: string) => string,
  locale: string,
) {
  const gear = search.get('gear_id')
  const term = search.get('name_contains')?.trim().toLowerCase()
  const matches = rows.filter((row) => {
    if (gear && gear !== row.gear_id) return false
    return (
      !term ||
      row.name.toLowerCase().includes(term) ||
      englishName(row.name).toLowerCase().includes(term)
    )
  })
  const order = search.get('sort_order') === 'asc' ? 1 : -1
  const field = search.get('sort_by')
  const displayName = locale.startsWith('zh') ? (name: string) => name : englishName
  matches.sort((a, b) => {
    const left = sortValue(a, field, displayName)
    const right = sortValue(b, field, displayName)
    if (left === right) return b.id.localeCompare(a.id)
    if (left == null) return 1
    if (right == null) return -1
    return (
      order *
      (typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right), locale))
    )
  })
  return paginate(matches, search)
}

/** Lazily read the raw (Chinese) sources. Only derived responses are localized, never the cache. */
export function createDemoQueries(
  manifest: ReadonlyMap<string, { f: string; s: number }>,
  read: (file: string) => Promise<unknown>,
  today: string,
  names: Record<string, string>,
) {
  const sources: Recording[] = []
  for (const [key, entry] of manifest) {
    if (entry.s !== 200) continue
    const url = new URL(key.slice(4), import.meta.url)
    sources.push({ path: url.pathname, search: url.searchParams, file: entry.f })
  }

  const cache = new Map<string, Promise<unknown>>()
  function load<T>(source: Recording): Promise<T> {
    const { file } = source
    let data = cache.get(file)
    if (!data) {
      data = read(file).catch((error) => {
        cache.delete(file)
        throw error
      })
      cache.set(file, data)
    }
    return data as Promise<T>
  }

  function base<T>(path: string) {
    const source = sources.find((entry) => entry.path === path && !entry.search.size)
    return source && load<T>(source)
  }

  // A gear or date-filtered recording may be first in the manifest. Only unfiltered pages
  // together form the source list, regardless of their original display order.
  const activityPages = sources.filter(
    ({ path, search }) =>
      path === ACTIVITIES &&
      [...search.keys()].every((key) =>
        ['page_number', 'num_records', 'sort_by', 'sort_order'].includes(key),
      ),
  )
  async function distinctItems<T extends { id: string }>(pages: Recording[]): Promise<T[]> {
    const data = await Promise.all(pages.map((source) => load<{ items: T[] }>(source)))
    const rows = new Map<string, T>()
    for (const page of data) {
      for (const row of page.items) rows.set(row.id, row)
    }
    return [...rows.values()]
  }
  const activities = () => distinctItems<Activity>(activityPages)
  const englishName = (name: string) => names[name] ?? name

  async function health(path: string, search: URLSearchParams) {
    const cutoff = healthIntervalCutoff(search.get('interval'), today)
    const within = (date: string) => (!cutoff || date >= cutoff) && date <= today
    const start = (entry: Recording) =>
      healthIntervalCutoff(entry.search.get('interval'), today) ?? ''
    const available = sources
      .filter((entry) => entry.path === path && !entry.search.has('has_resting_heart_rate'))
      .sort((a, b) => start(a).localeCompare(start(b)))
    const widest = available[0]
    if (path.includes('/chart')) {
      const series = widest && (await load<Schemas['HealthChartSeries']>(widest))
      return {
        bucket: series?.bucket ?? 'day',
        points: series?.points.filter((p) => within(p.date)) ?? [],
      }
    }
    type HealthItem = {
      date?: string
      date_time?: string
      fast_start_time?: string
      resting_heart_rate?: number | null
    }
    const pages = widest ? available.filter((entry) => start(entry) === start(widest)) : []
    pages.sort(
      (a, b) =>
        parseIntParam(a.search, 'page_number', 1) - parseIntParam(b.search, 'page_number', 1),
    )
    type HealthRecording = { items: HealthItem[] } | Schemas['HealthTargetsRead']
    const data = await Promise.all(pages.map((entry) => load<HealthRecording>(entry)))
    const rows = data
      .flatMap((recording) => ('items' in recording ? recording.items : []))
      .filter((item) => {
        if (search.get('has_resting_heart_rate') === 'true' && item.resting_heart_rate == null)
          return false
        const date = item.date ?? item.date_time ?? item.fast_start_time
        return date && within(date.slice(0, 10))
      })
    return paginate(rows, search)
  }

  return async (path: string, search: URLSearchParams, locale: string) => {
    const start = search.get('start_date')
    const end = search.get('end_date')
    const sport = search.get('sport')
    const type = search.get('activity_type') ?? search.get('type')
    const matches = (row: Activity | Track) =>
      (!type || row.activity_type === type) &&
      (!sport || sportOfActivityType(row.activity_type) === sport)
    const inRange = (from: string, to = from) => (!start || to >= start) && (!end || from <= end)
    const selected = (row: Activity | Track) => matches(row) && inRange(rideDate(row))

    if (path === ACTIVITIES) {
      return activityList((await activities()).filter(selected), search, englishName, locale)
    }
    if (path === GEARS) {
      // The activity filter requests all gear, while the recording has overlapping active and bike lists.
      const gears = await distinctItems<Schemas['GearRead']>(
        sources.filter((entry) => entry.path === GEARS),
      )
      const active = search.get('active')
      const gearType = search.get('gear_type')
      const term = search.get('nickname_contains')?.trim().toLowerCase()
      return paginate(
        gears.filter((gear) => {
          if (active && String(gear.active) !== active) return false
          if (gearType && gear.gear_type !== gearType) return false
          return (
            !term ||
            gear.nickname.toLowerCase().includes(term) ||
            englishName(gear.nickname).toLowerCase().includes(term)
          )
        }),
        search,
      )
    }
    if (
      path === HEATMAP ||
      path === HEATMAP + '/explorer' ||
      path === ACTIVITIES + '/explorer-tiles'
    ) {
      const source = await base<Schemas['HeatmapResponse']>(HEATMAP)
      const tracks = (source?.tracks ?? []).filter(selected)
      return path === HEATMAP ? demoHeatmap(tracks, search) : demoExplorer(tracks)
    }
    if (path === PHOTOS) {
      const source = await base<Schemas['FootprintPhotoList']>(path)
      const photos = (source?.photos ?? []).filter((photo) => {
        const taken = photo.taken_local ?? photo.taken_at
        return taken && inRange(taken.slice(0, 10))
      })
      return { photos, truncated: false }
    }
    if (path === PHOTOS + '/ride-windows') {
      const source = await base<Schemas['RideWindowList']>(path)
      const windows =
        source?.windows ??
        (await activities()).flatMap((row) => {
          if (!row.start_time || !row.end_time) return []
          return [
            {
              start_time: row.start_time,
              end_time: row.end_time,
              start_local: toLocalDateTimeString(row.start_time, row.timezone ?? 'UTC'),
              end_local: toLocalDateTimeString(row.end_time, row.timezone ?? 'UTC'),
            },
          ]
        })
      return {
        windows: windows.filter((w) =>
          inRange(w.start_local.slice(0, 10), w.end_local.slice(0, 10)),
        ),
      }
    }
    if (path === ACTIVITIES + '/summaries') {
      return demoSummary((await activities()).filter(selected), search, today)
    }
    if (path === TRAINING) {
      const window = trainingLoadWindow(search, today)
      if (window instanceof Response) return window
      const span = ({ search }: Recording) =>
        Date.parse(search.get('end_date') ?? today) - Date.parse(search.get('start_date') ?? today)
      const source = sources
        .filter((entry) => entry.path === TRAINING)
        .sort((a, b) => span(b) - span(a))[0]
      const reference = source && (await load<Schemas['TrainingLoadResponse']>(source))
      return demoTrainingLoad(
        (await activities()).filter(matches),
        reference,
        window.startDate,
        window.endDate,
      )
    }
    if (path === ACTIVITIES + '/power-curve') {
      return demoPowerCurve(
        (await activities()).filter(selected),
        async (id) => base<Schemas['ActivityPowerCurve']>(ACTIVITIES + '/' + id + '/power-curve'),
        start,
        end ?? today,
      )
    }
    if (/^\/api\/v1\/health\/[^/]+(?:\/chart(?:\/resting-heart-rate)?)?$/.test(path)) {
      return health(path, search)
    }
    return undefined
  }
}
