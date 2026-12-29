import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import PosterMap from '../PosterMap.vue'
import { POSTER_MAP_STYLES } from '../../utils/posterMapStyles'
import i18n from '@/i18n'

let zoom = 11
vi.mock('@/features/activities/utils/map3d', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/activities/utils/map3d')>()),
  loadMapLibre: async () => ({
    Map: class {
      addControl = vi.fn<() => void>()
      on = vi.fn<() => void>()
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
})

it('preserves the selected map extent when enlarging and restoring the preview', async () => {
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
  width = 400
  resize()
  expect(zoom).toBeCloseTo(12)
  zoom = 13.5
  width = 200
  resize()
  expect(zoom).toBeCloseTo(12.5)
  wrapper.unmount()
})
