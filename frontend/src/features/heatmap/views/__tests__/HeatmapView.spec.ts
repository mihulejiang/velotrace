import { nextTick, shallowRef } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HeatmapData } from '../../types'
import { getStorageItem, removeStorageItem, setStorageItem } from '@/lib/storage'
import { rememberRideView } from '@/utils/rideMapView'
import HeatmapView from '../HeatmapView.vue'
import { HeatRibbon } from '../../utils/heatRibbon'
import { PhotoMarkerLayer } from '../../utils/photoMarkers'

const locale = shallowRef('en-US')
const data = shallowRef<HeatmapData>()
const route = {
  id: 'abc',
  name: 'ride',
  activityType: 'ride',
  distance: 800,
  startTime: '2026-11-11T12:00:00Z',
  averageHr: null,
  averagePower: null,
  averageSpeed: null,
  totalTimerTime: null,
  elevationGain: null,
  timezone: null,
} as const
const rides: HeatmapData = {
  totalActivities: 1,
  totalDistance: 800,
  totalDuration: 0,
  totalElevationGain: 0,
  totalPoints: 2,
  truncated: false,
  tracks: [
    {
      ...route,
      points: [
        [116, 40],
        [116.01, 40],
      ],
    },
  ],
}
const camera = { center: [116.31, 39.9] as [number, number], zoom: 12.3, bearing: 21, pitch: 45 }
const padding = { top: 91, left: 62, right: 70, bottom: 113 }
const addSource = vi.fn<(name: string, options: { data: GeoJSON.FeatureCollection }) => void>()
const removeLayer = vi.fn<(id: string) => void>()
const removeSource = vi.fn<(id: string) => void>()
const fitBounds = vi.fn<() => void>()
const jumpTo = vi.fn<(options: unknown) => void>()
const setLayoutProperty = vi.fn<(id: string, property: string, value: string) => void>()
const setGlobalStateProperty = vi.fn<(name: string, value: boolean) => void>()
const setPaintProperty = vi.fn<(id: string, property: string, value: unknown) => void>()
const setFilter = vi.fn<(id: string, filter: unknown) => void>()
const setStyle = vi.fn<() => void>()
const mapOptions = vi.fn<(options: unknown) => void>()
const setZoomRate = vi.fn<(rate: number) => void>()
const setWheelZoomRate = vi.fn<(rate: number) => void>()
const addLayer = vi.fn<(layer: { id: string }) => void>()
const easeTo = vi.fn<(options: unknown) => void>()
const queryRenderedFeatures = vi.fn<() => { properties: { id: string } }[]>(() => [])
const getZoom = vi.fn<() => number>(() => camera.zoom)
const getPitch = vi.fn<() => number>(() => camera.pitch)
const refreshTiles = vi.fn<(source: string) => void>()
const setTerrain = vi.fn<(options: unknown) => void>()
let load: () => void
let measureStage: () => void
const handlers = new Map<
  string,
  (event: {
    point: { x: number; y: number }
    originalEvent?: MouseEvent | { touches: unknown[] }
    sourceId?: string
    tile?: object
  }) => void
>()
vi.mock('@/utils/rideMapView', () => ({
  useRideViews: () => ({ lastOverview: null }),
  returnedRideView: () => ({
    rideId: 'abc',
    view: { ...camera, basemap: 'dark', terrain: true, elevation: false, relief: 3 },
    controls: {
      panelOpen: false,
      width: 0,
      height: 0,
      padding,
      footprintMode: 'lines',
      sheetIndex: 1,
      replayIndex: 0,
    },
  }),
  rememberRideView: vi.fn<typeof rememberRideView>(),
}))
vi.mock('@/features/activities/utils/map3d', async (original) => ({
  ...(await original<typeof import('@/features/activities/utils/map3d')>()),
  loadMapLibre: async () => ({
    NavigationControl: class {
      onAdd() {
        const group = document.createElement('div')
        group.className = 'maplibregl-ctrl-group'
        return group
      }
      onRemove = vi.fn<() => void>()
    },
    AttributionControl: class {},
    Map: class {
      constructor(options: unknown) {
        mapOptions(options)
      }
      scrollZoom = { setZoomRate, setWheelZoomRate }
      setSourceTileLodParams = vi.fn<() => void>()
      jumpTo = jumpTo
      easeTo = easeTo
      resize = vi.fn<() => void>()
      fitBounds = fitBounds
      setTerrain = setTerrain
      refreshTiles = refreshTiles
      getPitch = getPitch
      getCenter = () => ({ toArray: () => camera.center })
      getZoom = getZoom
      getBearing = () => camera.bearing
      getPadding = () => padding
      queryRenderedFeatures = queryRenderedFeatures
      getCanvas = () => document.createElement('canvas')
      isMoving = () => false
      on = (name: string, handler: () => void) => {
        handlers.set(name, handler)
        if (name === 'style.load') load = handler
      }
      addControl = vi.fn<() => void>()
      getLayer = (id: string) =>
        (id === 'community-heatmap' && this.getSource(id)) ||
        ['heatmap-tracks-core', 'heatmap-selected-line', 'explorer-grid'].includes(id)
      getSource = (id: string) =>
        id === 'community-heatmap'
          ? addSource.mock.calls.find(([key]) => key === id)?.[1]
          : undefined
      removeLayer = removeLayer
      removeSource = removeSource
      addLayer = addLayer
      addSource = addSource
      off = vi.fn<() => void>()
      setFilter = setFilter
      setGlobalStateProperty = setGlobalStateProperty
      setPaintProperty = setPaintProperty
      setLayoutProperty = setLayoutProperty
      setStyle = setStyle
      setSky = vi.fn<() => void>()
      moveLayer = vi.fn<() => void>()
      remove = vi.fn<() => void>()
    },
  }),
}))
vi.mock('vue-i18n', async (original) => ({
  ...(await original<typeof import('vue-i18n')>()),
  useI18n: () => ({ t: (key: string) => key, locale }),
}))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: { value: { map: { tileUrl: '' } } } }),
}))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: {} }),
}))
vi.mock('@/features/activities/composables/useActivities', () => ({
  useUserActivityTypesQuery: () => ({ data: {} }),
}))
vi.mock('../../composables/useHeatElevation', () => ({
  useHeatElevation: () => ({
    data: shallowRef(null),
    loading: shallowRef(false),
    failed: shallowRef(false),
  }),
}))
vi.mock('../../composables/useHeatmapQuery', () => ({
  useHeatmapQuery: () => ({
    data,
    isPending: {
      get value() {
        return !data.value
      },
    },
    isError: { value: false },
  }),
  useExplorerQuery: () => ({ data: {} }),
  useFootprintPhotosQuery: () => ({ data: {} }),
}))
let wrapper: ReturnType<typeof shallowMount> | undefined
let desktopMatches: boolean
async function open(ride = 'abc', desktop = true, mode = 'lines') {
  desktopMatches = desktop
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return desktopMatches
    },
    addEventListener: vi.fn<() => void>(),
    removeEventListener: vi.fn<() => void>(),
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        measureStage = callback
      }
      observe = vi.fn<() => void>()
      disconnect = vi.fn<() => void>()
    },
  )
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/heatmap', component: HeatmapView },
      { path: '/training', name: 'training', component: {} },
      { path: '/activity/:id', name: 'activity', component: {} },
    ],
  })
  await router.push({ path: '/heatmap', query: { ride, mode } })
  wrapper = shallowMount(HeatmapView, {
    global: {
      renderStubDefaultSlot: true,
      stubs: {
        RouterLink: false,
        HeatmapTimeline: false,
        MapProgress: false,
        HeatmapLegend: false,
      },
      plugins: [router, [VueQueryPlugin, { queryClient: new QueryClient() }]],
    },
  })
  await flushPromises()
  load()
}
afterEach(() => {
  wrapper?.unmount()
  locale.value = 'en-US'
  data.value = undefined
  vi.unstubAllGlobals()
  handlers.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})
