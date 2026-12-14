import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { computed, ref, type Ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import SummaryView from '@/features/summary/views/SummaryView.vue'
import SummaryTrendPanel from '@/features/summary/components/SummaryTrendPanel.vue'
import {
  fetchUserActivitiesPage,
  type ActivityListFilters,
} from '@/features/activities/services/activities'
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
vi.mock('@/features/activities/services/activities', async (original) => ({
  ...(await original<typeof import('@/features/activities/services/activities')>()),
  fetchUserActivitiesPage: vi
    .fn<typeof fetchUserActivitiesPage>()
    .mockResolvedValue({ records: [], total: 0 }),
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
        total: params.value.startDate === '2026-11-23' ? 1 : 0,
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
        RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)" />' },
        Button: { template: '<button><slot /></button>' },
        ListPanel: { template: '<section><slot name="header"/></section>' },
      },
    },
  })
}

describe('summary drill-down', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  it('reserves the daily breakdown while showing the available totals and trend', async () => {
    let finish!: () => void
    vi.mocked(fetchUserActivitiesPage).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return { records: [], total: 0 }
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
    vi.mocked(fetchUserActivitiesPage).mockResolvedValueOnce({ records: [], total: 3 })
    const wrapper = load()
    await flushPromises()
    const routes = wrapper
      .findAll('a[data-to]')
      .map((link) => JSON.parse(link.attributes('data-to')!).name)
    expect(routes).toContain('heatmap')
    expect(routes).not.toContain('recap-film')
    wrapper.unmount()
    Object.assign(query, saved)
  })

  it('formats the selected month in the active app language', async () => {
    vi.setSystemTime(new Date(2026, 11, 12))
    const wrapper = load()
    await flushPromises()
    expect(wrapper.get('time[datetime="2026-11"]').text()).toBe('November 2026')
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
    })
    expect(
      vi.mocked(fetchUserActivitiesPage).mock.calls.map(([args]) => args.filters?.startDate),
    ).toEqual(['2026-11-01'])
    const routes = wrapper
      .findAll('a[data-to]')
      .map((link) => JSON.parse(link.attributes('data-to')!))
    const dates = { from: '2026-11-23', to: '2026-11-29', type: 'ride' }
    expect(routes).toContainEqual({
      name: 'heatmap',
      query: { range: 'custom', mode: 'lines', ...dates },
    })
    expect(routes).toContainEqual({ name: 'recap-film', query: { mode: 'range', ...dates } })
    expect(replace).toHaveBeenLastCalledWith({ query: { ...query, bucket: '5' } })
    await wrapper.get('[data-clear-period]').trigger('click')
    expect(filters.value.startDate).toBe('2026-11-01')
    wrapper.unmount()
  })
})
