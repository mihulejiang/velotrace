import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, h } from 'vue'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

import { canonicalDemoKey, createDemoDateConstructor, installDemo } from '@/demo/install'
import { useLocale } from '@/composables/useLocale'
import ActivitiesView from '@/features/activities/views/ActivitiesView.vue'
import { useAuthStore } from '@/features/auth/stores/auth'
import GoalsSettingsView from '@/features/goals/views/GoalsSettingsView.vue'
import i18n from '@/i18n'
import { removeStorageItem } from '@/lib/storage'
import type { Schemas } from '@/types'

describe('demo clock and request keys', () => {
  it('allows Date() calls and shifts only the current instant', () => {
    const realNow = Date.parse('2026-01-01T00:00:00Z')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(realNow)
    try {
      const DemoDate = createDemoDateConstructor(Date, 5432)
      expect(DemoDate()).toBe(new Date(realNow + 5432).toString())
      expect(new DemoDate()).toBeInstanceOf(Date)
      expect(new DemoDate()).toBeInstanceOf(DemoDate)
      expect(new DemoDate().getTime()).toBe(DemoDate.now())
      clock.mockReturnValue(realNow + 100)
      expect(DemoDate.now()).toBe(realNow + 5532)
      expect(new DemoDate(0).getTime()).toBe(0)
      expect(new DemoDate('2024-02-29').toISOString()).toBe('2024-02-29T00:00:00.000Z')
      expect(new DemoDate(2020, 11, 31, 13, 15, 42, 10)).toEqual(
        new Date(2020, 11, 31, 13, 15, 42, 10),
      )
      expect(DemoDate.UTC(2026, 0, 1)).toBe(realNow)
      expect(DemoDate.parse('2026-01-01')).toBe(realNow)
    } finally {
      clock.mockRestore()
    }
  })

  it('normalizes the method, parameter ordering and URL encoding without dropping repeated keys', () => {
    expect(canonicalDemoKey('get', '/api/v1/activities?z=one%20two&a=1&a=2')).toBe(
      'GET /api/v1/activities?a=1&a=2&z=one+two',
    )
    expect(canonicalDemoKey('GET', '/api/v1/about?')).toBe('GET /api/v1/about')
  })
})

const fixtureDir = join(process.cwd(), 'demo/fixtures')
const fixtures = JSON.parse(readFileSync(join(fixtureDir, 'manifest.json'), 'utf8')) as Record<
  string,
  { f: string; s: number; ct: string; etag?: string }
>
const baseList =
  'GET /api/v1/activities?sort_by=start_time&sort_order=desc&page_number=1&num_records=25'
const newestId = '14ffbfa8-46f1-46a0-bcf3-a0fa865cc5d5'
const riderId = 'cfbeb2d7-1e42-41ab-9c67-ba82dcb47eb0'
const lastRideDay = 'start_date=2026-12-02&end_date=2026-12-02'
const latest = 'Xiangshan–Badachu Climbing Loop'

function recorded(name: string): string {
  return readFileSync(join(fixtureDir, name + '.json'), 'utf8')
}

async function get<T>(path: string): Promise<T> {
  const response = await window.fetch('/api/v1/' + path)
  expect(response.status).toBe(200)
  return response.json()
}