describe('ride selection and playback', () => {
  const track = rides.tracks[0]!
  const twoRides = { ...rides, tracks: [track, { ...track, id: 'b', name: 'Second ride' }] }
  const mode = (name: string) =>
    wrapper!.getComponent({ name: 'Segmented' }).vm.$emit('update:modelValue', name)
  const point = { x: 124, y: 80 }
  it.each([true, false])(
    'lets the rider choose among overlapping routes (desktop=%s)',
    async (desktop) => {
      data.value = twoRides
      await open('', desktop)
      queryRenderedFeatures.mockReturnValueOnce(
        ['abc', 'b', 'abc'].map((id) => ({ properties: { id } })),
      )
      handlers.get('click')!({ point })
      await nextTick()
      expect(wrapper!.text()).toContain('activities.heatmap.overlapping')
      expect(wrapper!.findAll('li')).toHaveLength(2)
      expect(fitBounds).toHaveBeenCalledOnce()
      await wrapper!.findAll('li button')[1]!.trigger('click')
      expect(wrapper!.get('a[href="/training?day=2026-11-11"]').text()).toContain('training.title')
      expect(wrapper!.get('a[href="/activity/b?replay=1"]').text()).toContain(
        'activities.heatmap.replayRide',
      )
      expect(wrapper!.findComponent({ name: 'HeatmapTimeline' }).exists()).toBe(false)
      expect(fitBounds).toHaveBeenCalledTimes(2)
      await wrapper!.get('[aria-label="app.close"]').trigger('click')
      expect(easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ ...camera, padding }))
      expect(wrapper!.findComponent({ name: 'HeatmapTimeline' }).exists()).toBe(true)
    },
  )
  it('prefers a direct tap over an adjacent road in the larger touch target', async () => {
    data.value = twoRides
    await open('', false)
    queryRenderedFeatures.mockReturnValueOnce([{ properties: { id: 'b' } }])
    handlers.get('click')!({ point })
    await nextTick()
    expect(queryRenderedFeatures).toHaveBeenCalledExactlyOnceWith(point, {
      layers: ['heatmap-tracks-core'],
    })
    expect(wrapper!.find('a[href="/activity/b?replay=1"]').exists()).toBe(true)
  })
  it('asks before entering elevation and restores the footprint camera and mode', async () => {
    data.value = twoRides
    await open('', true, 'points')
    mode('elevation')
    await nextTick()
    expect(wrapper!.text()).toContain('activities.heatmap.chooseElevation')
    expect(fitBounds).toHaveBeenCalledOnce()
    await wrapper!.findAll('li button')[1]!.trigger('click')
    expect(wrapper!.getComponent({ name: 'HeatmapLayers' }).props('mode')).toBe('elevation')
    expect(wrapper!.find('a[href="/activity/b"]').exists()).toBe(true)
    expect(fitBounds).toHaveBeenCalledTimes(2)
    await wrapper!.get('[aria-label="app.close"]').trigger('click')
    expect(wrapper!.getComponent({ name: 'HeatmapLayers' }).props('mode')).toBe('points')
    expect(easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ ...camera, padding }))
  })
  it('keeps the chooser usable when a desktop is resized to phone width', async () => {
    data.value = twoRides
    await open('', true)
    mode('elevation')
    await nextTick()
    desktopMatches = false
    measureStage()
    await nextTick()
    expect(wrapper!.findAll('li button')).toHaveLength(2)
  })
  it('waits for an explicit elevation choice even when data is pending', async () => {
    await open('', false, 'elevation')
    data.value = twoRides
    await nextTick()
    expect(wrapper!.find('a[href="/activity/abc"]').exists()).toBe(false)
    expect(wrapper!.text()).toContain('activities.heatmap.chooseElevation')
    await wrapper!.get('[aria-label="app.close"]').trigger('click')
    expect(wrapper!.getComponent({ name: 'HeatmapLayers' }).props('mode')).toBe('lines')
  })
  it('holds the initial fit for a linked ride on a later page', async () => {
    data.value = { ...rides, truncated: true }
    await open('later')
    expect(fitBounds).not.toHaveBeenCalled()
    const later = {
      ...track,
      id: 'later',
      points: [
        [90, 30],
        [90.01, 30.01],
      ] as [number, number][],
    }
    data.value = { ...rides, tracks: [track, later] }
    await nextTick()
    expect(fitBounds).toHaveBeenCalledExactlyOnceWith(later.points, expect.anything())
  })
  it('keeps the timeline off partial history until the chronological order is known', async () => {
    data.value = { ...rides, truncated: true }
    await open('')
    expect(wrapper!.findComponent({ name: 'HeatmapTimeline' }).exists()).toBe(false)
    data.value = twoRides
    await nextTick()
    expect(wrapper!.getComponent({ name: 'HeatmapTimeline' }).props('rides')).toHaveLength(2)
  })
  it('starts in the main riding area, follows a distant scrub and respects manual navigation', async () => {
    const remote = {
      ...track,
      id: 'remote',
      points: [
        [113, 23],
        [113.2, 23.2],
      ] as [number, number][],
    }
    data.value = {
      ...rides,
      tracks: [...['a', 'b', 'c', 'd', 'e'].map((id) => ({ ...track, id })), remote],
    }
    await open('', true)
    expect(wrapper!.findAll('li')).toHaveLength(6)
    const timeline = wrapper!.getComponent({ name: 'HeatmapTimeline' })
    timeline.vm.$emit('begin')
    timeline.vm.$emit('seek', 5.2)
    await nextTick()
    expect(fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [116, 40],
        [116.01, 40],
      ],
      expect.anything(),
    )
    timeline.vm.$emit('end')
    await nextTick()
    expect(fitBounds).toHaveBeenLastCalledWith(remote.points, expect.anything())
    handlers.get('movestart')!({ point, originalEvent: new MouseEvent('mousedown') })
    timeline.vm.$emit('seek', 1)
    await nextTick()
    expect(fitBounds).toHaveBeenCalledTimes(2)
    await wrapper!.get('[aria-label="activities.map.recenter"]').trigger('click')
    expect(fitBounds).toHaveBeenLastCalledWith(
      [
        [113, 23],
        [116.01, 40],
      ],
      expect.anything(),
    )
  })
  it('resumes a scrub only if playback was running before the drag', async () => {
    data.value = twoRides
    await open('', false)
    const timeline = wrapper!.getComponent({ name: 'HeatmapTimeline' })
    for (const playing of [false, true]) {
      if (playing) timeline.vm.$emit('toggle')
      timeline.vm.$emit('begin')
      timeline.vm.$emit('seek', 0.48)
      await nextTick()
      expect(timeline.props('playing')).toBe(false)
      timeline.vm.$emit('end')
      await nextTick()
      expect(timeline.props('playing')).toBe(playing)
    }
  })
})

