import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { ref } from 'vue'

import { apiFetch } from '@/services/http'
import i18n from '@/i18n'
import ActivityDetailHeader from '@/features/activities/components/ActivityDetailHeader.vue'
import ActivityDetailView from '@/features/activities/views/ActivityDetailView.vue'
import { isVeloRealmActivity } from '@/features/activities/utils/activityType'
import { activityUuid, makeActivity, userUuid } from './fixtures/activity'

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

const passthrough = { template: '<div><slot /></div>' }
const DETAIL_STUBS = {
  DropdownMenu: passthrough,
  DropdownMenuTrigger: passthrough,
  DropdownMenuContent: passthrough,
  DropdownMenuItem: {
    template: '<button type="button" @click="$emit(\'select\')"><slot /></button>',
  },
  ActivityDetailHeader: { template: '<div />' },
  ActivityGallery: { template: '<div class="ride-gallery" />' },
  ActivityGearCard: { template: '<div />' },
  ActivityGradeCard: { template: '<div />' },
  ActivityHrZones: { template: '<div />' },
  ActivityLapsTable: { template: '<div />' },
  ActivityMetricsGrid: { template: '<div class="metrics" />' },
  ActivityElevationProfile: { template: '<div />' },
  ActivityPowerZones: { template: '<div />' },
  ActivityTrainingCard: { template: '<div />' },
  ActivityPrivacyAlerts: { template: '<div />' },
  ActivitySegmentStrip: { template: '<div />' },
  ActivityStreamChart: { template: '<div />' },
  ActivityTrackAnalysis: { template: '<div class="analysis" />' },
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

  it('separates overview and analysis, and reuses the map when leaving replay', async () => {
    const id = activityUuid(22)
    route.params = { id }
    currentUser.current = { id: userUuid(7) }
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path === `/activities/${id}/detail`)
        return {
          activity: {
            id,
            user_id: userUuid(7),
            name: 'Hill climb',
            activity_type: 'ride',
            distance: 20000,
            version: 1,
            visibility: 'public',
          },
          owner: null,
          laps: { items: [], next: null },
          sets: { items: [], next: null },
          workout_steps: { items: [], next: null },
        }
      if (path.startsWith(`/activities/${id}/streams`))
        return {
          items: [
            {
              id: activityUuid(61),
              stream_type: 'map',
              stream_waypoints: [
                { lat: 31.23, lon: 121.47 },
                { lat: 31.24, lon: 121.48 },
              ],
              zone_percentages: null,
            },
          ],
          next: null,
        }
      return { items: [], next: null }
    })
    const wrapper = await mountView(DETAIL_STUBS)
    expect(wrapper.find('.metrics').exists()).toBe(true)
    expect(wrapper.find('.analysis').exists()).toBe(false)
    const map = wrapper.get('.ride-gallery').element
    const analysis = wrapper
      .findAll('[role=tab]')
      .find((b) => b.text() === i18n.global.t('activities.track.tabAnalysis'))!
    await analysis.trigger('mousedown', { button: 0 })
    await flushPromises()
    expect(wrapper.find('.analysis').exists()).toBe(true)
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    expect(document.querySelector('[role=dialog] .ride-gallery')).toBe(map)
    expect(map.getAttribute('replay')).toBe('true')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(wrapper.get('.ride-gallery').element).toBe(map)
    expect(wrapper.find('.analysis').exists()).toBe(true)
    wrapper.unmount()
  })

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

  it('exposes the VeloRealm indoor replay button in desktop mode when VeloRealm is installed and GPS exists', async () => {
    const id = activityUuid(6)
    const ownerId = userUuid(7)
    route.params = { id }
    currentUser.current = { id: ownerId }
    window.env = { DESKTOP: '1', VELOTRACE_HOST: 'http://127.0.0.1:9876' }
    const openVeloRealm = vi.fn<(activityId?: string) => Promise<boolean>>().mockResolvedValue(true)
    window.velotraceDesktop = {
      hasVeloCutInstalled: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
      openVeloCut: vi.fn<(peerPath: string) => Promise<boolean>>().mockResolvedValue(false),
      hasVeloRealmInstalled: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      openVeloRealm,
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
            name: 'Hill climb',
            activity_type: 'ride',
            distance: 25000,
            is_hidden: false,
            visibility: 'public',
          },
          laps: { items: [], next: null },
          sets: { items: [], next: null },
          workout_steps: { items: [], next: null },
          owner: null,
        }
      }
      if (path.startsWith(`/activities/${id}/streams`)) {
        return {
          items: [
            {
              id: activityUuid(61),
              stream_type: 'map',
              stream_waypoints: [
                { time: '2026-06-20T08:00:00', lat: 31.23, lon: 121.47 },
                { time: '2026-06-20T08:01:00', lat: 31.24, lon: 121.48 },
              ],
              zone_percentages: null,
            },
          ],
          next: null,
        }
      }
      return { items: [], next: null }
    })

    const wrapper = await mountView(DETAIL_STUBS)
    const button = wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.replayInVeloRealm')))
    expect(button).toBeDefined()

    await button!.trigger('click')
    await flushPromises()

    expect(openVeloRealm).toHaveBeenCalledWith(id)
  })

  it('hides the VeloRealm indoor replay button when the activity has no GPS route', async () => {
    const id = activityUuid(7)
    const ownerId = userUuid(7)
    route.params = { id }
    currentUser.current = { id: ownerId }
    window.env = { DESKTOP: '1', VELOTRACE_HOST: 'http://127.0.0.1:9876' }
    window.velotraceDesktop = {
      hasVeloCutInstalled: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
      openVeloCut: vi.fn<(peerPath: string) => Promise<boolean>>().mockResolvedValue(false),
      hasVeloRealmInstalled: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      openVeloRealm: vi.fn<(activityId?: string) => Promise<boolean>>().mockResolvedValue(true),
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
            name: 'Trainer workout',
            activity_type: 'indoor_ride',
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
    expect(wrapper.text()).not.toContain(i18n.global.t('activities.replayInVeloRealm'))
    expect(wrapper.find('button[aria-haspopup="dialog"]').exists()).toBe(false)
  })
})