describe('installed read-only demo', () => {
  const initialLocale = i18n.global.locale.value
  let scope: ReturnType<typeof effectScope>
  let extra: Map<string, unknown>
  let manifest: typeof fixtures

  function record(path: string, data: unknown): void {
    const f = 'extra-' + extra.size
    manifest['GET /api/v1/' + path] = { f, s: 200, ct: 'application/json' }
    extra.set(f, data)
  }

  beforeEach(() => {
    scope = effectScope()
    i18n.global.locale.value = 'en'
    extra = new Map()
    manifest = { ...fixtures }
    vi.stubGlobal('Date', Date)
    vi.stubGlobal('WebSocket', WebSocket)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const name = url
          .split('/')
          .pop()!
          .replace(/\.json$/, '')
        if (name === 'manifest') return Response.json(manifest)
        if (extra.has(name)) return Response.json(extra.get(name))
        return new Response(recorded(name))
      }),
    )
  })

  afterEach(() => {
    scope.stop()
    i18n.global.locale.value = initialLocale
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it('serves the matching recording with headers for reordered query keys, even with other pages present', async () => {
    record('activities?num_records=1&page_number=3', { items: ['北京'], total: 3 })
    manifest['GET /api/v1/activities?num_records=1&page_number=3']!.etag = '"3"'
    await scope.run(installDemo)
    const response = await window.fetch(
      new Request('https://demo.test/api/v1/activities?page_number=3&num_records=1'),
    )
    expect(response.headers.get('ETag')).toBe('"3"')
    expect(await response.json()).toEqual({ items: ['Beijing'], total: 3 })
  })

  it('supports both visibility filters without changing unfiltered lists', async () => {
    const list: Schemas['Page_ActivitySummaryRead_'] = JSON.parse(recorded(fixtures[baseList]!.f))
    list.items[0]!.is_hidden = true
    record(baseList.slice('GET /api/v1/'.length), list)
    await scope.run(installDemo)
    const path = 'activities?' + lastRideDay
    expect(await get(path)).toMatchObject({ total: 1, items: [{ id: newestId }] })
    expect(await get(path + '&is_hidden=false')).toMatchObject({ total: 0, items: [] })
    expect(await get(path + '&is_hidden=true')).toMatchObject({
      total: 1,
      items: [{ id: newestId }],
    })
    expect(await get('activities/summaries?' + lastRideDay)).toMatchObject({ activity_count: 0 })
    expect(await get('activities/summaries/performance?' + lastRideDay)).toEqual({ rides: [] })
    expect(await get('activities/summaries/training-load?' + lastRideDay)).toMatchObject({
      rides: [],
    })
    expect(await get('activities/power-curve?' + lastRideDay)).toMatchObject({
      rides_with_power: 0,
    })
  })

  it('filters before sorting and paging and never borrows a recorded first page', async () => {
    await scope.run(installDemo)
    const query =
      'activities?activity_type=ride&sport=bike&start_date=2026-11-01&end_date=2026-11-30&sort_by=distance&sort_order=asc&num_records=2'
    const page = await get<Schemas['Page_ActivitySummaryRead_']>(query + '&page_number=2')
    expect(page).toMatchObject({ total: 8, page: 2, num_records: 2, next: 3 })
    expect(page.items.map((item) => item.distance)).toEqual([17625, 20751])
    expect(await get(query + '&page_number=5')).toMatchObject({ total: 8, next: null, items: [] })
    expect(await get('activities?sport=run')).toMatchObject({ total: 0, items: [] })
    expect(await get('activities?type=gravel_ride&sort_by=duration&sort_order=asc')).toMatchObject({
      total: 2,
      items: [{ activity_type: 'gravel_ride' }, { activity_type: 'gravel_ride' }],
    })
  })

  it('intersects goal filters before paging and pages goal progress independently', async () => {
    await scope.run(installDemo)
    const url = 'profile/goals?activity_type=bike&interval=weekly&num_records=1'
    const first = await get<Schemas['Page_UserGoalRead_']>(url)
    expect(first).toMatchObject({
      total: 2,
      page: 1,
      num_records: 1,
      next: 2,
      items: [{ goal_type: 'distance', goal_distance: 80000 }],
    })
    expect(await get(url + '&page_number=2')).toMatchObject({
      page: 2,
      next: null,
      items: [{ goal_type: 'activities' }],
    })
    expect(await get(url + '&goal_type=activities')).toMatchObject({
      total: 1,
      next: null,
      items: [{ goal_activities_number: 3 }],
    })
    expect(await get('profile/goals?activity_type=run')).toMatchObject({ total: 0, items: [] })
    expect(await get('profile/goals/results?page_number=2&num_records=2')).toMatchObject({
      total: 4,
      next: null,
      items: [{ goal_type: 'activities' }, { goal_type: 'elevation' }],
    })
  })

  it('serves every recorded paginated GET when the requested page size changes', async () => {
    await scope.run(installDemo)
    for (const key of Object.keys(fixtures)) {
      if (!key.startsWith('GET ') || !key.includes('num_records=')) continue
      const url = new URL(key.slice(4), 'https://demo.test')
      url.searchParams.set('num_records', '3')
      if (url.searchParams.has('page_number')) url.searchParams.set('page_number', '10')
      const response = await window.fetch(url)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ num_records: 3, items: expect.any(Array) })
    }
  })

  it('updates the rendered goals list when visitors combine filters, then clear them', async () => {
    await scope.run(installDemo)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const pinia = createPinia()
    useAuthStore(pinia).isAuthenticated = true
    const wrapper = mount(GoalsSettingsView, {
      attachTo: document.body,
      global: { plugins: [i18n, pinia, [VueQueryPlugin, { queryClient: client }]] },
    })
    try {
      await vi.waitFor(() => expect(wrapper.findAll('li')).toHaveLength(4))
      await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
      await flushPromises()
      const panel = new DOMWrapper(document.body).get('[role="dialog"]')
      const [interval, metric] = panel.findAll('select')
      await interval!.setValue('weekly')
      await vi.waitFor(() => expect(wrapper.findAll('li')).toHaveLength(2))
      await metric!.setValue('elevation')
      await vi.waitFor(() =>
        expect(wrapper.text()).toContain(i18n.global.t('settings.goals.noMatch.title')),
      )
      await panel.get('button').trigger('click')
      await vi.waitFor(() => expect(wrapper.findAll('li')).toHaveLength(4))
    } finally {
      wrapper.unmount()
      client.clear()
    }
  })

  it('searches the rider directory and keeps account filters and pages consistent', async () => {
    await scope.run(installDemo)
    const query =
      'users?username_contains=RiD&active=true&email_verified=true&pending_approval=false&external_auth=false'
    expect(await get(query)).toMatchObject({
      items: [{ id: riderId, username: 'rider' }],
      total: 1,
    })
    expect(await get('users?username=RIDER')).toMatchObject({ items: [{ id: riderId }] })
    expect(await get(query + '&page_number=2')).toMatchObject({ items: [], total: 1, next: null })
    for (const filter of [
      'username_contains=missing',
      'active=false',
      'email_verified=false',
      'pending_approval=true',
      'external_auth=true',
    ]) {
      expect(await get('users?' + filter)).toMatchObject({ items: [], total: 0 })
    }
    expect(await get('users/' + riderId)).toMatchObject({ id: riderId, username: 'rider' })
  })

  it('uses local activity dates in the user week list, per-sport stats and overview', async () => {
    await scope.run(installDemo)
    const user = 'users/' + riderId
    expect(await get(user + '/activities?' + lastRideDay + '&num_records=200')).toEqual(
      await get('activities?' + lastRideDay + '&num_records=200'),
    )
    const week = await get(user + '/activities/stats?period=week&date=2026-11-30')
    const month = await get(user + '/activities/stats?period=month&date=2026-11-30')
    expect(week).toMatchObject({ bike: { distance: 21431, time: 3706, calories: 0 } })
    expect(month).toMatchObject({ bike: { distance: 212401 } })
    const overview = await get<Schemas['UserProfileOverviewRead']>(
      user + '/overview?date=2026-11-30',
    )
    expect(overview).toMatchObject({
      user: { id: riderId, name: 'Rider' },
      week_stats: week,
      month_stats: month,
      month_activity_count: 8,
    })
    expect(overview.user).not.toHaveProperty('email')
    expect(await get(user + '/activities/stats?date=2025-01-01')).toMatchObject({
      bike: { distance: 0 },
    })
  })

  it('walks recorded feed and job cursors after applying scope, kind and status', async () => {
    record('jobs?num_records=25', {
      items: [
        { id: 'one', kind: 'profile_import', status: 'succeeded' },
        { id: 'two', kind: 'profile_import', status: 'failed' },
        { id: 'three', kind: 'profile_export', status: 'succeeded' },
        { id: 'four', kind: 'profile_import', status: 'succeeded' },
      ],
    })
    await scope.run(installDemo)
    const feed = 'activities/feed?scope=mine&num_records=1'
    const first = await get<Schemas['ActivityFeedPage']>(feed)
    expect(first).toMatchObject({
      items: [{ id: newestId }],
      users: { [riderId]: { name: 'Rider' } },
    })
    expect(first.next_cursor).toBeTruthy()
    const next = await get<Schemas['ActivityFeedPage']>(feed + '&cursor=' + first.next_cursor)
    expect(next.items[0]?.id).toBe('4c700a96-69d0-4e60-8d6e-085ac8a76b4c')
    expect(await get('activities/feed?scope=following')).toEqual({
      items: [],
      num_records: 25,
      next_cursor: null,
      users: {},
    })
    const jobs = 'jobs?kind=profile_import&status=succeeded&num_records=1'
    const page = await get<Schemas['JobPage']>(jobs)
    expect(page).toMatchObject({ items: [{ id: 'one' }], num_records: 1 })
    expect(await get(jobs + '&cursor=' + page.next_cursor)).toMatchObject({
      items: [{ id: 'four' }],
      next_cursor: null,
    })
  })

  it('repaginates nested recorded resources and derives missing pages from the ride detail', async () => {
    await scope.run(installDemo)
    const ride = 'activities/' + newestId + '/'
    expect(await get(ride + 'streams?page_number=2&num_records=1')).toMatchObject({
      items: [{ stream_type: 'power' }],
      total: 7,
      next: 3,
    })
    expect(await get(ride + 'laps?num_records=20&page_number=2')).toMatchObject({
      items: [{ activity_id: newestId }, { activity_id: newestId }],
      total: 22,
      next: null,
    })
    for (const route of [
      ride + 'sets',
      ride + 'workout-steps',
      ride + 'media',
      'activities/4c700a96-69d0-4e60-8d6e-085ac8a76b4c/media',
    ]) {
      expect(await get(route + '?num_records=2')).toMatchObject({ items: [], total: 0 })
    }
    const gears = await get<Schemas['Page_GearRead_']>(
      'gears?nickname_contains=commuter&active=true&gear_type=bike',
    )
    expect(gears).toMatchObject({ items: [{ nickname: 'Commuter Bike' }], total: 1 })
    expect(
      await get('gears/' + gears.items[0]!.id + '/components?active=false&num_records=10'),
    ).toMatchObject({ items: [], total: 0 })
  })

  it('computes Eddington scores per ride type and handles empty windows', async () => {
    await scope.run(installDemo)
    expect(await get('activities/summaries/eddington?type=gravel_ride')).toMatchObject({
      ride_days: 2,
      km: { number: 2 },
      mi: { number: 2 },
    })
    expect(await get('activities/summaries/eddington?type=run')).toMatchObject({
      ride_days: 0,
      km: { number: 0 },
      mi: { number: 0 },
    })
  })

  it('applies date and resting heart rate filters before paging sleep records', async () => {
    record('health/sleep?interval=all_time', {
      items: [
        { date: '2026-12-04', resting_heart_rate: 55 },
        { date: '2026-12-03', resting_heart_rate: null },
        { date: '2026-12-02', resting_heart_rate: 59 },
      ],
    })
    await scope.run(installDemo)
    const query = 'health/sleep?start_date=2026-12-03&num_records=1&has_resting_heart_rate='
    expect(await get(query + 'true')).toMatchObject({ items: [{ date: '2026-12-04' }], total: 1 })
    expect(await get(query + 'false')).toMatchObject({ items: [{ date: '2026-12-03' }], total: 1 })
  })

  it('serves empty list envelopes for the recorded account without linked resources or server logs', async () => {
    await scope.run(installDemo)
    for (const path of [
      'profile/sessions',
      'profile/devices',
      'profile/api-keys',
      'profile/identity-providers',
      'identity-providers',
      'public/idp',
      'activities/exercise-titles',
      ...['sessions', 'api-keys', 'identity-providers'].map(
        (name) => 'users/' + riderId + '/' + name,
      ),
    ]) {
      expect(await get(path + '?page_number=2&num_records=3')).toEqual({
        items: [],
        page: 2,
        num_records: 3,
        total: 0,
        next: null,
      })
    }
    expect(
      await get('server-settings/logs?level=INFO&message_contains=velo&num_records=5'),
    ).toEqual({
      items: [],
      num_records: 5,
      next_cursor: null,
    })
    for (const path of [
      'users/missing/overview?date=2026-12-04',
      'users/missing/activities',
      'activities/missing/laps',
      'gears/missing/components',
    ]) {
      expect((await window.fetch('/api/v1/' + path)).status).toBe(404)
    }
  })

  it('matches gear, both languages and the date in the activity timezone, re-localizing every response', async () => {
    const list: Schemas['Page_ActivitySummaryRead_'] = JSON.parse(recorded(fixtures[baseList]!.f))
    list.items[0]!.gear_id = 'bike-a'
    record(baseList.slice('GET /api/v1/'.length), list)
    await scope.run(installDemo)
    const url = 'activities?' + lastRideDay + '&gear_id=bike-a&name_contains='
    expect(await get(url + 'BaDaChu')).toMatchObject({
      total: 1,
      items: [{ id: newestId, name: latest }],
    })
    expect(await get('activities?gear_id=bike-b')).toMatchObject({ items: [], total: 0 })
    i18n.global.locale.value = 'zh-Hans'
    expect(await get(url + '香山')).toMatchObject({
      total: 1,
      items: [{ name: '香山—八大处爬坡环线' }],
    })
    expect(await get('activities?name_contains=badachu')).toMatchObject({ total: 2 })
    expect(await get('activities?start_date=2026-12-01&end_date=2026-12-01')).toMatchObject({
      total: 0,
    })
  })

  it('updates visible filtered ride names and the gear menu in place when switching locale', async () => {
    vi.stubEnv('VITE_DEMO', 'true')
    await scope.run(installDemo)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { name: 'activities', path: '/activities', component: ActivitiesView },
        { name: 'activity', path: '/activity/:id', component: { render: () => null } },
      ],
    })
    await router.push('/activities?q=badachu')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const pinia = createPinia()
    useAuthStore(pinia).isAuthenticated = true
    let locale!: ReturnType<typeof useLocale>
    const wrapper = mount(
      {
        setup() {
          locale = useLocale()
          return () => h(ActivitiesView)
        },
      },
      {
        attachTo: document.body,
        global: {
          plugins: [i18n, pinia, router, [VueQueryPlugin, { queryClient: client }]],
          stubs: { ActivityRoutePreview: true },
        },
      },
    )
    const links = () => wrapper.findAll('a[href^="/activity/"]').map((link) => link.text())
    try {
      await vi.waitFor(() => expect(links()).toEqual([latest, latest]))
      await wrapper.get('#activity-from-date').setValue('2026-12-01')
      await vi.waitFor(() => expect(links()).toEqual([latest]))
      await locale.setLocale('zh-Hans')
      await flushPromises()
      expect(links()).toEqual(['香山—八大处爬坡环线'])
      const gear = i18n.global.t('activities.list.filters.gear')
      await wrapper.get(`button[aria-label="${gear}"]`).trigger('keydown', { key: 'Enter' })
      await flushPromises()
      const menu = new DOMWrapper(document.body).get('[role="menu"]')
      expect(menu.text()).toContain('通勤车')
      expect(menu.text()).toContain('公路车 · 碳架')
      await locale.setLocale('en')
      await flushPromises()
      expect(links()).toEqual([latest])
      expect(menu.text()).toContain('Commuter Bike')
      expect(menu.text()).toContain('Road Bike · Carbon')
    } finally {
      wrapper.unmount()
      client.clear()
      document.documentElement.removeAttribute('lang')
      document.documentElement.removeAttribute('dir')
      removeStorageItem('locale')
      vi.unstubAllEnvs()
    }
  })

  it('groups explicit date ranges by distinct calendar weeks across month boundaries', async () => {
    await scope.run(installDemo)
    const query = 'activities/summaries?period=week&start_date=2026-11-23&end_date=2026-12-02'
    expect(await get(query)).toMatchObject({
      totals: { activity_count: 4, total_distance: 70733 },
      buckets: [
        { date: '2026-11-23', activity_count: 3, total_distance: 49302 },
        { date: '2026-11-30', activity_count: 1, total_distance: 21431 },
      ],
    })
  })

  it('recomputes heatmap totals and truncation after filtering, limiting and resampling', async () => {
    await scope.run(installDemo)
    const url =
      'activities/heatmap?sport=bike&type=ride&start_date=2026-11-29&end_date=2026-12-02&limit=1&max_points_per_track=20'
    const data = await get<Schemas['HeatmapResponse']>(url)
    expect(data).toMatchObject({
      tracks: [{ id: newestId, name: latest }],
      ride_count: 1,
      total_activities: 1,
      total_distance: 21431,
      total_duration: 3706,
      total_elevation_gain: 353,
      total_points: 20,
      truncated: true,
    })
    expect(data.tracks?.[0]?.points).toHaveLength(20)
    expect(await get('activities/heatmap?sport=run')).toMatchObject({
      tracks: [],
      total_distance: 0,
      total_duration: 0,
      total_elevation_gain: 0,
      total_points: 0,
      truncated: false,
    })
    expect(await get('activities/heatmap?type=gravel_ride&end_date=2026-09-30')).toMatchObject({
      total_activities: 1,
      total_distance: 13845,
      truncated: false,
    })
  })

  it('selects photos by local time and windows that overlap a day, including midnight crossings', async () => {
    record('activities/heatmap/photos', {
      photos: [
        { id: 'old', taken_local: '2026-12-01T20:30:00' },
        { id: 'match', taken_at: '2026-12-01T23:12:00Z', taken_local: '2026-12-02T07:12:00' },
        { id: 'later', taken_at: '2026-12-03T00:01:00Z' },
      ],
      truncated: false,
    })
    record('activities/heatmap/photos/ride-windows', {
      windows: [
        { start_local: '2026-12-01T23:50:00', end_local: '2026-12-02T00:19:00' },
        { start_local: '2026-12-03T00:30:00', end_local: '2026-12-03T02:00:00' },
      ],
    })
    await scope.run(installDemo)
    expect(await get('activities/heatmap/photos?' + lastRideDay)).toMatchObject({
      photos: [{ id: 'match' }],
    })
    expect(await get('activities/heatmap/photos/ride-windows?' + lastRideDay)).toMatchObject({
      windows: [{ start_local: '2026-12-01T23:50:00' }],
    })
  })

  it('derives missing ride windows from the recorded rides in their own timezone', async () => {
    await scope.run(installDemo)
    expect(await get('activities/heatmap/photos/ride-windows?' + lastRideDay)).toMatchObject({
      windows: [{ start_local: '2026-12-02T07:07:00', end_local: '2026-12-02T08:08:46' }],
    })
  })

  it('returns weekly, monthly, yearly and lifetime summaries with the API breakdown fields', async () => {
    await scope.run(installDemo)
    const week = await get<Schemas['WeeklySummaryRead']>(
      'activities/summaries?period=week&date=2026-12-04&type=ride',
    )
    expect(week.breakdown).toHaveLength(7)
    expect(week.breakdown[2]).toMatchObject({
      day_of_week: 2,
      activity_count: 1,
      total_distance: 21431,
    })
    expect(
      await get('activities/summaries?period=month&date=2026-10-07&activity_type=mtb_ride'),
    ).toMatchObject({
      activity_count: 1,
      total_distance: 11212,
      breakdown: [{ week_number: 4, activity_count: 1 }],
      type_breakdown: [{ activity_type: 'mtb_ride', total_distance: 11212 }],
    })
    const year = await get<Schemas['YearlySummaryRead']>(
      'activities/summaries?period=year&year=2026&sport=bike',
    )
    expect(year.breakdown).toHaveLength(12)
    expect(year.breakdown[10]).toMatchObject({
      month_number: 11,
      activity_count: 8,
      total_distance: 212401,
    })
    expect(year.daily).toHaveLength(22)
    expect(await get('activities/summaries?period=lifetime')).toMatchObject({
      activity_count: 22,
      total_distance: 459322,
      breakdown: [{ year_number: 2026, activity_count: 22 }],
    })
  })

  it('computes custom window totals, buckets, calendar, records and sport breakdown including empty windows', async () => {
    await scope.run(installDemo)
    const totals = {
      activity_count: 1,
      total_distance: 21431,
      total_duration: 3706,
      total_elevation_gain: 353,
      total_calories: 0,
    }
    expect(await get('activities/summaries?period=day&sport=bike&' + lastRideDay)).toMatchObject({
      ...totals,
      totals,
      buckets: [{ date: '2026-12-02', ...totals }],
      calendar: [{ date: '2026-12-02', ...totals }],
      sport_breakdown: [{ sport: 'bike', ...totals }],
      highlights: { longest_distance: { activity_id: newestId, name: latest, value: 21431 } },
    })
    expect(await get('activities/summaries?period=year&year=2026&sport=run')).toMatchObject({
      activity_count: 0,
      total_distance: 0,
      totals: { activity_count: 0 },
      daily: [],
      type_breakdown: [],
      calendar: [],
      sport_breakdown: [],
    })
  })

  it.each([
    'summaries?period=month&date=2026-10-01',
    'summaries?period=week&date=2026-11-23',
    'summaries?period=year&year=2026',
    'summaries/training-load?start_date=2026-09-06&end_date=2026-12-04',
  ])('matches the recorded bike-only dataset when recalculating %s', async (path) => {
    await scope.run(installDemo)
    const url = 'activities/' + path
    // Serialize both sides with the browser's JSON rules (the recording contains -0.0).
    const reference = JSON.parse(JSON.stringify(await get(url)))
    expect(await get(url + '&sport=bike')).toMatchObject(reference)
  })

  it('uses only matching loads and days, keeping pre-window fitness and zero-load days', async () => {
    await scope.run(installDemo)
    const url = 'activities/summaries/training-load?start_date=2026-12-02&end_date=2026-12-03'
    expect(await get(url)).toMatchObject({
      start_date: '2026-12-02',
      end_date: '2026-12-03',
      rides_without_load: 0,
      days: [
        { date: '2026-12-02', load: 54.3, fitness: 13.7 },
        { date: '2026-12-03', load: 0 },
      ],
      rides: [{ activity_id: newestId, date: '2026-12-02', name: latest, load: 54.3 }],
    })
    expect(await get(url + '&sport=run')).toMatchObject({
      rides: [],
      days: [
        { load: 0, fitness: 0 },
        { load: 0, fitness: 0 },
      ],
    })
    expect(
      await get('activities/summaries/training-load?start_date=2024-01-01&end_date=2024-01-01'),
    ).toMatchObject({
      days: [{ date: '2024-01-01', load: 0 }],
      rides: [],
    })
    expect(
      (await window.fetch('/api/v1/activities/summaries/training-load?start_date=2000-01-01'))
        .status,
    ).toBe(400)
  })

  it('uses per-ride curves so a narrower window finds its own bests, even if none won the global curve', async () => {
    await scope.run(installDemo)
    const data = await get<Schemas['PowerCurveResponse']>('activities/power-curve?' + lastRideDay)
    expect(data.rides_with_power).toBe(1)
    expect(data.points?.[1]).toMatchObject({
      activity_id: newestId,
      date: '2026-12-02',
      name: latest,
      duration_seconds: 5,
      watts: 614,
    })
    expect(await get('activities/power-curve?sport=run')).toMatchObject({
      rides_with_power: 0,
      points: [],
    })
  })

  it('rebuilds both explorer routes from the selected tracks', async () => {
    await scope.run(installDemo)
    const single = await get<Schemas['ExplorerResponse']>(
      'activities/explorer-tiles?' + lastRideDay,
    )
    const all = await get<Schemas['ExplorerResponse']>('activities/explorer-tiles?sport=bike')
    expect(all).toMatchObject({ rides: 22, tile_count: 149, cluster_size: 4, square_size: 3 })
    expect(single.rides).toBe(1)
    expect(single.tile_count).toBeGreaterThan(0)
    expect(single.tile_count).toBeLessThan(149)
    expect(single.tiles).toHaveLength(single.tile_count)
    expect(await get('activities/heatmap/explorer?' + lastRideDay)).toEqual(single)
    expect(await get('activities/heatmap/explorer?sport=run')).toMatchObject({
      rides: 0,
      tile_count: 0,
      tiles: [],
    })
  })

  it('keeps every recorded sleep entry when the page size changes', async () => {
    record('health/weight?interval=all_time', {
      items: [{ date: '2026-12-03' }, { date: '2026-11-28' }, { date: '2026-11-27' }],
    })
    await scope.run(installDemo)
    const query = 'health/sleep?interval=last_7_days&page_number=1&num_records='
    const recorded = await get<{ items: Schemas['HealthSleepListItem'][] }>(query + '25')
    expect(recorded.items.map((row) => row.date)).toEqual([
      '2026-12-05',
      '2026-12-04',
      '2026-12-03',
      '2026-12-02',
      '2026-12-01',
      '2026-11-30',
      '2026-11-29',
      '2026-11-28',
    ])
    expect(await get(query + '50')).toMatchObject({
      items: recorded.items,
      total: 8,
      num_records: 50,
    })
    expect(await get('health/weight?interval=last_7_days&num_records=50')).toMatchObject({
      items: [{ date: '2026-12-03' }, { date: '2026-11-28' }],
      total: 2,
    })
    const past = '?interval=last_7_days&end_date=2026-11-28'
    expect(await get('health/sleep' + past)).toMatchObject({
      total: 1,
      items: [{ date: '2026-11-28' }],
    })
    expect(await get('health/sleep/chart' + past)).toMatchObject({
      points: [{ date: '2026-11-28' }],
    })
    expect((await window.fetch('/api/v1/health/sleep?start_date=2026-02-29')).status).toBe(422)
    expect(
      (await window.fetch('/api/v1/health/poop/chart?start_date=2026-01-02&end_date=2026-01-01'))
        .status,
    ).toBe(422)
  })

  it('derives a daily movement count from timestamps when only the list was recorded', async () => {
    record('health/poop?interval=all_time', {
      items: [
        { date_time: '2026-12-05T11:00:00Z' },
        { date_time: '2026-12-04T22:00:00Z' },
        { date_time: '2026-11-27T11:00:00Z' },
      ],
    })
    await scope.run(installDemo)
    expect(await get('health/poop/chart')).toEqual({
      bucket: 'day',
      points: [{ date: '2026-12-05', value: 2 }],
    })
  })

  it('buckets a long daily event series by week and filters event lists in the recorded timezone', async () => {
    const points = Array.from({ length: 367 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, 3 + i)).toISOString().slice(0, 10),
      value: 2,
    }))
    record('health/poop/chart?interval=all_time', { bucket: 'day', points })
    record('health/poop?interval=all_time', { items: [{ date_time: '2024-01-02T17:00:00Z' }] })
    await scope.run(installDemo)
    const series = await get<Schemas['HealthChartSeries']>('health/poop/chart?end_date=2025-01-03')
    expect(series.bucket).toBe('week')
    expect(series.points[0]).toEqual({ date: '2024-01-03', value: 2 })
    expect(series.points.at(-1)).toEqual({ date: '2024-12-30', value: 2 })
    expect(await get('health/poop?start_date=2024-01-03')).toMatchObject({ total: 1 })
  })

  it('filters and pages health history at the demo day and returns empty shapes for unrecorded metrics', async () => {
    await scope.run(installDemo)
    expect(
      await get('health/steps?interval=last_30_days&page_number=2&num_records=2'),
    ).toMatchObject({
      total: 7,
      page: 2,
      items: [{ date: '2026-12-03' }, { date: '2026-12-02' }],
      next: 3,
    })
    const chart = await get<Schemas['HealthChartSeries']>(
      'health/sleep/chart?interval=last_30_days',
    )
    expect(chart.points).toHaveLength(8)
    expect(chart.points.at(-1)?.date).toBe('2026-12-05')
    expect(await get('health/unrecorded/chart?interval=last_90_days')).toEqual({
      bucket: 'day',
      points: [],
    })
    expect(await get('health/unrecorded?interval=last_year')).toMatchObject({ total: 0, items: [] })
  })

  it('applies inclusive interval cutoffs to chart points and items before pagination', async () => {
    const samples = ['2026-11-27', '2026-11-28', '2026-12-04', '2026-12-05'].map((date) => ({
      date,
      value: 1,
    }))
    record('health/other/chart?interval=all_time', { bucket: 'day', points: samples })
    record('health/other?interval=all_time', { total: 4, items: samples })
    await scope.run(installDemo)
    expect(await get('health/other/chart?interval=last_7_days')).toEqual({
      bucket: 'day',
      points: samples.slice(1),
    })
    expect(await get('health/other?interval=last_7_days')).toMatchObject({
      total: 3,
      items: samples.slice(1),
    })
  })

  it('does not treat the recorded health targets object as a page of historical readings', async () => {
    await scope.run(installDemo)
    expect(await get('health/targets')).toHaveProperty('steps')
    expect(await get('health/targets?interval=last_year')).toMatchObject({ total: 0, items: [] })
  })

  it('returns localized 404s for missing resources and never writes through the demo', async () => {
    await scope.run(installDemo)
    for (const path of ['activities/nonexistent/detail', 'health/sleep/missing', 'gears/missing']) {
      const response = await window.fetch('/api/v1/' + path)
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({
        detail: 'This item is not part of the demo data',
      })
    }
    i18n.global.locale.value = 'zh-Hant'
    expect(await (await window.fetch('/api/v1/activities/unknown/detail')).json()).toMatchObject({
      detail: '演示数据中没有这一项',
    })
    expect((await window.fetch('/api/v1/activities', { method: 'POST' })).status).toBe(403)
  })
})