describe('map playback', () => {
  it('rebuilds lost WebGL layers at the same replay position and camera', async () => {
    data.value = rides
    const sync = vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(1)
    const reveal = vi.spyOn(HeatRibbon.prototype, 'reveal')
    const dispose = vi.spyOn(HeatRibbon.prototype, 'dispose')
    await open('', true, 'lines3d')
    await wrapper!.get('input[type="range"]').setValue('0.35')
    const before = sync.mock.contexts[0]
    handlers.get('webglcontextlost')?.({ point: { x: 0, y: 0 } })
    load()
    expect(dispose).toHaveBeenCalledOnce()
    expect(sync.mock.contexts[sync.mock.contexts.length - 1]).not.toBe(before)
    expect(reveal).toHaveBeenLastCalledWith('abc', 0.35)
    expect(fitBounds).toHaveBeenCalledOnce()
  })

  it('keeps the selected ride when Escape dismisses its photo', async () => {
    data.value = rides
    await open()
    const viewer = wrapper!.getComponent({ name: 'PhotoLightbox' })
    viewer.vm.$emit('update:index', 0)
    await nextTick()
    const selection = 'a[href*="/training?day="]'
    expect(wrapper!.find(selection).exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await nextTick()
    expect(wrapper!.find(selection).exists()).toBe(true)
    viewer.vm.$emit('update:index', null)
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await nextTick()
    expect(wrapper!.find(selection).exists()).toBe(false)
  })
  it('relabels map pins on locale change without reloading the source or restarting replay', async () => {
    data.value = rides
    await open('', true)
    const input = wrapper!.get('input[type="range"]')
    await input.setValue('0.35')
    const labels = vi.spyOn(PhotoMarkerLayer.prototype, 'setLabels')
    const source = vi.spyOn(PhotoMarkerLayer.prototype, 'setData')
    locale.value = 'zh-Hans'
    await nextTick()
    expect(labels).toHaveBeenCalledOnce()
    expect(source).not.toHaveBeenCalled()
    expect((input.element as HTMLInputElement).valueAsNumber).toBe(0.35)
    expect(fitBounds).toHaveBeenCalledOnce()
  })
  it('scrubs and resumes within one filtered ride on desktop', async () => {
    data.value = rides
    vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(1)
    await open('', true, 'lines3d')
    const reveal = vi.spyOn(HeatRibbon.prototype, 'reveal')
    const input = wrapper!.get('input[type="range"]')
    await input.setValue('0.35')
    expect(reveal).toHaveBeenLastCalledWith('abc', 0.35)
    await wrapper!.get('[aria-label="activities.heatmap.replay.play"]').trigger('click')
    expect(wrapper!.find('[aria-label="activities.heatmap.replay.pause"]').exists()).toBe(true)
  })
  it('retints a paused replay and explorer grid for the standard basemap', async () => {
    data.value = rides
    await open('', true, 'lines')
    await wrapper!.get('input[type="range"]').setValue('0.35')
    setPaintProperty.mockClear()
    wrapper!.findComponent({ name: 'HeatmapLayers' }).vm.$emit('update:basemap', 'osm')
    await nextTick()
    expect(setPaintProperty).toHaveBeenCalledWith('heatmap-selected-line', 'line-gradient', [
      'step',
      ['line-progress'],
      [
        'interpolate',
        ['linear'],
        ['line-progress'],
        expect.any(Number),
        ['to-color', '#008062'],
        expect.any(Number),
        expect.any(String),
        0.35,
        expect.any(String),
      ],
      0.35,
      'transparent',
    ])
    expect(setPaintProperty).toHaveBeenCalledWith('explorer-grid', 'line-color', '#008062')
  })
  it.each(['lines', 'points'])(
    'advances the %s gradient by segment when scrubbing forward and back',
    async (mode) => {
      data.value = {
        ...rides,
        tracks: [
          {
            ...route,
            points: [
              [0, 10],
              [45, 10],
              [90, 10],
              [135, 10],
            ],
            breaks: [2],
          },
        ],
      }
      await open('', false, mode)
      const input = wrapper!.get('input[type="range"]')
      const filter = (name: string) =>
        setFilter.mock.calls
          .slice()
          .reverse()
          .find(([id]) => id === name)?.[1]
      for (const [position, segment] of [
        [0.25, 0],
        [0.75, 1],
        [0.25, 0],
      ] as const) {
        await input.setValue(String(position))
        const gradient = setPaintProperty.mock.calls
          .slice()
          .reverse()
          .find(([, key]) => key === 'line-gradient')![2] as unknown[]
        expect(gradient[3]).toBeCloseTo(0.5)
        expect(filter('heatmap-selected-line')).toEqual(['==', ['get', 'segment'], segment])
        expect(filter('heatmap-replay-past')).toEqual(['<', ['get', 'segment'], segment])
      }
      await input.setValue('1')
      expect(filter('heatmap-selected-line')).toBeNull()
      expect(filter('heatmap-replay-past')).toEqual(['<', ['get', 'segment'], 0])
    },
  )
  it.each(['lines', 'points'])(
    'bounds a paused %s trail behind the head and clears it at the end',
    async (mode) => {
      data.value = rides
      await open('', false, mode)
      const input = wrapper!.get('input[type="range"]')
      const gradient = () =>
        setPaintProperty.mock.calls.filter(([, key]) => key === 'line-gradient').pop()?.[2]
      await input.setValue('0.72')
      const [, , stops, head, after] = gradient() as [
        string,
        unknown,
        (string | number)[],
        number,
        string,
      ]
      expect(stops[0]).toBe('interpolate')
      expect(stops[3]).toBeLessThan(Number(stops[5]))
      expect(stops[5]).toBeLessThan(head)
      expect(stops[7]).toBe(head)
      expect(head).toBe(0.72)
      expect(after).toBe('transparent')
      getZoom.mockReturnValueOnce(18)
      await input.setValue('0.02')
      const close = gradient() as [string, unknown, number[], number]
      expect(close[3]).toBe(0.02)
      expect(close[3] - close[2][3]!).toBeLessThan(head - Number(stops[3]))
      await input.setValue('1')
      expect(gradient()).toBeUndefined()
    },
  )

  it('keeps desktop navigation and the heat scale beside playback, and supports precise scrubbing on a phone', async () => {
    data.value = rides
    vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(3)
    await open('', true, 'lines3d')
    const dock = wrapper!.get('.map-dock')
    expect(dock.find('input[type="range"]').exists()).toBe(true)
    expect(dock.find('[role="status"]').exists()).toBe(true)
    expect(dock.find('.maplibregl-ctrl-group').exists()).toBe(true)
    wrapper!.unmount()
    await open('', false, 'lines3d')
    const reveal = vi.spyOn(HeatRibbon.prototype, 'reveal')
    await wrapper!
      .getComponent({ name: 'HeatmapTimeline' })
      .get('input[type="range"]')
      .setValue('0.4')
    expect(reveal).toHaveBeenLastCalledWith('abc', 0.4)
  })

  it('starts the heat overlay translucent and keeps its opacity separate from footprint dots', async () => {
    data.value = rides
    const sync = vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(3)
    await open('', true, 'lines3d')
    const layers = wrapper!.getComponent({ name: 'HeatmapLayers' })
    expect(layers.props('opacity')).toBe(0.6)
    layers.vm.$emit('update:opacity', 0.35)
    await nextTick()
    expect(sync).toHaveBeenLastCalledWith(
      expect.any(Array),
      expect.objectContaining({ opacity: 0.35 }),
    )
    layers.vm.$emit('update:mode', 'points')
    await nextTick()
    expect(layers.props('opacity')).toBe(0.5)
  })
  it('plays a single filtered ride from the phone timeline', async () => {
    data.value = rides
    vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(1)
    await open('', false, 'lines3d')
    const reveal = vi.spyOn(HeatRibbon.prototype, 'reveal')
    wrapper!.getComponent({ name: 'HeatmapTimeline' }).vm.$emit('toggle')
    await nextTick()
    expect(reveal).toHaveBeenLastCalledWith('abc', 0)
  })
  it('animates even rides with identical starts, pauses mid-ride and finishes the last one', async () => {
    const first = rides.tracks[0]!
    data.value = { ...rides, tracks: [first, { ...first, id: 'second' }] }
    const sync = vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(1)
    await open('', true, 'lines3d')
    const reveal = vi.spyOn(HeatRibbon.prototype, 'reveal')
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    try {
      const play = () =>
        wrapper!.get('[aria-label="activities.heatmap.replay.play"]').trigger('click')
      await play()
      await vi.advanceTimersByTimeAsync(320)
      expect(sync.mock.lastCall![0].map((track) => track.id)).toEqual(['abc'])
      const [id, progress] = reveal.mock.lastCall!
      expect(id).toBe('abc')
      expect(progress).toBeGreaterThan(0)
      expect(progress).toBeLessThan(1)
      await wrapper!.get('[aria-label="activities.heatmap.replay.pause"]').trigger('click')
      await vi.advanceTimersByTimeAsync(1300)
      expect(reveal.mock.lastCall).toEqual([id, progress])
      await play()
      await vi.advanceTimersByTimeAsync(96)
      expect(reveal.mock.lastCall![1]).toBeGreaterThan(progress)
      // Both short rides finish within 1.52 seconds of active playback, excluding the pause.
      await vi.advanceTimersByTimeAsync(1100)
      expect(reveal.mock.calls.some(([key, at]) => key === 'second' && at > 0 && at < 1)).toBe(true)
      expect(sync.mock.calls.length).toBeLessThan(10)
      expect(wrapper!.find('[aria-label="activities.heatmap.replay.play"]').exists()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
describe('heatmap return from ride details', () => {
  it.each([true, false])(
    'shows a ride and local counts at the picked ribbon (desktop=%s)',
    async (desktop) => {
      data.value = rides
      vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(3)
      vi.spyOn(HeatRibbon.prototype, 'pick').mockReturnValue({ id: 'abc', count: 2 })
      await open('', desktop, 'lines3d')
      await nextTick()
      const point = { x: 100, y: 20 }
      handlers.get(desktop ? 'mousemove' : 'click')!({ point })
      if (desktop) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      await nextTick()
      const legend = () => wrapper!.get('[role="status"]').text()
      expect(legend()).toContain('activities.heatmap.lines3d.hovered')
      expect(legend().includes('ride')).toBe(desktop)
      expect(legend().includes('Nov 11, 2026')).toBe(desktop)
      handlers.get(desktop ? 'mouseout' : 'movestart')!({ point })
      await nextTick()
      expect(legend()).toContain('activities.heatmap.lines3d.legendTitle')
    },
  )
  it('refits the map beside the phone panel when turning sideways without crossing the desktop breakpoint', async () => {
    data.value = rides
    vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(3)
    await open('', false, 'lines3d')
    const stage = wrapper!.get('.heatmap-stage').element
    const resizeTo = async (width: number, height: number) => {
      Object.defineProperties(stage, {
        clientWidth: { value: width, configurable: true },
        clientHeight: { value: height, configurable: true },
      })
      measureStage()
      await nextTick()
    }
    await resizeTo(844, 390)
    expect(fitBounds).toHaveBeenCalledTimes(2)
    expect(fitBounds).toHaveBeenLastCalledWith(
      expect.any(Array),
      expect.objectContaining({
        padding: expect.objectContaining({ right: 312, top: 104, bottom: 146 }),
      }),
    )
    await resizeTo(568, 320)
    // The compact panel still fits the localized speed, with a 12px gutter on each side.
    expect((stage as HTMLElement).style.getPropertyValue('--map-side-width')).toBe('236px')
    expect(fitBounds).toHaveBeenLastCalledWith(
      expect.any(Array),
      expect.objectContaining({ padding: expect.objectContaining({ right: 260 }) }),
    )
    // A hidden or cropped stage may briefly have less room than the map controls.
    await resizeTo(1, 1)
    await resizeTo(310, 120)
    expect(fitBounds).toHaveBeenCalledTimes(3)
    await resizeTo(390, 844)
    expect(fitBounds).toHaveBeenCalledTimes(4)
    expect(fitBounds).toHaveBeenLastCalledWith(
      expect.any(Array),
      expect.objectContaining({ padding: expect.objectContaining({ right: 60, top: 104 }) }),
    )
    await resizeTo(390, 680)
    expect(fitBounds).toHaveBeenCalledTimes(5)
    handlers.get('movestart')!({
      point: { x: 10, y: 20 },
      originalEvent: new MouseEvent('mousedown'),
    })
    await resizeTo(390, 720)
    expect(fitBounds).toHaveBeenCalledTimes(5)
  })
  it('disables geometry simplification on both the overview and selected GPS lines', async () => {
    data.value = rides
    await open()
    for (const id of ['heatmap-lines', 'heatmap-selected']) {
      expect(addSource).toHaveBeenCalledWith(id, expect.objectContaining({ tolerance: 0 }))
    }
  })
  it('keeps duplicate 2D coordinates out of the 3D scene', async () => {
    data.value = rides
    vi.stubGlobal(
      'Worker',
      class {
        postMessage = vi.fn<() => void>()
        terminate = vi.fn<() => void>()
      },
    )
    await open('abc', true, 'lines3d')
    expect(
      addSource.mock.calls.find(([name]) => name === 'heatmap-lines')?.[1].data.features,
    ).toEqual([])
  })
  it('captures the selected camera and controls only on same-tab navigation', async () => {
    data.value = rides
    await open()
    const link = wrapper!.get('a[href="/activity/abc"]')
    // jsdom has no new-tab support. Cancel its native navigation after our capture listener.
    link.element.addEventListener('click', (event) => event.preventDefault(), { once: true })
    await link.trigger('click', { ctrlKey: true })
    expect(rememberRideView).not.toHaveBeenCalled()
    await link.trigger('click')
    expect(rememberRideView).toHaveBeenCalledExactlyOnceWith(
      'abc',
      { ...camera, basemap: 'dark', terrain: true, elevation: false, relief: 3 },
      expect.objectContaining({ padding, panelOpen: false, footprintMode: 'lines' }),
    )
  })
  it.each([true, false])(
    'keeps the original view across style load and query arrival (cached=%s)',
    async (cached) => {
      if (cached) data.value = rides
      await open()
      data.value = { ...rides }
      await nextTick()
      expect(fitBounds).not.toHaveBeenCalled()
      expect(jumpTo).toHaveBeenCalledExactlyOnceWith({ ...camera, padding })
      expect(setTerrain).toHaveBeenCalledWith({ source: 'terrain-dem', exaggeration: 1 })
    },
  )
  it('preserves the expanded phone sheet and replay position after a delayed response', async () => {
    await open('abc', false)
    const ride = rides.tracks[0]!
    data.value = {
      ...rides,
      tracks: [{ ...ride, id: 'new', startTime: '2026-12-01T12:00:00Z' }, ride],
    }
    await nextTick()
    expect(
      wrapper!.get('[aria-label="activities.heatmap.moreOptions"]').attributes('aria-expanded'),
    ).toBe('true')
    expect(wrapper!.find('a[href="/activity/abc?replay=1"]').exists()).toBe(true)
    expect(wrapper!.findComponent({ name: 'HeatmapTimeline' }).exists()).toBe(false)
    await wrapper!.get('[aria-label="app.close"]').trigger('click')
    expect(wrapper!.getComponent({ name: 'HeatmapTimeline' }).props('index')).toBe(0)
    expect(fitBounds).not.toHaveBeenCalled()
  })
  it('frames the available tracks if the returned ride has disappeared', async () => {
    await open()
    data.value = { ...rides, tracks: [{ ...rides.tracks[0]!, id: 'other' }] }
    await nextTick()
    expect(fitBounds).toHaveBeenCalledOnce()
  })
  it('ignores an older camera when a different ride is opened directly', async () => {
    data.value = rides
    await open('other')
    expect(jumpTo).not.toHaveBeenCalled()
    expect(fitBounds).toHaveBeenCalledOnce()
  })
})

describe('map gestures', () => {
  it('keeps the footprint distinct from dark roads and restores the normal ink on satellite', async () => {
    data.value = rides
    await open('', true, 'lines')
    expect(setPaintProperty).toHaveBeenCalledWith(
      'heatmap-tracks-core',
      'line-opacity',
      expect.arrayContaining(['interpolate']),
    )
    expect(setPaintProperty).toHaveBeenCalledWith('heatmap-selected-line', 'line-color', '#e1f5ee')
    wrapper!.findComponent({ name: 'HeatmapLayers' }).vm.$emit('update:basemap', 'satellite')
    await nextTick()
    expect(setPaintProperty).toHaveBeenCalledWith('heatmap-tracks-core', 'line-opacity', 0.52)
  })

  it('keeps the camera and route layers while switching themes in quick succession', async () => {
    data.value = rides
    await open('', true, 'lines')
    const control = wrapper!.findComponent({ name: 'HeatmapLayers' })
    const fits = fitBounds.mock.calls.length
    const sources = addSource.mock.calls.length
    control.vm.$emit('update:basemap', 'satellite')
    await nextTick()
    control.vm.$emit('update:basemap', 'osm')
    await nextTick()
    handlers.get('idle')!({ point: { x: 0, y: 0 } })
    expect(setStyle).not.toHaveBeenCalled()
    expect(fitBounds).toHaveBeenCalledTimes(fits)
    expect(addSource).toHaveBeenCalledTimes(sources)
    const visibility = new Map(
      setLayoutProperty.mock.calls.map(([key, , value]) => [key, value] as const),
    )
    expect(visibility.get('basemap-streets-roads')).toBe('visible')
    expect(visibility.get('basemap-streets')).toBe('visible')
    expect(visibility.get('earth-osm')).toBe('visible')
    expect(visibility.get('earth-dark')).toBe('none')
    expect(visibility.get('earth-satellite')).toBe('none')
    expect(visibility.get('basemap-satellite')).toBe('none')
  })

  it('recolours standard and dark streets without hiding or reloading their geometry', async () => {
    data.value = rides
    await open('', true, 'lines')
    const control = wrapper!.findComponent({ name: 'HeatmapLayers' })
    setLayoutProperty.mockClear()
    for (const id of ['osm', 'dark']) {
      control.vm.$emit('update:basemap', id)
      await nextTick()
      handlers.get('idle')!({ point: { x: 0, y: 0 } })
      expect(setGlobalStateProperty).toHaveBeenLastCalledWith('lightStreets', id === 'osm')
    }
    expect(setLayoutProperty.mock.calls.some(([key]) => key.startsWith('basemap-streets'))).toBe(
      false,
    )
    expect(refreshTiles).not.toHaveBeenCalled()
    expect(setStyle).not.toHaveBeenCalled()
  })

  it('remembers only the switch for the same-origin community preset', async () => {
    const path = '/tiles/{z}/{x}/{y}.png'
    const url = location.origin + path
    vi.stubGlobal('env', { COMMUNITY_HEATMAP_PATH: path })
    data.value = rides
    try {
      await open('', true)
      const layers = wrapper!.getComponent({ name: 'HeatmapLayers' })
      expect(layers.props('presetUrl')).toBe(url)
      expect(layers.props('overlayUrl')).toBe('')
      expect(addSource.mock.calls.some(([id]) => id === 'community-heatmap')).toBe(false)
      layers.vm.$emit('update:overlayUrl', url)
      await nextTick()
      expect(getStorageItem('community-heatmap')).toBe(true)
      wrapper!.unmount()
      await open('', false)
      const mobile = wrapper!.getComponent({ name: 'HeatmapLayers' })
      expect(mobile.props('overlayUrl')).toBe(url)
      mobile.vm.$emit('update:overlayUrl', '')
      await nextTick()
      expect(getStorageItem('community-heatmap')).toBe(false)
      mobile.vm.$emit('update:overlayUrl', url)
      await nextTick()
      mobile.vm.$emit('update:overlayUrl', 'https://tiles.example.org' + path)
      await nextTick()
      expect(getStorageItem('community-heatmap')).toBe(false)
    } finally {
      removeStorageItem('community-heatmap')
    }
  })

  it('offers a community preset served on this machine', async () => {
    const url = 'http://127.0.0.1:4269/rides/{z}/{x}/{y}.png'
    vi.stubGlobal('env', { COMMUNITY_HEATMAP_PATH: url })
    data.value = rides
    await open('')
    expect(wrapper!.getComponent({ name: 'HeatmapLayers' }).props('presetUrl')).toBe(url)
  })

  it.each([
    '//tiles.example.org/{z}/{x}/{y}',
    'https://tiles.example.org/{z}/{x}/{y}',
    '/tiles/{x}/{y}',
  ])('does not auto-load the invalid community preset %s', async (path) => {
    vi.stubGlobal('env', { COMMUNITY_HEATMAP_PATH: path })
    data.value = rides
    try {
      setStorageItem('community-heatmap', true)
      await open('')
      expect(wrapper!.getComponent({ name: 'HeatmapLayers' }).props('presetUrl')).toBeFalsy()
      expect(addSource.mock.calls.some(([id]) => id === 'community-heatmap')).toBe(false)
    } finally {
      removeStorageItem('community-heatmap')
    }
  })

  it('loads the overlay only on request, below personal data, with independent opacity', async () => {
    data.value = rides
    await open('', true, 'lines')
    const layers = wrapper!.getComponent({ name: 'HeatmapLayers' })
    const id = 'community-heatmap'
    const url = 'https://tiles.example.org/{z}/{x}/{y}.png'
    const count = () => addSource.mock.calls.filter(([key]) => key === id).length
    expect(count()).toBe(0)
    const glow = addLayer.mock.calls.find(([layer]) => layer.id === 'heatmap-tracks-glow')
    expect(glow?.[0]).toMatchObject({
      paint: { 'line-width': expect.arrayContaining(['interpolate', ['zoom']]) },
    })
    expect(JSON.stringify(glow)).toContain('communityOverlay')
    layers.vm.$emit('update:overlayUrl', url)
    await nextTick()
    expect(setGlobalStateProperty).toHaveBeenCalledWith('communityOverlay', true)
    expect(addSource).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ type: 'raster', tiles: [url], tileSize: 256 }),
    )
    expect(addLayer).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        source: id,
        type: 'raster',
        paint: expect.objectContaining({
          'raster-opacity': 0.6,
          'raster-opacity-transition': { duration: 0 },
        }),
      }),
      'globe-light',
    )
    layers.vm.$emit('update:overlayOpacity', 0.25)
    layers.vm.$emit('update:basemap', 'satellite')
    await nextTick()
    expect(setPaintProperty).toHaveBeenCalledWith(id, 'raster-opacity', 0.25)
    expect(count()).toBe(1)
    handlers.get('webglcontextlost')?.({ point: { x: 0, y: 0 } })
    load()
    expect(count()).toBe(2)
    expect(addLayer).toHaveBeenCalledWith(
      expect.objectContaining({ id, paint: expect.objectContaining({ 'raster-opacity': 0.25 }) }),
      'globe-light',
    )
    expect(wrapper!.vm.$route.fullPath).not.toContain('example.org')
  })

  it('reports missing coverage until the first overlay tile arrives', async () => {
    data.value = rides
    await open('', true, 'lines')
    const layers = wrapper!.getComponent({ name: 'HeatmapLayers' })
    layers.vm.$emit('update:overlayUrl', 'https://tiles.example.org/{z}/{x}/{y}.png')
    await nextTick()
    expect(wrapper!.text()).toContain('activities.heatmap.overlay.loading')
    const point = { x: 0, y: 0 }
    const sourceId = 'community-heatmap'
    handlers.get('sourcedata')!({ point, sourceId })
    handlers.get('sourcedata')!({ point, sourceId: 'basemap-streets', tile: {} })
    handlers.get('idle')!({ point })
    await nextTick()
    expect(wrapper!.text()).toContain('activities.heatmap.overlay.empty')
    handlers.get('sourcedata')!({ point, sourceId, tile: {} })
    await nextTick()
    expect(wrapper!.text()).not.toContain('activities.heatmap.overlay.empty')
  })

  it('isolates overlay errors and removes the layer before its source on disable', async () => {
    data.value = rides
    await open('', false, 'lines')
    const layers = wrapper!.getComponent({ name: 'HeatmapLayers' })
    const sourceId = 'community-heatmap'
    layers.vm.$emit('update:overlayUrl', 'https://example.org/{z}/{x}/{y}.png')
    await nextTick()
    handlers.get('error')!({ point: { x: 0, y: 0 }, sourceId })
    await nextTick()
    expect(wrapper!.text()).not.toContain('activities.heatmap.mapError')
    const retry = wrapper!
      .findAll('button')
      .find((b) => b.text().includes('activities.heatmap.overlay.error'))
    expect(retry).toBeDefined()
    await retry!.trigger('click')
    expect(refreshTiles).toHaveBeenCalledExactlyOnceWith(sourceId)
    layers.vm.$emit('update:overlayUrl', '')
    await nextTick()
    expect(removeLayer).toHaveBeenCalledWith(sourceId)
    expect(removeSource).toHaveBeenCalledWith(sourceId)
    expect(removeLayer).toHaveBeenCalledBefore(removeSource)
    expect(setGlobalStateProperty).toHaveBeenLastCalledWith('communityOverlay', false)
    expect(setStyle).not.toHaveBeenCalled()
    handlers.get('error')!({ point: { x: 0, y: 0 }, sourceId })
    await nextTick()
    expect(wrapper!.text()).not.toContain('activities.heatmap.overlay.error')
  })

  it('reloads each failed source once when connectivity resumes and retires old errors', async () => {
    data.value = rides
    await open('', true, 'lines')
    const event = { point: { x: 0, y: 0 }, sourceId: 'basemap-streets' }
    handlers.get('error')!(event)
    handlers.get('error')!(event)
    window.dispatchEvent(new Event('online'))
    expect(refreshTiles).toHaveBeenCalledExactlyOnceWith('basemap-streets')
    window.dispatchEvent(new Event('online'))
    expect(refreshTiles).toHaveBeenCalledTimes(1)
    await nextTick()
    expect(wrapper!.text()).not.toContain('activities.heatmap.mapError')
  })

  it('keeps failed streets but retires the outgoing globe when switching palettes offline', async () => {
    data.value = rides
    await open('', true, 'lines')
    for (const sourceId of ['earth-dark', 'basemap-streets']) {
      handlers.get('error')!({ point: { x: 0, y: 0 }, sourceId })
    }
    wrapper!.findComponent({ name: 'HeatmapLayers' }).vm.$emit('update:basemap', 'osm')
    await nextTick()
    window.dispatchEvent(new Event('online'))
    expect(refreshTiles).toHaveBeenCalledExactlyOnceWith('basemap-streets')
  })

  it('retries only the failed vector tiles after a network interruption', async () => {
    data.value = rides
    await open('', true, 'lines')
    const tile = { x: 210, y: 96, z: 8, key: '8/210/96' }
    const event = {
      point: { x: 0, y: 0 },
      sourceId: 'basemap-streets',
      tile: { tileID: { canonical: tile } },
    }
    handlers.get('error')!(event)
    handlers.get('error')!(event)
    window.dispatchEvent(new Event('online'))
    expect(refreshTiles).toHaveBeenCalledExactlyOnceWith('basemap-streets', [tile])
  })

  it('starts at the final ride bounds and damps mouse motion consistently across the map', async () => {
    data.value = rides
    await open('', true, 'lines')
    expect(fitBounds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ duration: 0 }),
    )
    expect(mapOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        dragRotate: { around: 'center', movement: 'linear' },
        rotateSpeed: 0.3,
        pitchSpeed: -0.22,
      }),
    )
    expect(setZoomRate).toHaveBeenCalledWith(1 / 180)
    expect(setWheelZoomRate).toHaveBeenCalledWith(1 / 800)
  })

  it('shades the satellite imagery underneath the rides', async () => {
    data.value = rides
    await open('', true, 'lines')
    const layers = addLayer.mock.calls.map(([layer]) => layer.id)
    expect(layers).toContain('globe-light')
    expect(layers.indexOf('globe-light')).toBeLessThan(layers.indexOf('heatmap-tracks-core'))
  })

  it('lifts a top-down rotation after release and suspends terrain only at world scale', async () => {
    data.value = rides
    await open('', true, 'lines')
    const point = { x: 0, y: 0 }
    const originalEvent = new MouseEvent('mousemove', { buttons: 2 })
    getPitch.mockReturnValueOnce(0)
    handlers.get('rotatestart')!({ point, originalEvent })
    await flushPromises()
    expect(easeTo).not.toHaveBeenCalled()
    handlers.get('moveend')!({ point })
    expect(easeTo).toHaveBeenCalledWith(expect.objectContaining({ pitch: 52 }))
    getZoom.mockReturnValueOnce(3)
    handlers.get('zoom')!({ point })
    expect(setTerrain).toHaveBeenLastCalledWith(null)
    handlers.get('zoom')!({ point })
    expect(setTerrain).toHaveBeenLastCalledWith({ source: 'terrain-dem', exaggeration: 1 })
  })

  it.each([true, false])(
    'enables terrain on a rotation gesture without the preset toolbar (desktop=%s)',
    async (desktop) => {
      data.value = rides
      vi.spyOn(HeatRibbon.prototype, 'sync').mockReturnValue(3)
      await open('', desktop, 'lines3d')
      expect(wrapper!.text()).not.toContain('activities.heatmap.angle')
      setTerrain.mockClear()
      const point = { x: 0, y: 0 }
      handlers.get('rotatestart')!({ point })
      handlers.get('rotatestart')!({
        point,
        originalEvent: new MouseEvent('mousemove', { buttons: 1 }),
      })
      await flushPromises()
      expect(setTerrain).not.toHaveBeenCalled()
      const originalEvent = desktop
        ? new MouseEvent('mousemove', { buttons: 2 })
        : { touches: [{}, {}] }
      handlers.get(desktop ? 'rotatestart' : 'pitchstart')!({ point, originalEvent })
      await flushPromises()
      expect(setTerrain).toHaveBeenCalledWith({ source: 'terrain-dem', exaggeration: 1 })
    },
  )
})