describe('VeloRealm source recognition and header badge', () => {
  afterEach(() => {
    window.env = undefined
    window.velotraceDesktop = undefined
  })

  it('recognizes explicit VeloRealm tracker metadata and legacy development indoor/virtual rides', () => {
    expect(
      isVeloRealmActivity(
        makeActivity({
          activityType: 'ride',
          trackerManufacturer: 'VeloRealm',
          trackerModel: null,
        }),
      ),
    ).toBe(true)
    expect(
      isVeloRealmActivity(
        makeActivity({
          activityType: 'ride',
          trackerManufacturer: null,
          trackerModel: 'VeloRealm',
        }),
      ),
    ).toBe(true)
    expect(
      isVeloRealmActivity(
        makeActivity({
          activityType: 'virtual_ride',
          trackerManufacturer: 'development',
          trackerModel: '0',
        }),
      ),
    ).toBe(true)
    expect(
      isVeloRealmActivity(
        makeActivity({
          activityType: 'indoor_ride',
          trackerManufacturer: '255',
          trackerModel: '0',
        }),
      ),
    ).toBe(true)
    expect(
      isVeloRealmActivity(
        makeActivity({
          activityType: 'ride',
          trackerManufacturer: 'development',
          trackerModel: '0',
        }),
      ),
    ).toBe(false)
    expect(
      isVeloRealmActivity(
        makeActivity({
          activityType: 'virtual_ride',
          trackerManufacturer: 'garmin',
          trackerModel: 'edge_840',
        }),
      ),
    ).toBe(false)
  })

  it('renders a clickable VeloRealm source badge in desktop mode when VeloRealm is installed', async () => {
    const openVeloRealm = vi.fn<(activityId?: string) => Promise<boolean>>().mockResolvedValue(true)
    window.env = { DESKTOP: '1' }
    window.velotraceDesktop = {
      hasVeloCutInstalled: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
      openVeloCut: vi.fn<(peerPath: string) => Promise<boolean>>().mockResolvedValue(false),
      hasVeloRealmInstalled: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      openVeloRealm,
    }

    const wrapper = mount(ActivityDetailHeader, {
      props: {
        activity: makeActivity({
          activityType: 'virtual_ride',
          trackerManufacturer: 'VeloRealm',
          trackerModel: 'VeloRealm',
        }),
        units: 'metric',
        currentUserId: userUuid(7),
      },
      global: {
        plugins: [i18n],
        stubs: {
          ActivityActionsMenu: { template: '<div />' },
          SafeHtml: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    const badgeButton = wrapper
      .findAll('button')
      .find((b) => b.text().trim() === i18n.global.t('activities.sourceVeloRealm'))
    expect(badgeButton).toBeDefined()

    await badgeButton!.trigger('click')
    await flushPromises()

    expect(openVeloRealm).toHaveBeenCalledWith(undefined)
  })

  it('renders a static VeloRealm source badge outside desktop mode', async () => {
    window.env = undefined

    const wrapper = mount(ActivityDetailHeader, {
      props: {
        activity: makeActivity({
          activityType: 'virtual_ride',
          trackerManufacturer: 'development',
          trackerModel: '0',
        }),
        units: 'metric',
        currentUserId: userUuid(7),
      },
      global: {
        plugins: [i18n],
        stubs: {
          ActivityActionsMenu: { template: '<div />' },
          SafeHtml: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain(i18n.global.t('activities.sourceVeloRealm'))
    expect(
      wrapper
        .findAll('button')
        .find((b) => b.text().trim() === i18n.global.t('activities.sourceVeloRealm')),
    ).toBeUndefined()
  })
})
