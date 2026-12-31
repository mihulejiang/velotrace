import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import { Award, Mountain } from '@lucide/vue'
import i18n from '@/i18n'
import HomeActivityCard from '@/features/home/components/HomeActivityCard.vue'
import { fetchEffortPreview } from '@/features/activities/services/activities'
import { fetchRoutePreview } from '@/features/heatmap/services/heatmap'
import { makeActivitySummary, userUuid } from './fixtures/activity'

enableAutoUnmount(afterEach)

const viewer = userUuid(7)

vi.mock('vue-router', () => ({
  RouterLink: { template: '<a href="#" @click.prevent><slot /></a>' },
  useRouter: () => ({ push: vi.fn<() => Promise<void>>() }),
}))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: computed(() => ({ id: viewer, name: 'Rider' })) }),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useActivityOwnerQuery: () => ({ data: ref(null) }),
}))
vi.mock('@/features/heatmap/services/heatmap', () => ({
  fetchRoutePreview: vi.fn<typeof fetchRoutePreview>(),
}))
vi.mock('@/features/activities/services/activities', async (original) => ({
  ...(await original<typeof import('@/features/activities/services/activities')>()),
  fetchEffortPreview: vi.fn<typeof fetchEffortPreview>(),
}))

const indoorRide = makeActivitySummary({
  activityType: 'indoor_ride',
  name: 'Workout',
  averagePower: 127,
  averageHr: 143,
  elevationGain: 0,
})

async function mountCard(activity = indoorRide) {
  const wrapper = mount(HomeActivityCard, {
    props: { activity, units: 'metric', currentUserId: viewer },
    global: {
      plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      stubs: { ActivityRoutePreview: true, ActivityGallery: true, ActivityActionsMenu: true },
    },
  })
  await flushPromises()
  return wrapper
}

describe('HomeActivityCard for a ride without a route', () => {
  it('shows only the excluded badge even with public visibility', async () => {
    vi.mocked(fetchRoutePreview).mockResolvedValue([])
    vi.mocked(fetchEffortPreview).mockResolvedValue({ power: [], heartRate: [] })
    const card = await mountCard({ ...indoorRide, visibility: 'public', isHidden: true })
    expect(card.text()).toContain(i18n.global.t('activities.hidden'))
    expect(card.text()).not.toContain(i18n.global.t('activities.visibility.public'))
  })

  it('names an indoor ride and leads with power and heart rate instead of a zero climb', async () => {
    vi.mocked(fetchRoutePreview).mockResolvedValue([])
    vi.mocked(fetchEffortPreview).mockResolvedValue({ power: [], heartRate: [] })

    const wrapper = await mountCard()

    expect(wrapper.text()).toContain(i18n.global.t('activities.types.indoorRide'))
    const labels = wrapper.findAll('dt').map((dt) => dt.text())
    expect(labels).toContain(i18n.global.t('activities.metrics.avgPower'))
    expect(labels).toContain(i18n.global.t('activities.metrics.avgHr'))
    expect(labels).not.toContain(i18n.global.t('activities.metrics.elevationGain'))
  })

  it('draws the power and heart-rate outline where the map would be', async () => {
    vi.mocked(fetchRoutePreview).mockResolvedValue([])
    vi.mocked(fetchEffortPreview).mockResolvedValue({
      power: [100, 180, null, 150],
      heartRate: [120, 140, 150, 145],
    })

    const wrapper = await mountCard()

    expect(fetchEffortPreview).toHaveBeenCalledWith(indoorRide.id, expect.anything())
    const outline = wrapper.find('svg[role="img"]')
    expect(outline.exists()).toBe(true)
    // The dropout splits the power line into two runs.
    expect(
      outline.findAll('path').map((p) => (p.attributes('d') ?? '').split('M').length - 1),
    ).toEqual([1, 2])
    expect(wrapper.find('.ride-overview').classes()).toContain('mapped')
  })

  it('separates achievement medals from month share and omits both on excluded rides', async () => {
    vi.mocked(fetchRoutePreview).mockResolvedValue([])
    vi.mocked(fetchEffortPreview).mockResolvedValue({ power: [], heartRate: [] })
    const activity = {
      ...indoorRide,
      activityType: 'ride' as const,
      userId: viewer,
      distance: 100_000,
      elevationGain: 1000,
    }
    const card = await mountCard(activity)
    await card.setProps({ featured: true, monthDistance: 200_000 })
    expect(card.get('[data-milestone]').text()).toBe(i18n.global.t('home.creation.century'))
    expect(card.findComponent(Award).exists()).toBe(true)
    expect(card.findComponent(Mountain).exists()).toBe(false)
    await card.setProps({ activity: { ...activity, distance: 99_999 } })
    expect(card.get('[data-milestone]').text()).toBe(i18n.global.t('home.creation.ascent'))
    expect(card.findComponent(Mountain).exists()).toBe(true)
    await card.setProps({ activity: { ...activity, distance: 50_000, elevationGain: 999 } })
    expect(card.get('[data-milestone]').text()).toContain('25%')
    expect(card.findComponent(Award).exists()).toBe(false)
    expect(card.get('circle[stroke-dasharray]').attributes('stroke-dasharray')).toBe('25 100')
    await card.setProps({ activity: { ...activity, isHidden: true } })
    expect(card.get('[data-milestone]').text()).toBe(i18n.global.t('home.creation.studioHint'))
    expect(card.find('circle[stroke-dasharray]').exists()).toBe(false)
    expect(card.findComponent(Award).exists()).toBe(false)
  })

  it('asks for no outline when the ride has a route', async () => {
    vi.mocked(fetchEffortPreview).mockClear()
    vi.mocked(fetchRoutePreview).mockResolvedValue([
      [0, 0],
      [1, 1],
    ])

    await mountCard({ ...indoorRide, activityType: 'ride' })

    expect(fetchEffortPreview).not.toHaveBeenCalled()
  })
})
