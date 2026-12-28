import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { computed, ref, type Ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import CompareFilmView from '@/features/film/views/CompareFilmView.vue'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import type { CompareHudContent } from '@/features/film/utils/compareHud'
import i18n from '@/i18n'
import { activityUuid, makeActivity } from './fixtures/activity'

function trip(n: number, name: string, distance = 10000, reverse = false) {
  const points = Array.from({ length: distance / 100 + 1 }, (_, i): [number, number] => [
    121,
    31 + (i * 100) / 111195,
  ])
  if (reverse) points.reverse()
  return { ...makeActivity({ id: activityUuid(n), name, distance, activityType: 'ride' }), points }
}
const base = trip(1, 'Base')
const full = trip(2, 'Full')
const partial = trip(3, 'Short', 7000)
const reverse = trip(4, 'Reverse', 10000, true)
const rides = [base, full, partial, reverse]
const lookup = (id: Ref<string | null>) => rides.find((x) => x.id === id.value)
const tracks = ref<typeof rides>([])
const isLoading = ref(false)
const isError = ref(false)
const missingTime = ref(false)
const withPause = ref(false)
const refetch = vi.fn<() => void>()
const init = vi.fn<(p: AlignedTrackPoint[][]) => Promise<void>>()
const draw = vi.fn<(ctx: unknown, w: number, h: number, c: CompareHudContent) => void>()
const mockHeatmap = () => ({
  data: computed(() => ({ tracks: tracks.value })),
  isLoading,
  isError,
  refetch,
})
const useHeatmapQuery = vi.fn<typeof mockHeatmap>(mockHeatmap)
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: ref(null) }),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useDisplayUnits: () => ref('metric'),
  useActivityQuery: (id: Ref<string | null>) => ({ data: computed(() => lookup(id)) }),
  useActivityStreamsQuery: (id: Ref<string | null>) => ({
    data: computed(() => [
      {
        streamType: 'map',
        waypoints: lookup(id)?.points.flatMap(([lon, lat], i) => {
          const sample = (seconds: number) => ({
            lon,
            lat,
            time:
              missingTime.value && id.value !== base.id
                ? null
                : new Date(1700000000000 + seconds * 1000).toISOString(),
          })
          const t = i * 10
          if (!withPause.value) return [sample(t)]
          if (id.value !== base.id) return [sample(t + (i > 50 ? 2 : 0))]
          return i === 50 ? [sample(t), sample(t + 5)] : [sample(t + (i > 50 ? 5 : 0))]
        }),
      },
    ]),
  }),
}))
vi.mock('@/features/heatmap/composables/useHeatmapQuery', () => ({
  useHeatmapQuery: (...args: []) => useHeatmapQuery(...args),
}))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: ref({ branding: { appName: 'VeloTrace' }, map: {} }) }),
}))
vi.mock('@/services/runtime', () => ({
  useVelocutInstalled: () => ref(false),
  useVelocutUrl: () => ref(null),
}))
vi.mock('@/features/film/utils/compareRenderer', () => ({
  CompareMap: class {
    init = init
    overviewCamera() {
      return { center: [121, 31], zoom: 9, pitch: 0, bearing: 0 }
    }
    project() {
      return [0, 0]
    }
    setFrame() {}
    destroy() {}
  },
  RIDER_COLORS: ['red', 'blue'],
}))
vi.mock('@/features/film/utils/compareHud', () => ({
  drawCompareHud: (...args: Parameters<typeof draw>) => draw(...args),
}))

const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  isError.value = isLoading.value = missingTime.value = withPause.value = false
  tracks.value = []
  if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts)
  else Reflect.deleteProperty(document, 'fonts')
})
enableAutoUnmount(afterEach)

async function open(withId?: string) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve() },
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn<CanvasRenderingContext2D['clearRect']>(),
  } as unknown as CanvasRenderingContext2D)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/activity/:id', name: 'activity', component: { template: '<div/>' } },
      { path: '/film/:id', name: 'activity-film', component: { template: '<div/>' } },
      { path: '/compare/:id', name: 'compare', component: CompareFilmView },
    ],
  })
  await router.push({
    name: 'compare',
    params: { id: base.id },
    query: withId ? { with: withId } : {},
  })
  const view = mount(RouterView, {
    global: {
      plugins: [router, i18n],
      stubs: { FilmMusicPicker: true, VelocutSendDialog: true },
    },
  })
  await flushPromises()
  const button = (label: string) => view.findAll('button').find((b) => b.text().includes(label))!
  const canExport = () => !button(i18n.global.t('film.export.start')).element.disabled
  return { view, router, button, canExport }
}

