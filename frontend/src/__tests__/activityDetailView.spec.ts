import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { ref } from 'vue'

import { apiFetch } from '@/services/http'
import i18n from '@/i18n'
import ActivityDetailView from '@/features/activities/views/ActivityDetailView.vue'
import { activityUuid, userUuid } from './fixtures/activity'

const { route, currentUser } = vi.hoisted(() => ({
  route: { params: {} as Record<string, unknown> },
  currentUser: { current: null as { id: string } | null },
}))

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: vi.fn<(to: unknown) => Promise<void>>() }),
  RouterLink: { template: '<a><slot /></a>' },
}))
vi.mock('@/services/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/http')>()),
  apiFetch: vi.fn<typeof apiFetch>(),
}))
vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: () => ({ isAuthenticated: ref(true) }),
}))
vi.mock('@/features/auth/stores/auth', () => ({ useAuthStore: () => ({ isAuthenticated: true }) }))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: ref(currentUser.current) }),
}))

const DETAIL_STUBS = {
  ActivityDetailHeader: { template: '<div />' },
  ActivityGallery: { template: '<div />' },
  ActivityGearCard: { template: '<div />' },
  ActivityGradeCard: { template: '<div />' },
  ActivityHrZones: { template: '<div />' },
  ActivityLapsTable: { template: '<div />' },
  ActivityMetricsGrid: { template: '<div />' },
  ActivityElevationProfile: { template: '<div />' },
  ActivityPowerZones: { template: '<div />' },
  ActivityTrainingCard: { template: '<div />' },
  ActivityPrivacyAlerts: { template: '<div />' },
  ActivitySegmentStrip: { template: '<div />' },
  ActivityStreamChart: { template: '<div />' },
  ActivityTrackAnalysis: { template: '<div />' },
  ActivityWorkoutSets: { template: '<div />' },
}

async function mountView(stubs: Record<string, boolean | { template: string }> = {}) {
  const wrapper = mount(ActivityDetailView, {
    global: {
      plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      stubs,
    },
  })
  await flushPromises()
  return wrapper
}

describe('ActivityDetailView', () => {
  beforeEach(() => {
    currentUser.current = null
    window.env = undefined
    window.velotraceDesktop = undefined
    vi.mocked(apiFetch).mockReset()
  })

  afterEach(() => {
    window.env = undefined
    window.velotraceDesktop = undefined
    vi.unstubAllGlobals()
  })

  it.each(['1', 'abc'])(
    'shows the not-found state without a request when the id %s is not a UUID',
    async (id) => {
      route.params = { id }

      const wrapper = await mountView()

      expect(wrapper.text()).toContain(i18n.global.t('activities.notFound.title'))
      expect(apiFetch).not.toHaveBeenCalled()
    },
  )

  it('exposes a cold-start VeloCut button in desktop mode when VeloCut is installed but not running', async () => {
    const id = activityUuid(4)
    const ownerId = userUuid(7)
    route.params = { id }
    currentUser.current = { id: ownerId }
    window.env = { DESKTOP: '1', VELOTRACE_HOST: 'http://127.0.0.1:9876' }
    const openVeloCut = vi.fn<(peerPath: string) => Promise<boolean>>().mockResolvedValue(true)
    window.velotraceDesktop = {
      hasVeloCutInstalled: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      openVeloCut,
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ ready: true, velocut_url: null }), { status: 200 }),
        ),
    )
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path === `/activities/${id}/detail`) {
        return {
          activity: {
            id,
            user_id: ownerId,
            version: 1,
            name: 'Morning ride',
            activity_type: 'ride',
            distance: 15000,
            is_hidden: false,
            visibility: 'public',
          },
          laps: { items: [], next: null },
          sets: { items: [], next: null },
          workout_steps: { items: [], next: null },
          owner: null,
        }
      }
      return { items: [], next: null }
    })

    const wrapper = await mountView(DETAIL_STUBS)
    const button = wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.openInVelocut')))
    expect(button).toBeDefined()

    await button!.trigger('click')
    await flushPromises()

    expect(openVeloCut).toHaveBeenCalledWith(`/?velotrace_activity=${id}`)
  })

  it('keeps the VeloCut button hidden in non-desktop web mode when VELOCUT_URL is unset', async () => {
    const id = activityUuid(5)
    const ownerId = userUuid(7)
    route.params = { id }
    currentUser.current = { id: ownerId }
    window.env = undefined
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path === `/activities/${id}/detail`) {
        return {
          activity: {
            id,
            user_id: ownerId,
            version: 1,
            name: 'Evening ride',
            activity_type: 'ride',
            distance: 10000,
            is_hidden: false,
            visibility: 'public',
          },
          laps: { items: [], next: null },
          sets: { items: [], next: null },
          workout_steps: { items: [], next: null },
          owner: null,
        }
      }
      return { items: [], next: null }
    })

    const wrapper = await mountView(DETAIL_STUBS)
    expect(wrapper.text()).not.toContain(i18n.global.t('activities.openInVelocut'))
  })
})
