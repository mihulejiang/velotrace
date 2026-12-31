import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { ref } from 'vue'
import type { Router } from 'vue-router'

import { apiFetch } from '@/services/http'
import { registerBackHandler } from '@/lib/nativeBack'
import { inheritedRideView } from '@/utils/rideMapView'
import i18n from '@/i18n'
import ActivityDetailHeader from '@/features/activities/components/ActivityDetailHeader.vue'
import ActivityPrivacyAlerts from '@/features/activities/components/ActivityPrivacyAlerts.vue'
import { queryKeys } from '@/services/queryKeys'
import ActivityDetailView from '@/features/activities/views/ActivityDetailView.vue'
import { isVeloRealmActivity } from '@/features/activities/utils/activityType'
import { activityUuid, makeActivity, userUuid } from './fixtures/activity'

const { route, router, currentUser } = vi.hoisted(() => ({
  route: { params: {} as Record<string, unknown>, query: {} as Record<string, string>, hash: '' },
  router: {
    push: vi.fn<Router['push']>(),
    replace: vi.fn<Router['replace']>(),
    back: vi.fn<Router['back']>(),
  },
  currentUser: { current: null as { id: string } | null },
}))

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => router,
  RouterLink: { name: 'RouterLink', props: ['to'], template: '<a><slot /></a>' },
}))
vi.mock('@/utils/rideMapView', () => ({ inheritedRideView: vi.fn<typeof inheritedRideView>() }))
vi.mock('@/lib/nativeBack', () => ({ registerBackHandler: vi.fn<typeof registerBackHandler>() }))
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
  ActivityRoutePreview: { template: '<div class="route-preview" />' },
  DropdownMenu: passthrough,
  DropdownMenuTrigger: passthrough,
  DropdownMenuContent: passthrough,
  DropdownMenuItem: {
    template: '<button type="button" @click="$emit(\'select\')"><slot /></button>',
  },
  ActivityDetailHeader: { template: '<div />' },
  ActivityGallery: {
    template: `<div class="ride-gallery">
      <button class="expand" @click="$emit('expand')" />
      <button class="play" @click="$emit('replay')" />
    </div>`,
  },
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
      plugins: [
        i18n,
        [
          VueQueryPlugin,
          { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        ],
      ],
      stubs,
    },
  })
  await flushPromises()
  return wrapper
}