describe('compare film', () => {
  it('credits the vector tiles when switching from satellite to the standard map', async () => {
    tracks.value = [base, full]
    const { button } = await open(full.id)
    expect(draw.mock.calls.at(-1)![3].attribution).toContain('Esri')
    await button(i18n.global.t('activities.map3d.basemap.osm')).trigger('click')
    await flushPromises()
    expect(draw.mock.calls.at(-1)![3].attribution).toBe('© OpenStreetMap contributors')
  })

  it('waits for all candidates, falls back to the full base, and lets the user switch', async () => {
    tracks.value = [partial, reverse, full]
    isLoading.value = true
    const { router, button, view, canExport } = await open()
    expect(view.get('a').attributes('href')).toContain('/activity/')
    expect(router.currentRoute.value.query.with).toBeUndefined()
    isLoading.value = false
    await flushPromises()
    expect(router.currentRoute.value.query.with).toBe(full.id)
    expect(useHeatmapQuery).toHaveBeenCalledWith(
      expect.objectContaining({ value: expect.objectContaining({ compareDistance: 10000 }) }),
      'compare',
    )
    expect(view.text()).not.toContain(reverse.name)
    const short = button(partial.name)
    expect(short.text()).toContain(i18n.global.t('film.compare.partialLabel'))
    await short.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.with).toBe(partial.id)
    expect(canExport()).toBe(true)
    const section = init.mock.calls.at(-1)![0]
    for (const route of section) expect(route.at(-1)!.distanceM).toBeCloseTo(7000, 0)
    const content = draw.mock.calls.at(-1)![3]
    expect(content.results[0]!.values).toEqual(['11:40', '11:40'])
    expect(content.title).toContain(i18n.global.t('film.compare.sharedSection'))
    expect(content.winnerLine).toContain(i18n.global.t('film.compare.tie'))
  })
  it('keeps stationary GPS fixes for the verdict even when the map omits them', async () => {
    withPause.value = true
    tracks.value = [base, full]
    const { button } = await open(full.id)
    const result = () => draw.mock.calls.at(-1)![3].results[0]!
    expect(result().values).toEqual(['16:40', '16:42'])
    expect(result().better).toBe(0)
    await button(i18n.global.t('film.compare.elapsed')).trigger('click')
    await flushPromises()
    expect(result().values).toEqual(['16:45', '16:42'])
    expect(result().better).toBe(1)
  })

  it('never automatically picks a partial match', async () => {
    tracks.value = [base, partial]
    const { router, view } = await open()
    expect(router.currentRoute.value.query.with).toBeUndefined()
    expect(view.text()).toContain(i18n.global.t('film.compare.pick'))
  })
  it.each([reverse.id, base.id, 'malformed', activityUuid(99)])(
    'rechecks a direct URL with %s',
    async (id) => {
      tracks.value = [base, full]
      const { view, canExport } = await open(id)
      expect(view.text()).toContain(i18n.global.t('film.compare.unmatched'))
      expect(canExport()).toBe(false)
      expect(init).not.toHaveBeenCalled()
      expect(draw).not.toHaveBeenCalled()
    },
  )
  it('leaves the map and export disabled for an untimed direct URL', async () => {
    missingTime.value = true
    const { view, canExport } = await open(partial.id)
    expect(view.text()).toContain(i18n.global.t('film.compare.noTime'))
    expect(canExport()).toBe(false)
    expect(init).not.toHaveBeenCalled()
  })
  it('offers a retry after a failed query and distinguishes an empty result', async () => {
    isError.value = true
    const { view, button } = await open()
    expect(view.text()).not.toContain(i18n.global.t('film.compare.noCandidates'))
    await button(i18n.global.t('activities.error.retry')).trigger('click')
    expect(refetch).toHaveBeenCalledOnce()
    isError.value = false
    await flushPromises()
    expect(view.text()).toContain(i18n.global.t('film.compare.noCandidates'))
  })
})
