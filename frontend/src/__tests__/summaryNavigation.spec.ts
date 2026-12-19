import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { computed, ref, type Ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import SummaryView from '@/features/summary/views/SummaryView.vue'
import SummaryTrendPanel from '@/features/summary/components/SummaryTrendPanel.vue'
import SummaryRideHighlights from '@/features/summary/components/SummaryRideHighlights.vue'
import SummaryAnalyticsCharts from '@/features/summary/components/SummaryAnalyticsCharts.vue'
import { apiFetch } from '@/services/http'
import type { ActivityListFilters } from '@/features/activities/services/activities'
import { authedPinia } from './fixtures/authedPinia'

const query = { viewType: 'month', month: '2026-11', type: 'ride' }
const replace = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
let filters: Ref<ActivityListFilters>
vi.mock('vue-router', () => ({
  useRoute: () => ({ query }),
  useRouter: () => ({ replace }),
  RouterLink: { name: 'RouterLink', props: ['to'], template: '<a><slot /></a>' },
}))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: ref({ id: 'viewer', firstDayOfWeek: 'monday' }) }),
}))
vi.mock('@/features/config/composables/useRecordsPerPage', () => ({
  useRecordsPerPage: () => ({ recordsPerPage: ref(25) }),
}))
vi.mock('@/services/http', async (original) => ({
  ...(await original<typeof import('@/services/http')>()),
  apiFetch: vi.fn<typeof apiFetch>().mockResolvedValue({ rides: [] }),
}))
vi.mock('@/features/activities/composables/useActivities', () => ({
  useUserActivityTypesQuery: () => ({ data: ref(['ride']) }),
  useUserActivitiesQuery: (
    _id: unknown,
    _page: unknown,
    _count: unknown,
    params: Ref<ActivityListFilters>,
  ) => {
    filters = params
    return {
      data: computed(() => ({
        records: [],
        total: params.value.endDate === '2026-11-01' ? 0 : 1,
      })),
      isPending: ref(false),
      isError: ref(false),
      isPlaceholderData: ref(false),
    }
  },
}))
vi.mock('@/features/summary/composables/useSummary', () => ({
  useActivitySummaryQuery: () => ({
    data: computed(() => ({
      totals: { activityCount: 2, totalDistance: 200 },
      breakdown: [2, 5].map((bucket) => ({ bucket, totalDistance: 100, activityCount: 1 })),
      typeBreakdown: [],
      daily: [],
    })),
    isPending: ref(false),
    isError: ref(false),
  }),
}))

function load() {
  return mount(SummaryView, {
    shallow: true,
    global: {
      plugins: [i18n, authedPinia(), [VueQueryPlugin, { queryClient: new QueryClient() }]],
      stubs: {
        RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' },
        Button: { template: '<button><slot /></button>' },
        ListPanel: { template: '<section><slot name="header"/></section>' },
      },
    },
  })
}

