import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustomRenderMethodInput, Map as LibreMap } from 'maplibre-gl'
import { RibbonLayer } from '@/utils/rideRibbon/ribbon'
import { buildCameraPath } from '../../utils/cameraPath'
import type { AlignedTrackPoint } from '../../utils/trackTelemetry'
import Activity3DMap from '../Activity3DMap.vue'
import type { RideMapView } from '@/utils/rideMapView'
import MapProgress from '@/components/map/MapProgress.vue'
import RideMapLayers from '@/components/map/RideMapLayers.vue'

vi.mock(import('../../utils/cameraPath'), { spy: true })
vi.mock('vue-i18n', async (original) => ({
  ...(await original<typeof import('vue-i18n')>()),
  useI18n: () => ({ t: (key: string) => key, locale: ref('en') }),
}))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: { value: { map: {} } } }),
}))
vi.mock('@/features/activities/utils/map3d', async (original) => ({
  ...(await original<typeof import('@/features/activities/utils/map3d')>()),
  loadMapLibre: async () => ({
    Map: TestMap,
    NavigationControl: class {
      onAdd() {
        return document.createElement('div')
      }
      onRemove() {}
    },
    AttributionControl: class {},
  }),
  collapseCompactAttribution: vi.fn<() => void>(),
}))