describe('ActivityDetailView', () => {
  beforeEach(() => {
    route.query = {}
    route.hash = ''
    vi.clearAllMocks()
    vi.mocked(inheritedRideView).mockReturnValue(null)
    vi.mocked(registerBackHandler).mockReturnValue(() => {})
    currentUser.current = null
    window.env = undefined
    window.velotraceDesktop = undefined
    vi.mocked(apiFetch).mockReset()
  })

  afterEach(() => {
    window.history.replaceState(null, '')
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

  async function mountRideWithRoute(
    track: 'ready' | 'empty' | 'failed' | Promise<void> = 'ready',
    options: {
      hideMap?: boolean
      excluded?: boolean
      other?: boolean
      profile?: boolean
      stopped?: boolean
    } = {},
  ) {
    const id = activityUuid(22)
    route.params = { id }
    currentUser.current = { id: userUuid(7) }
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path === `/activities/${id}/detail`)
        return {
          activity: {
            id,
            user_id: options.other ? userUuid(8) : userUuid(7),
            hide_map: options.hideMap ?? false,
            is_hidden: options.excluded ?? false,
            name: 'Hill climb',
            activity_type: 'ride',
            distance: 20000.375,
            version: 1,
            visibility: 'public',
          },
          owner: null,
          laps: { items: [], next: null },
          sets: { items: [], next: null },
          workout_steps: { items: [], next: null },
        }
      if (track !== 'empty' && path.startsWith(`/activities/${id}/streams`)) {
        if (track === 'failed') throw new Error('Failed to load track')
        if (track instanceof Promise) await track
        return {
          items: [
            {
              id: activityUuid(61),
              stream_type: 'map',
              stream_waypoints: [
                { lat: 31.23, lon: 121.47 },
                ...(options.stopped ? [{ lat: 31.23, lon: 121.47 }] : []),
                { lat: 31.24, lon: 121.48 },
                ...(options.profile ? [{ lat: 31.25, lon: 121.49 }] : []),
              ],
              zone_percentages: null,
            },
            ...(options.profile
              ? [
                  {
                    id: activityUuid(62),
                    stream_type: 'elevation',
                    stream_waypoints: [{ ele: 80 }, { ele: 130 }, { ele: 90 }],
                    zone_percentages: null,
                  },
                ]
              : []),
          ],
          next: null,
        }
      }
      return { items: [], next: null }
    })
    return mountView(DETAIL_STUBS)
  }

  it('offers a route film and race directly from the owner creation menu', async () => {
    const wrapper = await mountRideWithRoute()
    expect(wrapper.text()).toContain(i18n.global.t('film.compare.open'))
    expect(wrapper.text()).toContain(i18n.global.t('film.open'))
    wrapper.unmount()
  })

  it('retries just the failed track and keeps the activity summary', async () => {
    const wrapper = await mountRideWithRoute('failed')
    expect(wrapper.find('.metrics').exists()).toBe(true)
    vi.mocked(apiFetch).mockResolvedValueOnce({ items: [], next: null })
    await wrapper.get('[role=alert] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role=alert]').exists()).toBe(false)
    expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => url.includes('/streams'))).toHaveLength(
      2,
    )
    expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => url.includes('/detail'))).toHaveLength(
      1,
    )
    wrapper.unmount()
  })

  it('takes a brushed range to creation, leaves comparison on the full ride and clears zoom', async () => {
    route.query = { source: 'card' }
    route.hash = '#ride'
    const wrapper = await mountRideWithRoute()
    const links = () =>
      wrapper.findAllComponents({ name: 'RouterLink' }).map((link) => link.props('to'))
    const analysis = wrapper
      .findAll('[role=tab]')
      .find((b) => b.text() === i18n.global.t('activities.track.tabAnalysis'))!
    await analysis.trigger('mousedown', { button: 0 })
    await flushPromises()
    const tracks = wrapper.getComponent(DETAIL_STUBS.ActivityTrackAnalysis)
    tracks.vm.$emit('select-range', [0, 1])
    await flushPromises()
    for (const name of [
      'activity-poster',
      'activity-share-set',
      'activity-create',
      'activity-film',
    ]) {
      const dest = links().find((link) => link.name === name && !!link.query?.toM)
      expect(dest?.query?.fromM).toBe('0')
      expect(Number(dest?.query?.toM)).toBeCloseTo(20000.375, 6)
    }
    expect(
      links().some((link) => link.name === 'activity-film' && link.query?.highlight === '1'),
    ).toBe(true)
    expect(links().find((link) => link.name === 'activity-compare')?.query).toBeUndefined()
    expect(links().some((link) => link.name === 'activity-create' && !link.query?.toM)).toBe(true)
    const selected = links().find((link) => link.name === 'activity-create' && link.query?.toM)
    expect(router.replace).toHaveBeenCalledWith({
      query: { source: 'card', ...selected.query },
      hash: '#ride',
    })
    expect(router.push).not.toHaveBeenCalled()
    route.query = { source: 'card', ...selected.query }
    await wrapper.get('[data-track-clear]').trigger('click')
    expect(router.replace).toHaveBeenLastCalledWith({ query: { source: 'card' }, hash: '#ride' })
    expect(links().some((link) => link.query?.toM)).toBe(false)
    wrapper.unmount()
  })

  it('preserves the exact side of a stop through creation and restores after the GPS stream loads', async () => {
    const wrapper = await mountRideWithRoute('ready', { stopped: true })
    await wrapper.findAll('[role=tab]')[1]!.trigger('mousedown', { button: 0 })
    await flushPromises()
    wrapper.getComponent(DETAIL_STUBS.ActivityTrackAnalysis).vm.$emit('select-range', [1, 2])
    await flushPromises()
    const dest = wrapper
      .findAllComponents({ name: 'RouterLink' })
      .map((link) => link.props('to'))
      .find((link) => link.name === 'activity-create' && link.query?.toM)
    expect(dest.query.fromIndex).toBe('1')
    expect(dest.query.toIndex).toBeUndefined()
    wrapper.unmount()

    route.query = dest.query
    let finish!: () => void
    const track = new Promise<void>((resolve) => {
      finish = resolve
    })
    const back = await mountRideWithRoute(track, { stopped: true })
    expect(back.find('[data-track-clear]').exists()).toBe(false)
    finish()
    await flushPromises()
    expect(back.getComponent(DETAIL_STUBS.ActivityTrackAnalysis).attributes('selection')).toBe(
      '1,2',
    )
    await back.get('[data-track-clear]').trigger('click')
    expect(router.replace).toHaveBeenLastCalledWith({ query: {}, hash: '' })
    back.unmount()
  })

  it('removes the shared range from history when Escape clears a metric chart', async () => {
    route.query = { fromM: '0', toM: '20000.375', fromIndex: '1', source: 'card' }
    route.hash = '#ride'
    const view = await mountRideWithRoute('ready', { stopped: true })
    expect(view.find('[data-track-clear]').exists()).toBe(true)
    view.getComponent(DETAIL_STUBS.ActivityTrackAnalysis).vm.$emit('clear')
    await flushPromises()
    expect(view.find('[data-track-clear]').exists()).toBe(false)
    expect(router.replace).toHaveBeenLastCalledWith({ query: { source: 'card' }, hash: '#ride' })
    view.unmount()
  })

  it('ignores invalid ranges and does not restore a hidden route', async () => {
    route.query = { fromM: '0', toM: '20000.375', toIndex: '0' }
    const invalid = await mountRideWithRoute()
    expect(invalid.find('[data-track-clear]').exists()).toBe(false)
    invalid.unmount()
    route.query = { fromM: '0', toM: '20000.375' }
    const hidden = await mountRideWithRoute('ready', { hideMap: true })
    expect(hidden.find('[data-track-clear]').exists()).toBe(false)
    hidden.unmount()
  })

  it('links the grade scale to the analysis view and explains unavailable segment exports', async () => {
    const wrapper = await mountRideWithRoute('ready', { profile: true, hideMap: true })
    const profile = wrapper.getComponent(DETAIL_STUBS.ActivityElevationProfile)
    expect(wrapper.text()).not.toContain('9.5')
    await wrapper.findAll('[role=tab]')[1]!.trigger('mousedown', { button: 0 })
    await flushPromises()
    expect(wrapper.text()).toContain('9.5')
    profile.vm.$emit('select-range', [0, 1])
    await flushPromises()
    expect(wrapper.text()).toContain(i18n.global.t('activities.track.selectionUnavailable'))
    expect(router.replace).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain(i18n.global.t('activities.track.highlight'))
    const zoom = wrapper.get('button[aria-label="' + i18n.global.t('activities.track.zoom') + '"]')
    await zoom.trigger('click')
    expect(zoom.attributes('aria-pressed')).toBe('true')
    await wrapper.get('[data-track-clear]').trigger('click')
    expect(wrapper.text()).not.toContain(i18n.global.t('activities.track.selectionUnavailable'))
    wrapper.unmount()
  })

  it('does not offer route creation without GPS or when the map is hidden', async () => {
    for (const track of ['empty', 'ready'] as const) {
      const wrapper = await mountRideWithRoute(track, { hideMap: track === 'ready' })
      expect(wrapper.text()).not.toContain(i18n.global.t('film.open'))
      expect(wrapper.text()).not.toContain(i18n.global.t('film.compare.open'))
      expect(wrapper.text()).toContain(i18n.global.t('poster.open'))
      wrapper.unmount()
    }
  })

  it('never offers a race against an excluded or someone else’s ride', async () => {
    for (const options of [{ other: true }, { excluded: true }]) {
      const wrapper = await mountRideWithRoute('ready', options)
      expect(wrapper.text()).not.toContain(i18n.global.t('film.compare.open'))
      wrapper.unmount()
    }
  })

  it('restores counting as private using the displayed version and refreshes dependent data', async () => {
    const activity = makeActivity({ version: 7, visibility: 'public', isHidden: true })
    const client = new QueryClient()
    const keys = [
      queryKeys.activities.list({ isHidden: true }),
      queryKeys.activities.trainingLoad(),
      queryKeys.goals.results(),
      queryKeys.gears.detail('bike'),
    ]
    for (const key of keys) client.setQueryData(key, {})
    vi.mocked(apiFetch).mockResolvedValue({
      id: activity.id,
      visibility: 'private',
      is_hidden: false,
      version: 8,
    })
    const wrapper = mount(ActivityPrivacyAlerts, {
      props: { activity, currentUserId: userUuid(8) },
      global: { plugins: [i18n, [VueQueryPlugin, { queryClient: client }]] },
    })
    expect(wrapper.find('button').exists()).toBe(false)
    await wrapper.setProps({ currentUserId: activity.userId })
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith(
      `/activities/${activity.id}`,
      expect.objectContaining({ method: 'PATCH', headers: { 'If-Match': '"7"' } }),
    )
    expect(JSON.parse(String(vi.mocked(apiFetch).mock.calls[0]![1]!.body))).toEqual({
      is_hidden: false,
      visibility: 'private',
    })
    expect(client.getQueryData(queryKeys.activities.detail(activity.id))).toMatchObject({
      isHidden: false,
      visibility: 'private',
    })
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    wrapper.unmount()
  })

  it('reserves the map slot during a direct visit while the track is loading', async () => {
    let loaded!: () => void
    const streams = new Promise<void>((resolve) => {
      loaded = resolve
    })
    const wrapper = await mountRideWithRoute(streams)
    expect(wrapper.find('[aria-busy=true]').exists()).toBe(true)
    expect(wrapper.find('.ride-gallery').exists()).toBe(false)
    expect(wrapper.find('.route-preview').exists()).toBe(false)
    loaded()
    await flushPromises()
    expect(wrapper.find('[aria-busy=true]').exists()).toBe(false)
    expect(wrapper.find('.ride-gallery').exists()).toBe(true)
    expect(wrapper.find('.metrics').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps a card preview in the map slot until the route has rendered', async () => {
    window.history.replaceState({ rideCard: { id: activityUuid(22), owner: userUuid(7) } }, '')
    let loaded!: () => void
    const streams = new Promise<void>((resolve) => {
      loaded = resolve
    })
    const wrapper = await mountRideWithRoute(streams)
    expect(wrapper.find('.route-preview').exists()).toBe(true)
    expect(wrapper.find('.ride-gallery').exists()).toBe(false)
    loaded()
    await flushPromises()
    expect(wrapper.find('.route-preview').exists()).toBe(true)
    wrapper.getComponent(DETAIL_STUBS.ActivityGallery).vm.$emit('routeReady')
    await flushPromises()
    expect(wrapper.find('.route-preview').exists()).toBe(false)
    wrapper.unmount()
  })

  it('exits replay and keeps the metrics if the map module fails', async () => {
    route.query = { replay: '1' }
    const wrapper = await mountRideWithRoute()
    try {
      expect(document.querySelector('[role=dialog] .ride-gallery')).not.toBeNull()
      wrapper.getComponent(DETAIL_STUBS.ActivityGallery).vm.$emit('mapLoadError')
      await flushPromises()
      expect(document.querySelector('[role=dialog] .ride-gallery')).toBeNull()
      expect(wrapper.find('.ride-gallery').exists()).toBe(true)
      expect(wrapper.find('.metrics').exists()).toBe(true)
      expect(wrapper.find('button[aria-haspopup=dialog]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it.each([
    { id: activityUuid(23), owner: userUuid(7) },
    { id: activityUuid(22), owner: userUuid(8) },
  ])('ignores an unrelated card on a detail entry with %o', async (rideCard) => {
    window.history.replaceState({ rideCard }, '')
    const wrapper = await mountRideWithRoute()
    expect(wrapper.find('.route-preview').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['empty', 'failed'] as const)('drops the preview on %s streams', async (state) => {
    window.history.replaceState({ rideCard: { id: activityUuid(22), owner: userUuid(7) } }, '')
    const wrapper = await mountRideWithRoute(state)
    expect(wrapper.find('.route-preview').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['close', 'escape', 'native'])(
    'plays a ride from the heatmap once its track loads and returns directly on %s',
    async (action) => {
      route.query = { replay: '1' }
      vi.mocked(inheritedRideView).mockReturnValue({
        center: [121.47, 31.23],
        zoom: 13,
        bearing: 22,
        pitch: 52,
        terrain: false,
        basemap: 'dark',
        elevation: true,
        relief: 3,
      })
      const wrapper = await mountRideWithRoute()
      try {
        const map = document.querySelector('[role=dialog] .ride-gallery')
        expect(map?.getAttribute('replay')).toBe('true')
        if (action === 'close') {
          const label = i18n.global.t('activities.rideView.exit')
          document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click()
        } else if (action === 'escape') {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        } else {
          const calls = vi.mocked(registerBackHandler).mock.calls
          calls[calls.length - 1]![0]()
        }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        expect(router.back).toHaveBeenCalledOnce()
        expect(router.replace).not.toHaveBeenCalled()
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('closes a direct replay link on the same detail without navigating back', async () => {
    route.query = { replay: '1', source: 'direct' }
    const wrapper = await mountRideWithRoute()
    try {
      expect(document.querySelector('[role=dialog] .ride-gallery')).not.toBeNull()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(document.querySelector('[role=dialog]')).toBeNull()
      expect(router.back).not.toHaveBeenCalled()
      expect(router.replace).toHaveBeenCalledWith(
        expect.objectContaining({ query: { source: 'direct' } }),
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps the loading state while replay waits for the track without flashing the detail', async () => {
    let finish!: () => void
    const track = new Promise<void>((resolve) => {
      finish = resolve
    })
    route.query = { replay: '1' }
    const wrapper = await mountRideWithRoute(track)
    try {
      expect(wrapper.find('[aria-busy=true]').exists()).toBe(true)
      expect(wrapper.find('.metrics').exists()).toBe(false)
      expect(document.querySelector('[role=dialog]')).toBeNull()
      finish()
      await flushPromises()
      expect(document.querySelector('[role=dialog] .ride-gallery')).not.toBeNull()
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['empty', 'failed'] as const)('skips replay if the GPS stream is %s', async (state) => {
    route.query = { replay: '1' }
    const wrapper = await mountRideWithRoute(state)
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(wrapper.find('.metrics').exists()).toBe(true)
    expect(router.back).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('expands the same map without playback and dismisses nested overlays first', async () => {
    const wrapper = await mountRideWithRoute()
    const map = wrapper.get('.ride-gallery').element
    await wrapper.get('.expand').trigger('click')
    expect(document.querySelector('[role=dialog] .ride-gallery')).toBe(map)
    expect(map.getAttribute('expanded')).toBe('true')
    expect(map.getAttribute('replay')).toBe('false')
    const overlay = document.createElement('div')
    overlay.dataset.state = 'open'
    document.body.appendChild(overlay)
    for (const role of ['dialog', 'alertdialog', 'menu']) {
      overlay.setAttribute('role', role)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(map.getAttribute('expanded')).toBe('true')
    }
    overlay.remove()
    const restore = i18n.global.t('activities.heatmap.restoreMap')
    document.querySelector<HTMLButtonElement>(`button[aria-label="${restore}"]`)!.click()
    await flushPromises()
    expect(wrapper.get('.ride-gallery').element).toBe(map)
    expect(map.getAttribute('expanded')).toBe('false')
    await wrapper.get('.play').trigger('click')
    expect(document.querySelector('[role=dialog] .ride-gallery')).toBe(map)
    expect(map.getAttribute('replay')).toBe('true')
    expect(map.getAttribute('expanded')).toBe('true')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.get('.ride-gallery').element).toBe(map)
    expect(map.getAttribute('expanded')).toBe('false')
    expect(map.getAttribute('replay')).toBe('false')
    wrapper.unmount()
  })

  it('separates overview and analysis, and reuses the map when leaving replay', async () => {
    const wrapper = await mountRideWithRoute()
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