describe('summary drill-down', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(apiFetch).mockReset().mockResolvedValue({ rides: [] })
  })
  it('reserves the daily breakdown while showing the available totals and trend', async () => {
    let finish!: () => void
    vi.mocked(apiFetch).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return { rides: [] }
    })
    const wrapper = load()
    await flushPromises()
    expect(wrapper.findComponent(SummaryTrendPanel).exists()).toBe(true)
    expect(wrapper.find('[aria-busy=true]').exists()).toBe(true)
    finish()
    await flushPromises()
    expect(wrapper.find('[aria-busy=true]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('uses the 1001st ride in every highlight and the performance chart', async () => {
    const rides = Array.from({ length: 1001 }, (_, i) => ({
      id: String(i),
      start_time: '2026-11-23T01:00:00Z',
      distance: 1000 + i,
      average_speed: 1 + i / 100,
      total_timer_time: 3600 + i,
      elevation_gain: i,
    }))
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path.startsWith('/activities/summaries/performance?'))
        return {
          rides,
          ranking: {
            distance: ['1000', '999', '998', '997', '996', '995'],
            fastest: '1000',
            climbiest: '1000',
            longest_time: '1000',
          },
        }
      const page = Number(new URL(path, 'http://local').searchParams.get('page') ?? '1')
      return { items: rides.slice((page - 1) * 200, page * 200), total: rides.length }
    })
    const wrapper = load()
    await flushPromises()
    const points = wrapper.getComponent(SummaryRideHighlights).props('activities')
    expect(points).toHaveLength(1001)
    const highlights = wrapper.getComponent(SummaryRideHighlights)
    expect(highlights.props('leaders').map((r) => r.id)).toEqual([
      '1000',
      '999',
      '998',
      '997',
      '996',
      '995',
    ])
    expect(Object.values(highlights.props('records')).map((ride) => ride?.id)).toEqual(
      Array(4).fill('1000'),
    )
    expect(wrapper.getComponent(SummaryAnalyticsCharts).props('activities')).toBe(points)
    expect(apiFetch).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('leaves the selected range clearable without empty map and film links', async () => {
    vi.setSystemTime(new Date(2026, 11, 12))
    const wrapper = load()
    await flushPromises()
    wrapper.getComponent(SummaryTrendPanel).vm.$emit('update:focus', 0)
    await flushPromises()
    expect(filters.value.endDate).toBe('2026-11-01')
    expect(wrapper.find('[data-clear-period]').exists()).toBe(true)
    expect(wrapper.findAll('a[data-to]')).toHaveLength(0)
    wrapper.unmount()
  })

  it('offers no range recap for the lifetime view, which has no dates to pass', async () => {
    vi.setSystemTime(new Date(2026, 11, 12))
    const saved = { ...query }
    Object.assign(query, { viewType: 'lifetime' })
    const wrapper = load()
    await flushPromises()
    const routes = wrapper
      .findAll('a[data-to]')
      .map((link) => JSON.parse(link.attributes('data-to')!).name)
    expect(routes).toContain('heatmap')
    expect(routes).not.toContain('recap-film')
    expect(apiFetch).not.toHaveBeenCalled()
    wrapper.unmount()
    Object.assign(query, saved)
  })

  it('formats the selected month in the active app language', async () => {
    vi.setSystemTime(new Date(2026, 11, 12))
    const wrapper = load()
    await flushPromises()
    expect(wrapper.get('time[datetime="2026-11"]').text()).toBe('November 2026')
    expect(wrapper.text()).toContain(i18n.global.t('summary.period.monthRecap'))
    wrapper.unmount()
  })

  it('narrows only the list and forwards the selected local dates to the map and recap', async () => {
    vi.setSystemTime(new Date(2026, 11, 12))
    const wrapper = load()
    await flushPromises()
    expect(filters.value.startDate).toBe('2026-11-01')
    const chart = wrapper.getComponent(SummaryTrendPanel)
    const rows = chart.props('rows')
    expect(rows.map((r) => r.bucket)).toEqual([1, 2, 3, 4, 5, 6])
    expect(rows[3]?.activityCount).toBe(0)
    chart.vm.$emit('update:focus', 4)
    await flushPromises()
    expect(filters.value).toMatchObject({
      startDate: '2026-11-23',
      endDate: '2026-11-29',
      type: 'ride',
      isHidden: false,
    })
    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch).toHaveBeenCalledWith(
      '/activities/summaries/performance?start_date=2026-11-01&end_date=2026-11-30&type=ride',
      expect.anything(),
    )
    const routes = wrapper
      .findAll('a[data-to]')
      .map((link) => JSON.parse(link.attributes('data-to')!))
    const dates = { from: '2026-11-23', to: '2026-11-29', type: 'ride' }
    expect(routes).toContainEqual({
      name: 'heatmap',
      query: { range: 'custom', mode: 'lines', ...dates },
    })
    expect(routes).toContainEqual({ name: 'recap-film', query: { mode: 'range', ...dates } })
    expect(wrapper.text()).toContain(i18n.global.t('summary.period.rideRecap'))
    expect(replace).toHaveBeenLastCalledWith({ query: { ...query, bucket: '5' } })
    await wrapper.get('[data-clear-period]').trigger('click')
    expect(filters.value.startDate).toBe('2026-11-01')
    wrapper.unmount()
  })
})