const created: TestMap[] = []
let map: TestMap
class TestMap {
  constructor(public options: Record<string, unknown>) {
    created.push(this)
  }
  handlers = new Map<string, (data: object) => void>()
  on = (name: string, handler: (data: object) => void) => this.handlers.set(name, handler)
  fire = (name: string, event: object = {}) => this.handlers.get(name)?.(event)
  addControl = vi.fn<() => void>()
  scrollZoom = {
    setWheelZoomRate: vi.fn<(n: number) => void>(),
    setZoomRate: vi.fn<(n: number) => void>(),
  }
  setLayoutProperty = vi.fn<(id: string, key: string, value: string) => void>()
  moveLayer = vi.fn<() => void>()
  setGlobalStateProperty = vi.fn<(key: string, value: boolean) => void>()
  setSky = vi.fn<() => void>()
  setSourceTileLodParams = vi.fn<() => void>()
  writes = vi.fn<(name: string, data: GeoJSON.FeatureCollection) => void>()
  sources = new Set<string>()
  addSource = vi.fn<(id: string, options: unknown) => void>((id) => {
    this.sources.add(id)
  })
  getSource = (id: string) =>
    this.sources.has(id)
      ? { setData: (data: GeoJSON.FeatureCollection) => this.writes(id, data) }
      : undefined
  setPaintProperty = vi.fn<(layer: string, key: string, value: unknown) => void>()
  isSourceLoaded = vi.fn<(id: string) => boolean>(() => false)
  triggerRepaint = vi.fn<() => void>()
  getCanvas = () => this.options.container as HTMLElement
  project = vi.fn<([lng]: [number, number]) => { x: number; y: number }>(([lng]) => ({
    x: (lng - 116) * 50000,
    y: 120,
  }))
  isMoving = vi.fn<() => boolean>(() => false)
  upload = vi.fn<() => void>()
  draws: [start: number, count: number, opacity: number][] = []
  opacity = 1
  colorEnabled = true
  gl = new Proxy(
    {
      colorMask: (enabled: boolean) => {
        this.colorEnabled = enabled
      },
      uniform1f: (name: string, value: number) => {
        if (name === 'opacity') this.opacity = value
      },
      bufferData: this.upload,
      getUniformLocation: (_: unknown, key: string) => key,
      drawArrays: (_: unknown, start: number, count: number) => {
        if (this.colorEnabled) this.draws.push([start, count, this.opacity])
      },
    },
    { get: (target, name: string) => Reflect.get(target, name) ?? (() => true) },
  ) as unknown as WebGL2RenderingContext
  ribbon?: RibbonLayer
  addLayer = vi.fn<(layer: { id: string }) => void>((layer) => {
    if (layer instanceof RibbonLayer) {
      this.ribbon = layer
      layer.onAdd(this as unknown as LibreMap, this.gl)
    }
  })
  renderRibbon() {
    this.draws = []
    this.ribbon!.render(this.gl, {
      defaultProjectionData: { mainMatrix: new Float32Array(16) },
    } as unknown as CustomRenderMethodInput)
  }
  getLayer = vi.fn<(id: string) => boolean>((id) =>
    ['elevation-ribbon', 'route-line', 'route-highlight-line', 'playback-trail-line'].includes(id),
  )
  removeLayer = vi.fn<(id: string) => void>()
  off(name: string, handler: (data: object) => void) {
    if (this.handlers.get(name) === handler) this.handlers.delete(name)
  }
  getCenter = () => ({ lng: 116, lat: 40 })
  getBearing = () => 22
  getPitch = () => 52
  getPadding = () => ({ top: 0, left: 0, right: 0, bottom: 0 })
  getZoom = () => 13
  cameraForBounds = () => ({ zoom: 13 })
  setTerrain = vi.fn<() => void>()
  setCenterClampedToGround = vi.fn<(enabled: boolean) => void>()
  cooperativeGestures = { enable: vi.fn<() => void>() }
  stop = vi.fn<() => void>()
  remove = vi.fn<() => void>()
  resize = vi.fn<() => void>()
  jumpTo = vi.fn<(target: object) => void>()
  easeTo = vi.fn<(target: object, data?: object) => void>()
  fitBounds = vi.fn<(bounds: unknown, options: { maxZoom: number }) => void>()
  finishEntry() {
    this.fire('moveend', this.easeTo.mock.calls.slice(-1)[0]?.[1])
  }
}
const initialView = {
  center: [116, 40] as [number, number],
  zoom: 13,
  bearing: 22,
  pitch: 52,
  basemap: 'dark' as const,
  terrain: false,
  elevation: true,
  relief: 3,
}
const telemetry = Array.from({ length: 6 }, (_, index) => ({
  index,
  lat: 40,
  lng: 116 + index * 0.001,
  distanceM: index * 85,
  elevationM: 50 + index,
  gradePct: 0,
  speedKmh: 20 + index,
  hr: null,
  power: null,
  cadence: null,
  bearing: 90,
  timeS: index * 10,
}))
let cleanup: () => void
async function setup(
  points: AlignedTrackPoint[] = telemetry,
  view: RideMapView | null = initialView,
  replay = false,
) {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const wrapper = mount(Activity3DMap, {
    props: { points: [], telemetry: points, initialView: view, replay, activeIndex: 2 },
  })
  cleanup = () => wrapper.unmount()
  await flushPromises()
  map = created.pop()!
  Object.defineProperties(map.getCanvas(), {
    clientWidth: { value: 390 },
    clientHeight: { value: 360 },
  })
  Object.defineProperty(wrapper.get({ ref: 'dockEl' }).element, 'offsetTop', { value: 310 })
  map.fire('style.load')
  return wrapper
}
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
describe('ride map', () => {
  it('preserves GPS geometry on the route, replay trail and selected range', async () => {
    await setup(telemetry, null)
    for (const id of ['route-segments', 'playback-trail', 'route-highlight']) {
      expect(map.addSource).toHaveBeenCalledWith(id, expect.objectContaining({ tolerance: 0 }))
    }
  })

  it('hands off the preview on the first rendered route, independently of basemap tiles', async () => {
    const wrapper = await setup(telemetry, null)
    map.fire('render')
    expect(wrapper.emitted('routeReady')).toBeUndefined()
    map.isSourceLoaded.mockImplementation((id) => id === 'route-segments')
    map.fire('render')
    expect(wrapper.emitted('routeReady')).toHaveLength(1)
    map.fire('render')
    expect(wrapper.emitted('routeReady')).toHaveLength(1)
  })

  it('opens a card on the same globe, street theme and controls as the main map', async () => {
    const wrapper = await setup(telemetry, null)
    expect(map.options).toMatchObject({
      style: {
        projection: { type: expect.arrayContaining(['vertical-perspective', 'mercator']) },
        state: { lightStreets: { default: false } },
      },
      dragRotate: { around: 'center', movement: 'linear' },
      rotateSpeed: 0.3,
      pitchSpeed: -0.22,
      maxPitch: 75,
    })
    expect(map.scrollZoom.setWheelZoomRate).toHaveBeenCalledWith(1 / 800)
    expect(map.scrollZoom.setZoomRate).toHaveBeenCalledWith(1 / 180)
    const layers = wrapper.getComponent(RideMapLayers)
    expect(layers.props('basemap')).toBe('dark')
    expect(wrapper.get('[aria-pressed=true]').text()).toContain('activities.heatmap.footprints')
    layers.vm.$emit('update:basemap', 'osm')
    await flushPromises()
    expect(map.setGlobalStateProperty).toHaveBeenCalledWith('lightStreets', true)
    expect(map.setPaintProperty).toHaveBeenCalledWith('route-line', 'line-color', '#008062')
    expect(map.setPaintProperty).toHaveBeenCalledWith(
      'route-highlight-line',
      'line-color',
      '#074637',
    )
    expect(map.writes).not.toHaveBeenCalled()
    await wrapper.get('[aria-label="activities.heatmap.globe"]').trigger('click')
    expect(map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ pitch: 0, bearing: 0, duration: 640 }),
    )
    await wrapper.get('[aria-label="activities.heatmap.globe"]').trigger('click')
    expect(map.fitBounds).toHaveBeenCalledOnce()
    await wrapper.get('[aria-label="activities.heatmap.mapOnly"]').trigger('click')
    expect(wrapper.emitted('expand')).toHaveLength(1)
    expect(wrapper.emitted('replay')).toBeUndefined()
  })
  it('enables terrain on right drag, suspending it on the planet without resetting the switch', async () => {
    const wrapper = await setup(telemetry, null)
    map.fire('rotatestart', { originalEvent: new MouseEvent('mousemove', { buttons: 2 }) })
    await flushPromises()
    expect(map.setTerrain).toHaveBeenLastCalledWith({ source: 'terrain-dem', exaggeration: 1 })
    expect(map.easeTo).not.toHaveBeenCalled()
    map.getZoom = () => 4
    map.fire('zoom')
    expect(map.setTerrain).toHaveBeenLastCalledWith(null)
    expect(wrapper.getComponent(RideMapLayers).props('terrain')).toBe(true)
    map.getZoom = () => 9
    map.fire('zoom')
    expect(map.setTerrain).toHaveBeenLastCalledWith({ source: 'terrain-dem', exaggeration: 1 })
  })
  it('frames the elevation track around its legend and leaves a manual pan alone', async () => {
    const wrapper = await setup(telemetry, null)
    await wrapper.findAll('.mode-strip button')[1]!.trigger('click')
    await flushPromises()
    expect(map.fitBounds).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ pitch: 52 }),
    )
    map.fitBounds.mockClear()
    map.fire('dragstart', { originalEvent: new MouseEvent('mousedown') })
    await wrapper.findAll('.mode-strip button')[0]!.trigger('click')
    await flushPromises()
    expect(map.fitBounds).not.toHaveBeenCalled()
  })
  it('uses the same elevation units on the ribbon, replay legend and live reading', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ units: 'imperial' })
    expect(wrapper.get('.legend').text()).toContain('units.ft')
    await wrapper.setProps({ replay: true })
    expect(wrapper.get('.legend').text()).toContain('units.ft')
  })
  it('lets the globe take over an in-flight entry without leaving playback stuck', async () => {
    const wrapper = await setup(telemetry, null)
    await wrapper.setProps({ replay: true })
    await wrapper.get('[aria-label="activities.heatmap.globe"]').trigger('click')
    vi.advanceTimersByTime(150)
    await flushPromises()
    expect(wrapper.text()).toContain('activities.map3d.cameraMode.free')
    expect(map.jumpTo).not.toHaveBeenCalled()
    expect(
      wrapper.get<HTMLInputElement>('input[type=range]').element.valueAsNumber,
    ).toBeGreaterThan(0)
  })
  it('rebuilds the selected elevation after WebGL recovery without moving the camera', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ highlightRange: [1, 4] })
    map.addLayer.mockClear()
    map.fire('webglcontextlost')
    map.fire('style.load')
    expect(map.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'elevation-ribbon' }))
    map.renderRibbon()
    expect(map.draws.slice(0, 3)).toEqual([
      [0, 4, 0.16],
      [2, 8, 1],
      [8, 4, 0.16],
    ])
    expect(map.jumpTo).not.toHaveBeenCalled()
    expect(map.easeTo).not.toHaveBeenCalled()
  })
  it('updates only the ground highlight on flat rides, and only the cursor on hover', async () => {
    const wrapper = await setup(telemetry.map((p) => ({ ...p, elevationM: null })))
    map.setPaintProperty.mockClear()
    await wrapper.setProps({ highlightRange: [1, 4] })
    expect(map.writes.mock.calls.map(([name]) => name)).toEqual(['route-highlight'])
    expect(map.writes.mock.calls[0]![1].features[0]!.geometry).toMatchObject({
      coordinates: telemetry.slice(1, 5).map((p) => [p.lng, p.lat]),
    })
    await wrapper.setProps({ activeIndex: 4 })
    expect(map.writes.mock.calls.map(([name]) => name)).toEqual([
      'route-highlight',
      'playback-cursor',
    ])
    expect(map.setPaintProperty).not.toHaveBeenCalled()
    await wrapper.setProps({ highlightRange: null })
    expect(map.writes).toHaveBeenLastCalledWith('route-highlight', {
      type: 'FeatureCollection',
      features: [],
    })
  })
  it('highlights the original elevated samples across gaps without resending vertices or ground lines', async () => {
    const wrapper = await setup(
      telemetry.map((p, i) => ({ ...p, elevationM: i === 3 ? null : p.elevationM })),
    )
    map.renderRibbon()
    expect(map.draws.slice(0, 2)).toEqual([
      [0, 6, 1],
      [6, 4, 1],
    ])
    await wrapper.setProps({ highlightRange: [1, 5] })
    map.renderRibbon()
    expect(map.writes).not.toHaveBeenCalled()
    expect(map.draws.slice(0, 3)).toEqual([
      [0, 4, 0.16],
      [2, 4, 1],
      [6, 4, 1],
    ])
    expect(map.draws).toHaveLength(6)
    await wrapper.setProps({ highlightRange: null })
    map.renderRibbon()
    expect(map.draws.slice(0, 2)).toEqual([
      [0, 6, 1],
      [6, 4, 1],
    ])
    expect(map.upload).toHaveBeenCalledTimes(1)
  })
  it('clears the ground cursor and restores the selected ribbon after leaving replay', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ highlightRange: [1, 4] })
    await wrapper.setProps({ replay: true })
    map.writes.mockClear()
    await wrapper.setProps({ replay: false })
    expect(map.writes).toHaveBeenCalledWith('playback-cursor', {
      type: 'FeatureCollection',
      features: [],
    })
    map.renderRibbon()
    expect(map.draws.slice(0, 3)).toEqual([
      [0, 4, 0.16],
      [2, 8, 1],
      [8, 4, 0.16],
    ])
  })
  it('limits zoom for a short selection on a tall elevated ridge', async () => {
    const wrapper = await setup(telemetry.map((p, i) => ({ ...p, elevationM: i * 150 })))
    await wrapper.setProps({ highlightRange: [4, 5] })
    expect(map.fitBounds.mock.calls[0]![1].maxZoom).toBeLessThan(12)
  })
  it('delays trail and camera work until entering replay', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ highlightRange: [1, 2], activeIndex: 4 })
    expect(buildCameraPath).not.toHaveBeenCalled()
    await wrapper.setProps({ replay: true })
    expect(buildCameraPath).toHaveBeenCalledOnce()
    expect(map.writes.mock.calls.map(([name]) => name)).toContain('playback-trail')
  })
  it('starts on style readiness and marks only photos within a continuous timed segment', async () => {
    const start = Date.UTC(2026, 11, 1)
    const wrapper = await setup(
      telemetry.map((point, i) => ({
        ...point,
        timestampMs: start + point.timeS * 1000,
        breakBefore: i === 3,
      })),
      {
        ...initialView,
        photoTimes: [-1, 8, 9, 24, 31, 50, 60].map((s) => start + s * 1000),
      },
      true,
    )
    await flushPromises()
    expect(buildCameraPath).toHaveBeenCalled()
    expect(wrapper.find('[aria-label="activities.map3d.pause"]').exists()).toBe(true)
    expect(wrapper.getComponent(MapProgress).props('photoIndices')).toEqual([1, 3, 5])
    await wrapper.setProps({ telemetry })
    expect(wrapper.getComponent(MapProgress).props('photoIndices')).toEqual([])
  })
  it('changes the route opacity only when playback switches states', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ replay: true })
    expect(map.setPaintProperty).toHaveBeenCalledWith('route-line', 'line-opacity', 0.38)
    map.setPaintProperty.mockClear()
    map.finishEntry()
    vi.advanceTimersByTime(96)
    expect(map.setPaintProperty.mock.calls.some(([name]) => name === 'route-line')).toBe(false)
    await wrapper.get('[aria-label="activities.map3d.pause"]').trigger('click')
    expect(map.setPaintProperty).toHaveBeenCalledWith('route-line', 'line-opacity', 0.95)
  })
  it('reads a tapped point, ignores pending hover during a drag and does not pick in replay', async () => {
    const wrapper = await setup(telemetry.map((p) => ({ ...p, elevationM: null })))
    map.fire('mousemove', { point: { x: 50, y: 120 } })
    map.fire('dragstart', { originalEvent: new MouseEvent('mousedown') })
    vi.advanceTimersByTime(32)
    expect(map.project).not.toHaveBeenCalled()
    map.fire('click', { point: { x: 200, y: 120 } })
    map.fire('mouseout')
    expect(wrapper.emitted('update:activeIndex')).toEqual([[4]])
    await wrapper.setProps({ activeIndex: 4 })
    expect(wrapper.text()).toContain('0.34 units.km')
    await wrapper.setProps({ replay: true })
    map.fire('click', { point: { x: 150, y: 120 } })
    expect(wrapper.emitted('update:activeIndex')).toEqual([[4]])
  })
  it('carries over the heatmap camera and colour and restores the overview when replay closes', async () => {
    const wrapper = await setup()
    expect(map.options).toMatchObject({ center: [116, 40], bearing: 22, pitch: 52, zoom: 13 })
    expect(wrapper.text()).toContain('activities.map3d.color.elevation')
    expect(wrapper.find('input[type=range]').exists()).toBe(false)
    await wrapper.setProps({ replay: true })
    expect(map.resize).toHaveBeenCalled()
    expect(map.options).toMatchObject({ cooperativeGestures: false })
    expect(map.cooperativeGestures.enable).not.toHaveBeenCalled()
    expect(map.easeTo).toHaveBeenCalled()
    expect(wrapper.text()).toContain('activities.streams.speed')
    await wrapper.setProps({ replay: false })
    expect(map.cooperativeGestures.enable).not.toHaveBeenCalled()
    map.finishEntry()
    vi.advanceTimersByTime(100)
    expect(map.jumpTo).toHaveBeenCalledTimes(1)
    expect(map.jumpTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [116, 40], bearing: 22, pitch: 52, zoom: 13 }),
    )
    expect(wrapper.emitted('update:activeIndex')?.slice(-1)[0]).toEqual([2])
  })
  it('hands the camera to the first wheel event before automatic follow can reset zoom', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ replay: true })
    map.finishEntry()
    map.fire('wheel', { originalEvent: new WheelEvent('wheel') })
    vi.advanceTimersByTime(150)
    expect(map.jumpTo).not.toHaveBeenCalled()
    await flushPromises()
    expect(wrapper.text()).toContain('activities.map3d.cameraMode.free')
  })
  it('keeps the raised elevation layer from the heatmap until switching to playback', async () => {
    const wrapper = await setup()
    expect(map.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'elevation-ribbon' }))
    await wrapper.setProps({ replay: true })
    expect(map.removeLayer).toHaveBeenCalledWith('elevation-ribbon')
  })
  it('plays the whole ride in a fixed frame with reduced motion until the rider opts into flight', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ highlightRange: [1, 3] })
    map.fitBounds.mockClear()
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
    }))
    await wrapper.setProps({ replay: true })
    vi.advanceTimersByTime(160)
    await flushPromises()
    expect(wrapper.text()).toContain('activities.map3d.cameraMode.free')
    expect(wrapper.getComponent(RideMapLayers).props('terrain')).toBe(false)
    expect(map.fitBounds).toHaveBeenCalledExactlyOnceWith(
      [
        [116, 40],
        [116.005, 40],
      ],
      expect.anything(),
    )
    expect(map.easeTo).not.toHaveBeenCalled()
    expect(map.jumpTo).not.toHaveBeenCalled()
    expect(
      wrapper.get<HTMLInputElement>('input[type=range]').element.valueAsNumber,
    ).toBeGreaterThan(0)
    await wrapper.get('[title="activities.map3d.camera"]').trigger('click')
    expect(wrapper.text()).toContain('activities.map3d.cameraMode.fly')
    map.finishEntry()
    vi.advanceTimersByTime(96)
    expect(map.jumpTo).toHaveBeenCalled()
  })
  it('only follows when the entry finishes and yields to a manual camera', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ replay: true })
    map.fire('moveend')
    vi.advanceTimersByTime(160)
    expect(map.jumpTo).not.toHaveBeenCalled()
    map.finishEntry()
    vi.advanceTimersByTime(160)
    expect(map.jumpTo).toHaveBeenCalled()
    map.jumpTo.mockClear()
    map.fire('dragstart', { originalEvent: new MouseEvent('mousedown') })
    vi.advanceTimersByTime(160)
    expect(map.jumpTo).not.toHaveBeenCalled()
  })
  it('reframes automatically on resize until the user takes over the camera', async () => {
    await setup()
    map.fire('resize')
    expect(map.fitBounds).toHaveBeenCalledTimes(1)
    map.fire('dragstart', { originalEvent: new MouseEvent('mousedown') })
    map.fire('resize')
    expect(map.fitBounds).toHaveBeenCalledTimes(1)
  })
  it('pauses the clock during a scrub and resumes only if it was running', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ replay: true })
    map.finishEntry()
    vi.advanceTimersByTime(64)
    const slider = wrapper.get('input[type=range]')
    Object.defineProperty(slider.element, 'setPointerCapture', {
      value: vi.fn<(id: number) => void>(),
    })
    await slider.trigger('pointerdown')
    await slider.setValue('2')
    map.jumpTo.mockClear()
    vi.advanceTimersByTime(200)
    expect(map.jumpTo).not.toHaveBeenCalled()
    await slider.trigger('pointerup')
    map.finishEntry()
    vi.advanceTimersByTime(96)
    expect(map.jumpTo).toHaveBeenCalled()
    await wrapper.get('[aria-label="activities.map3d.pause"]').trigger('click')
    await slider.trigger('pointerdown')
    await slider.setValue('4')
    await slider.trigger('pointerup')
    map.jumpTo.mockClear()
    vi.advanceTimersByTime(100)
    expect(map.jumpTo).not.toHaveBeenCalled()
    expect(wrapper.find('[aria-label="activities.map3d.play"]').exists()).toBe(true)
    expect(map.setCenterClampedToGround).toHaveBeenLastCalledWith(true)
  })
  it('keeps the readouts stable over gaps without exposing unavailable telemetry', async () => {
    const wrapper = await setup(
      telemetry.map((p, i) => ({ ...p, speedKmh: i === 0 ? null : p.speedKmh, elevationM: null })),
    )
    await wrapper.setProps({ replay: true })
    expect(wrapper.text()).toContain('activities.streams.speed')
    expect(wrapper.text()).not.toContain('activities.streams.elevation')
  })
  it('discards a cancelled entry even if its event arrives during the next one', async () => {
    const wrapper = await setup()
    await wrapper.setProps({ replay: true })
    const stale = map.easeTo.mock.calls.slice(-1)[0]?.[1]
    await wrapper.get('[aria-label="activities.map3d.pause"]').trigger('click')
    await wrapper.get('[aria-label="activities.map3d.play"]').trigger('click')
    map.fire('moveend', stale)
    vi.advanceTimersByTime(64)
    expect(map.jumpTo).not.toHaveBeenCalled()
    map.finishEntry()
    vi.advanceTimersByTime(64)
    expect(map.jumpTo).toHaveBeenCalled()
  })
})
