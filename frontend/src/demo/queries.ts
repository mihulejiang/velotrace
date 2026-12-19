import type { Schemas } from '@/types'
import {
  sportOfActivityType,
  toLocalDateString,
  toLocalDateTimeString,
} from '@/local/compute/metrics'
import {
  healthChart,
  healthIntervalCutoff,
  healthWindow,
  performanceWindow,
  trainingLoadWindow,
} from '@/local/handlers/dateWindows'
import { buildPage, parseIntParam } from '@/local/handlers/httpHelpers'

import {
  demoEddington,
  demoExplorer,
  demoHeatmap,
  demoPowerCurve,
  demoStats,
  demoSummary,
  demoTrainingLoad,
  rideDate,
} from './analytics'

const ACTIVITIES = '/api/v1/activities'
const GEARS = '/api/v1/gears'
const USERS = '/api/v1/users'
const GOALS = '/api/v1/profile/goals'
const PAGED_LISTS = new Set([
  GOALS + '/results',
  ACTIVITIES + '/exercise-titles',
  '/api/v1/public/activities/exercise-titles',
  '/api/v1/public/idp',
  '/api/v1/identity-providers',
  '/api/v1/profile/identity-providers',
  '/api/v1/profile/api-keys',
  '/api/v1/profile/devices',
  '/api/v1/profile/sessions',
])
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

function cursorPage<T extends { id: string }>(rows: T[], search: URLSearchParams) {
  const cursor = search.get('cursor')
  const index = cursor ? rows.findIndex((row) => row.id === cursor) : -1
  const remaining = cursor && index < 0 ? [] : rows.slice(index + 1)
  const { items, next, page_size } = buildPage(
    remaining,
    1,
    parseIntParam(search, 'num_records', 25),
  )
  return { items, num_records: page_size, next_cursor: next ? items.at(-1)!.id : null }
}

function matchesParam(search: URLSearchParams, key: string, value: string | boolean) {
  return !search.has(key) || search.get(key) === String(value)
}

