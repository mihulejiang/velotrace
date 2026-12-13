import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { defineComponent, h, ref } from 'vue'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import i18n from '@/i18n'
import HomePeriodCard from '@/features/home/components/HomePeriodCard.vue'
import { fetchActivitySummary } from '@/features/summary/services/summary'
import type { ActivitySummary } from '@/features/summary/types'
import { currentWeekAnchor, currentYear, weekStart } from '@/features/summary/utils/period'
import { authedPinia } from './fixtures/authedPinia'

vi.mock('@/features/summary/services/summary', () => ({
  fetchActivitySummary: vi.fn<typeof fetchActivitySummary>(),
}))

function summary(totalDistance: number): ActivitySummary {
  const totals = {
    totalDistance,
    totalDuration: 3600,
    totalCalories: 150,
    totalElevationGain: 100,
    activityCount: totalDistance === 0 ? 0 : 1,
  }
  return { totals, breakdown: [{ ...totals, bucket: 1 }], daily: [], typeBreakdown: [] }
}

function mountCard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return mount(HomePeriodCard, {
    props: { units: 'metric', firstDayOfWeek: 'sunday' },
    global: {
      plugins: [i18n, authedPinia(), [VueQueryPlugin, { queryClient }]],
      stubs: { RouterLink: RouterLinkStub },
    },
  })
}

const fetchSummary = vi.mocked(fetchActivitySummary)
afterEach(() => {
  fetchSummary.mockReset()
})

describe('Home period switcher', () => {
  it('does not relabel the previous breakdown while a different period loads', async () => {
    const period = ref<'week' | 'year'>('week')
    let resolveYear!: (value: ActivitySummary) => void
    const year = new Promise<ActivitySummary>((resolve) => {
      resolveYear = resolve
    })
    fetchSummary.mockResolvedValueOnce(summary(12500)).mockReturnValueOnce(year)
    const wrapper = mount(
      defineComponent({
        setup() {
          const current = useActivitySummaryQuery(period, {})
          return () =>
            h('div', current.isPending.value ? 'pending' : current.data.value?.totals.totalDistance)
        },
      }),
      {
        global: { plugins: [authedPinia(), [VueQueryPlugin, { queryClient: new QueryClient() }]] },
      },
    )
    await flushPromises()
    expect(wrapper.text()).toBe('12500')
    period.value = 'year'
    await flushPromises()
    expect(wrapper.text()).toBe('pending')
    resolveYear(summary(180000))
    await flushPromises()
    expect(wrapper.text()).toBe('180000')
    wrapper.unmount()
  })

  it('loads the selected period, respects week settings and links to matching stats', async () => {
    fetchSummary.mockResolvedValueOnce(summary(12500)).mockResolvedValueOnce(summary(10000))
    const wrapper = mountCard()
    await flushPromises()
    expect(fetchSummary.mock.calls.map(([view]) => view)).toEqual(['week', 'week'])
    expect(fetchSummary.mock.calls[0]?.[1]?.date).toBe(weekStart(currentWeekAnchor(), 'sunday'))
    expect(wrapper.text()).toContain('12.50')
    expect(wrapper.text()).toContain('1 ride · 1.0 h')
    expect(wrapper.text()).toContain('+25%')
    const buttons = wrapper.findAll('[role="group"] button')
    expect(buttons).toHaveLength(3)
    let resolveMonth!: (value: ActivitySummary) => void
    const month = new Promise<ActivitySummary>((resolve) => {
      resolveMonth = resolve
    })
    fetchSummary.mockReturnValueOnce(month).mockResolvedValueOnce(summary(0))
    await buttons[1]!.trigger('click')
    expect(wrapper.emitted('update:period')).toEqual([['month']])
    await flushPromises()
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('12.50')
    resolveMonth(summary(45000))
    await flushPromises()
    expect(wrapper.text()).toContain('45.00')
    expect(wrapper.text()).not.toContain('%')
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toMatchObject({
      query: { viewType: 'month' },
    })
    fetchSummary.mockResolvedValueOnce(summary(150000))
    await buttons[2]!.trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toMatchObject({
      query: { viewType: 'year', year: String(currentYear()) },
    })
    expect(wrapper.text()).toContain(i18n.global.t('home.year.bestMonth'))
    expect(wrapper.find('[role="img"]').exists()).toBe(true)
    expect(fetchSummary.mock.calls.map(([view]) => view)).toEqual([
      'week',
      'week',
      'month',
      'month',
      'year',
    ])
    wrapper.unmount()
  })

  it('offers a retry and keeps the switcher available for an empty period', async () => {
    fetchSummary.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(summary(0))
    const wrapper = mountCard()
    await flushPromises()
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(i18n.global.t('home.stats.empty'))
    expect(wrapper.findAll('[role="group"] button')).toHaveLength(3)
    wrapper.unmount()
  })
})
