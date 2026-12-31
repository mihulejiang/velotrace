import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import PosterMap from '../PosterMap.vue'
import { POSTER_MAP_STYLES } from '../../utils/posterMapStyles'
import i18n from '@/i18n'

let zoom = 11
let loaded = false
const listeners = new Map<string, () => void>()
const repaint = vi.fn<() => void>()
const canvas = document.createElement('canvas')
vi.mock('@/features/activities/utils/map3d', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/activities/utils/map3d')>()),
  loadMapLibre: async () => ({
    Map: class {
      addControl = vi.fn<() => void>()
      on = (key: string, fn: () => void) => listeners.set(key, fn)
      once = this.on
      off = (key: string) => listeners.delete(key)
      loaded = () => loaded
      areTilesLoaded = () => loaded
      isMoving = () => false
      getCanvas = () => canvas
      triggerRepaint = repaint
      remove = vi.fn<() => void>()
      setPixelRatio = vi.fn<() => void>()
      getZoom = () => zoom
      setZoom = (z: number) => {
        zoom = z
      }
    },
    AttributionControl: class {},
  }),
}))

afterEach(() => {
  vi.unstubAllGlobals()
  listeners.clear()
  vi.useRealTimers()
  repaint.mockReset()
})

async function mountMap() {
  let resize!: () => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resize = cb
      }
      observe = vi.fn<() => void>()
      disconnect = vi.fn<() => void>()
    },
  )
  const wrapper = mount(PosterMap, {
    props: {
      mapStyle: POSTER_MAP_STYLES.find((s) => s.id === 'blank')!,
      route: [
        { lng: 1, lat: 2 },
        { lng: 1.1, lat: 2.1 },
      ],
      routeColor: '#ffffff',
      exportWidth: 1080,
    },
    global: { plugins: [i18n] },
  })
  let width = 200
  Object.defineProperties(wrapper.element, {
    clientWidth: { get: () => width },
    clientHeight: { get: () => width * 1.25 },
  })
  await flushPromises()
  return {
    wrapper,
    resize,
    setWidth: (w: number) => {
      width = w
    },
  }
}

it('preserves the selected map extent when enlarging and restoring the preview', async () => {
  const { wrapper, resize, setWidth } = await mountMap()
  setWidth(400)
  resize()
  expect(zoom).toBeCloseTo(12)
  zoom = 13.5
  setWidth(200)
  resize()
  expect(zoom).toBeCloseTo(12.5)
  wrapper.unmount()
})

it.each(['idle', 'render'])(
  'settles a pending %s snapshot on unmount and releases listeners',
  async (event) => {
    loaded = event === 'render'
    const { wrapper } = await mountMap()
    const rejected = vi.fn<(error: unknown) => void>()
    void wrapper.vm.snapshot().catch(rejected)
    expect(listeners.has(event)).toBe(true)
    wrapper.unmount()
    await flushPromises()
    expect(rejected).toHaveBeenCalledOnce()
    expect(listeners.has(event)).toBe(false)
  },
)

it('times out an unresponsive map, then captures a synchronous repaint on retry', async () => {
  loaded = false
  const { wrapper } = await mountMap()
  vi.useFakeTimers()
  const rejected = vi.fn<(error: unknown) => void>()
  void wrapper.vm.snapshot().catch(rejected)
  await vi.advanceTimersByTimeAsync(15000)
  expect(rejected).toHaveBeenCalledOnce()
  expect(listeners.has('idle')).toBe(false)
  loaded = true
  repaint.mockImplementationOnce(() => listeners.get('render')?.())
  await expect(wrapper.vm.snapshot()).resolves.toBe(canvas)
  expect(listeners.has('render')).toBe(false)
  wrapper.unmount()
})

it('drops an obsolete map snapshot as soon as the editor aborts', async () => {
  loaded = false
  const { wrapper } = await mountMap()
  const controller = new AbortController()
  const rejected = vi.fn<(error: unknown) => void>()
  void wrapper.vm.snapshot(controller.signal).catch(rejected)
  controller.abort()
  await flushPromises()
  expect(rejected).toHaveBeenCalledOnce()
  expect(listeners.has('idle')).toBe(false)
  wrapper.unmount()
})