function userList(users: Schemas['UserRead'][], search: URLSearchParams) {
  const exact = search.get('username')?.toLowerCase()
  const term = search.get('username_contains')?.toLowerCase()
  return paginate(
    users.filter(
      (user) =>
        (!exact || user.username.toLowerCase() === exact) &&
        (!term || user.username.toLowerCase().includes(term)) &&
        matchesParam(search, 'active', user.active) &&
        matchesParam(search, 'email_verified', user.email_verified) &&
        matchesParam(search, 'pending_approval', user.pending_admin_approval) &&
        matchesParam(search, 'external_auth', user.external_auth_count > 0),
    ),
    search,
  )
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

  function pagesFor(path: string) {
    return sources
      .filter((entry) => entry.path === path)
      .sort(
        (a, b) =>
          parseIntParam(a.search, 'page_number', 1) - parseIntParam(b.search, 'page_number', 1),
      )
  }

  async function pageItems<T>(pages: Recording[]) {
    const data = await Promise.all(pages.map((source) => load<{ items: T[] }>(source)))
    return data.flatMap((page) => page.items)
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
    const rows = new Map<string, T>()
    for (const row of await pageItems<T>(pages)) rows.set(row.id, row)
    return [...rows.values()]
  }
  const activities = () => distinctItems<Activity>(activityPages)
  const countedRides = async () => (await activities()).filter((ride) => !ride.is_hidden)
  const englishName = (name: string) => names[name] ?? name

  // The short, daily chart recordings share a local day even when one metric has no entry that day.
  const dailyCharts = sources.filter(
    ({ path, search }) =>
      path.startsWith('/api/v1/health/') &&
      path.endsWith('/chart') &&
      search.get('interval') === 'last_7_days',
  )
  async function healthDay(dates: string[]) {
    const series = await Promise.all(
      dailyCharts.map((source) => load<Schemas['HealthChartSeries']>(source)),
    )
    let latest = dates.reduce((day, date) => (date > day ? date : day), today)
    for (const { points } of series) {
      const last = points.at(-1)?.date
      if (last && last > latest) latest = last
    }
    return latest
  }

  function healthSources(path: string) {
    const start = (entry: Recording) =>
      healthIntervalCutoff(entry.search.get('interval'), today) ?? ''
    const available = pagesFor(path)
      .filter((entry) => !entry.search.has('has_resting_heart_rate'))
      .sort((a, b) => start(a).localeCompare(start(b)))
    const widest = available[0]
    return widest ? available.filter((entry) => start(entry) === start(widest)) : []
  }

  async function health(path: string, search: URLSearchParams) {
    const chart = path.includes('/chart')
    const poopChart = path === '/api/v1/health/poop/chart'
    if (chart) {
      const source = healthSources(path)[0]
      const series = source && (await load<Schemas['HealthChartSeries']>(source))
      const points = series?.points ?? []
      if (!poopChart || points.length) {
        const window = healthWindow(
          search,
          await healthDay(points.map((point) => point.date)),
          'chart',
        )
        if (window instanceof Response) return window
        if (series && series.bucket !== 'day') {
          return {
            bucket: series.bucket,
            points: points.filter((point) => window.includes(point.date)),
          }
        }
        return healthChart(points, window, poopChart ? 'daily-rate' : 'mean')
      }
    }

    type HealthItem = {
      date?: string
      date_time?: string
      fast_start_time?: string
      resting_heart_rate?: number | null
    }
    type HealthRecording = { items: HealthItem[] } | Schemas['HealthTargetsRead']
    const pages = healthSources(poopChart ? '/api/v1/health/poop' : path)
    const data = await Promise.all(pages.map((entry) => load<HealthRecording>(entry)))
    const items = data.flatMap((recording) => ('items' in recording ? recording.items : []))
    const profile = items.some((item) => item.date_time || item.fast_start_time)
      ? await base<Schemas['UserRead']>('/api/v1/profile')
      : undefined
    const dates = items.map((item) => {
      const instant = item.date_time ?? item.fast_start_time
      return item.date ?? (instant ? toLocalDateString(instant, profile?.timezone ?? 'UTC') : '')
    })
    const window = healthWindow(search, await healthDay(dates), chart ? 'chart' : 'list')
    if (window instanceof Response) return window
    if (poopChart) {
      return healthChart(
        dates.map((date) => ({ date, value: 1 })),
        window,
        'daily-rate',
      )
    }
    const rows = items.filter(
      (item, i) =>
        window.includes(dates[i]!) &&
        matchesParam(search, 'has_resting_heart_rate', item.resting_heart_rate != null),
    )
    return paginate(rows, search)
  }

  async function feed(path: string, search: URLSearchParams): Promise<Schemas['ActivityFeedPage']> {
    const scope = search.get('scope') ?? 'following'
    const pages = pagesFor(path).filter(
      (entry) => (entry.search.get('scope') ?? 'following') === scope,
    )
    const page = cursorPage(await distinctItems<Activity>(pages), search)
    const owners = new Set(page.items.map((item) => item.user_id))
    const users: Record<string, Schemas['UserPublicRead']> = {}
    for (const entry of pages) {
      const source = await load<Schemas['ActivityFeedPage']>(entry)
      for (const [id, user] of Object.entries(source.users ?? {})) {
        if (owners.has(id)) users[id] = user
      }
    }
    return { ...page, users }
  }

  async function childPage(
    path: string,
    search: URLSearchParams,
    parent: string,
    resource: string,
  ) {
    const pages = pagesFor(path)
    if (pages.length) return paginate(await pageItems(pages), search)
    const detail = await base<Schemas['ActivityDetailRead']>(parent + '/detail')
    if (!detail) return undefined
    if (resource === 'media') return paginate(detail.activity.media ?? [], search)
    if (resource === 'streams') return paginate([], search)
    const key = resource === 'laps' || resource === 'sets' ? resource : 'workout_steps'
    return paginate<unknown>(detail[key].items, search)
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

    if (path === GOALS) {
      const goals = await distinctItems<Schemas['UserGoalRead']>(pagesFor(path))
      return paginate(
        goals.filter(
          (goal) =>
            matchesParam(search, 'interval', goal.interval) &&
            matchesParam(search, 'activity_type', goal.activity_type) &&
            matchesParam(search, 'goal_type', goal.goal_type),
        ),
        search,
      )
    }
    if (PAGED_LISTS.has(path)) return paginate(await pageItems(pagesFor(path)), search)
    if (path === '/api/v1/jobs') {
      const jobs = await distinctItems<Schemas['JobPage']['items'][number]>(pagesFor(path))
      return cursorPage(
        jobs.filter(
          (job) =>
            matchesParam(search, 'kind', job.kind) && matchesParam(search, 'status', job.status),
        ),
        search,
      )
    }
    // The static demo has no running server or corresponding log records.
    if (path === '/api/v1/server-settings/logs') {
      return {
        items: [],
        num_records: parseIntParam(search, 'num_records', 200),
        next_cursor: null,
      }
    }
    if (path === ACTIVITIES + '/feed') return feed(path, search)
    const child =
      /^(\/api\/v1\/(?:public\/)?activities\/[^/]+)\/(streams|laps|sets|workout-steps|media)$/.exec(
        path,
      )
    if (child) return childPage(path, search, child[1]!, child[2]!)
    if (path === USERS || path.startsWith(USERS + '/')) {
      const users = await distinctItems<Schemas['UserRead']>(pagesFor(USERS))
      if (path === USERS) return userList(users, search)
      const [id, ...rest] = path.slice(USERS.length + 1).split('/')
      const user = users.find((entry) => entry.id === id)
      if (!user) return undefined
      const route = rest.join('/')
      if (!route) return user
      if (['sessions', 'api-keys', 'identity-providers'].includes(route)) {
        return paginate(await pageItems(pagesFor(path)), search)
      }
      const rides = (await activities()).filter((row) => row.user_id === id && selected(row))
      if (route === 'activities') return activityList(rides, search, englishName, locale)
      const date = search.get('date') ?? today
      if (route === 'activities/stats') {
        return demoStats(rides, search.get('period') === 'month' ? 'month' : 'week', date).stats
      }
      if (route === 'overview') {
        const { id, name, username, city, photo_path } = user
        const month = demoStats(rides, 'month', date)
        return {
          user: { id, name, username, city, photo_path },
          week_stats: demoStats(rides, 'week', date).stats,
          month_stats: month.stats,
          month_activity_count: month.count,
          followers_count: null,
          following_count: null,
        } satisfies Schemas['UserProfileOverviewRead']
      }
      return undefined
    }
    if (path === ACTIVITIES) {
      const rows = (await activities()).filter(
        (row) => selected(row) && matchesParam(search, 'is_hidden', row.is_hidden),
      )
      return activityList(rows, search, englishName, locale)
    }
    if (path === GEARS) {
      // The activity filter requests all gear, while the recording has overlapping active and bike lists.
      const gears = await distinctItems<Schemas['GearRead']>(pagesFor(path))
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
    if (/^\/api\/v1\/gears\/[^/]+\/components$/.test(path)) {
      const pages = pagesFor(path)
      if (!pages.length) return undefined
      const items = await distinctItems<Schemas['GearComponentUsageRead']>(pages)
      return paginate(
        items.filter((item) => matchesParam(search, 'active', item.active ?? true)),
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
      return demoSummary((await countedRides()).filter(selected), search, today)
    }
    if (path === ACTIVITIES + '/summaries/performance') {
      const window = performanceWindow(search)
      if (window instanceof Response) return window
      const rides = (await countedRides())
        .filter((row) => selected(row) && row.start_time)
        .sort((a, b) => a.start_time!.localeCompare(b.start_time!) || a.id.localeCompare(b.id))
        .map((row): Schemas['SummaryPerformanceRide'] => ({
          id: row.id,
          name: row.name,
          start_time: row.start_time!,
          timezone: row.timezone ?? null,
          distance: row.distance,
          total_elapsed_time: row.total_elapsed_time ?? null,
          total_timer_time: row.total_timer_time ?? null,
          elevation_gain: row.elevation_gain ?? null,
          average_speed: row.average_speed ?? null,
          average_hr: row.average_hr ?? null,
          max_hr: row.max_hr ?? null,
          average_power: row.average_power ?? null,
          max_power: row.max_power ?? null,
          average_cad: row.average_cad ?? null,
          max_cad: row.max_cad ?? null,
        }))
      return { rides }
    }
    if (path === ACTIVITIES + '/summaries/eddington') {
      return demoEddington((await countedRides()).filter(selected))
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
        (await countedRides()).filter(matches),
        reference,
        window.startDate,
        window.endDate,
      )
    }
    if (path === ACTIVITIES + '/power-curve') {
      return demoPowerCurve(
        (await countedRides()).filter(selected),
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
