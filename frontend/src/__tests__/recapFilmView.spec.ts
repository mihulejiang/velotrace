import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref, type ComputedRef } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type LocationQueryRaw } from 'vue-router'

import * as filmExport from '@/features/film/utils/filmExport'
import * as hud from '@/features/film/utils/recapHud'
import { RecapMap } from '@/features/film/utils/recapRenderer'
import RecapFilmView from '@/features/film/views/RecapFilmView.vue'
import type { HeatmapFilters } from '@/features/heatmap/types'
import i18n from '@/i18n'
import { createNativeFileBlob } from '@/lib/download'
import { parseIsoDate, todayIsoDate, toIsoDate } from '@/utils/datetime'

const hidden = ref(false)
const photoError = ref(false)
const photoTruncated = ref(false)
let failThumbnail = false
let filters: ComputedRef<HeatmapFilters>
vi.mock('@/features/heatmap/composables/useHeatmapQuery', () => ({
  useHeatmapQuery: (params: ComputedRef<HeatmapFilters>) => {
    filters = params
    return {
      data: ref({
        tracks: [
          {
            id: 'one',
            name: 'January',
            get hiddenFields() {
              return hidden.value ? ['hide_start_time'] : []
            },
            activityType: 'gravel_ride',
            startTime: '2024-12-31T21:00:00Z',
            timezone: 'UTC+05:30',
            points: [
              [10, 20],
              [11, 21],
            ],
            distance: 1000,
            elevationGain: 5,
            totalTimerTime: 90,
          },
          {
            id: 'two',
            name: 'Second ride',
            startTime: '2025-01-02T10:00:00Z',
            points: [
              [20, 30],
              [21, 31],
            ],
            distance: 1000,
            elevationGain: 4,
            totalTimerTime: 80,
          },
        ],
      }),
      isLoading: ref(false),
      isError: ref(false),
    }
  },
  useFootprintPhotosQuery: () => ({
    isError: photoError,
    isFetching: ref(false),
    data: ref({
      truncated: photoTruncated,
      photos: [
        { activityId: 'one', thumbUrl: '/one.jpg' },
        { activityId: 'other', thumbUrl: '/other.jpg' },
        { activityId: null, thumbUrl: '/unknown.jpg' },
      ],
    }),
  }),
}))
vi.mock('@/features/film/utils/recapRenderer', () => ({
  recapCameraAt: () => ({}),
  RecapMap: class {
    init() {
      return new Promise<void>(() => {})
    }
    cameraFor() {
      return {}
    }
    setFrame() {
      return { x: 30, y: 45 }
    }
    waitForTiles() {
      return true
    }
    destroy() {}
  },
}))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: ref({ branding: { appName: 'VeloTrace' }, map: {} }) }),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useDisplayUnits: () => ref('metric'),
}))
vi.mock('@/services/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/runtime')>()),
  useVelocutInstalled: () => ref(false),
  useVelocutUrl: () => ref(null),
}))

const previousState = window.history.state
const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
enableAutoUnmount(afterEach)
afterEach(() => {
  hidden.value = false
  photoError.value = false
  photoTruncated.value = false
  failThumbnail = false
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.history.replaceState(previousState, '')
  if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts)
  else Reflect.deleteProperty(document, 'fonts')
})
async function mountView(query: LocationQueryRaw, back: string | null = null) {
  const photos: string[] = []
  vi.stubGlobal(
    'Image',
    class {
      onload?: () => void
      onerror?: () => void
      set src(url: string) {
        photos.push(url)
        queueMicrotask(() => (failThumbnail ? this.onerror?.() : this.onload?.()))
      }
    },
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve() },
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/summary', name: 'summary', component: { template: '<div />' } },
      { path: '/other', component: { template: '<div />' } },
      { path: '/film/recap', name: 'recap-film', component: RecapFilmView },
    ],
  })
  if (back) await router.push(back)
  await router.push({ name: 'recap-film', query })
  window.history.replaceState({ back }, '')
  const wrapper = mount(RouterView, {
    global: { plugins: [router, i18n], stubs: { VelocutSendDialog: true } },
  })
  await flushPromises()
  return { wrapper, router, photos }
}
const period = { mode: 'range', from: '2025-01-01', to: '2025-01-07' }
describe('RecapFilmView from statistics', () => {
  it('credits the vector tiles when switching from satellite to the standard map', async () => {
    vi.spyOn(RecapMap.prototype, 'init').mockResolvedValue(undefined)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn<CanvasRenderingContext2D['clearRect']>(),
    } as unknown as CanvasRenderingContext2D)
    const draw = vi.spyOn(hud, 'drawRecapHud').mockImplementation(() => {})
    const { wrapper } = await mountView(period)
    expect(draw.mock.calls.at(-1)![3].attribution).toContain('Esri')
    await wrapper
      .findAll('button')
      .find((el) => el.text() === i18n.global.t('activities.map3d.basemap.osm'))!
      .trigger('click')
    await flushPromises()
    expect(draw.mock.calls.at(-1)![3].attribution).toBe('© OpenStreetMap contributors')
  })

  it.each(['query', 'thumbnail', 'legacy'])(
    'reports incomplete %s photo data on the recap itself',
    async (source) => {
      photoError.value = source === 'query'
      failThumbnail = source === 'thumbnail'
      photoTruncated.value = source === 'legacy'
      const { wrapper } = await mountView(period)
      expect(wrapper.get('[role="status"]').text()).toContain(
        i18n.global.t('film.recap.photosIncomplete'),
      )
    },
  )
  it('omits calendar labels across the film, keeps trip days and invalidates stale exports', async () => {
    hidden.value = true
    vi.spyOn(RecapMap.prototype, 'init').mockResolvedValue(undefined)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const draw = vi.spyOn(hud, 'drawRecapHud').mockImplementation(() => {})
    vi.spyOn(filmExport, 'exportFilm').mockImplementation(async ({ drawFrame, fps }) => {
      for (let i = 0; i < 30; i++) await drawFrame(i * fps, {} as CanvasRenderingContext2D)
      return { blob: createNativeFileBlob('exports/trip.mp4', 'video/mp4'), incompleteFrames: 0 }
    })
    const shareFile = vi
      .fn<() => Promise<{ shared: boolean }>>()
      .mockResolvedValue({ shared: false })
    const deleteFile = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: { shareFile, deleteFile } } })
    const { wrapper } = await mountView({ ...period, mode: 'trip' })
    await wrapper
      .findAll('button')
      .find((el) => el.text() === i18n.global.t('film.export.start'))!
      .trigger('click')
    await flushPromises()
    expect(draw).toHaveBeenCalled()
    const content = draw.mock.calls[0]![3]
    expect(content.highlights.join(' ')).not.toMatch(/[:：]\s*·|January|Second ride/)
    const frames = draw.mock.calls.map((args) => args[4])
    const duration = content.counters.at(-1)!.value(frames.at(-1)!.recap)
    expect(duration).toEqual({ value: '02:50', unit: '' })
    expect.soft(frames.some((frame) => frame.activeLabel?.includes('2025-'))).toBe(false)
    expect.soft(frames.some((frame) => frame.recap.chapter === 1)).toBe(true)
    expect(frames.some((frame) => frame.recap.active && frame.head?.x === 30)).toBe(true)
    expect(shareFile).toHaveBeenCalledWith(
      expect.objectContaining({ filename: expect.stringContaining('trip-rides-') }),
    )
    expect(deleteFile).not.toHaveBeenCalled()
    hidden.value = false
    await flushPromises()
    expect(deleteFile).toHaveBeenCalledOnce()
  })

  it('keeps the export busy until the native file share completes', async () => {
    vi.spyOn(RecapMap.prototype, 'init').mockResolvedValue(undefined)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.spyOn(filmExport, 'exportFilm').mockResolvedValue({
      blob: createNativeFileBlob('exports/film.mp4', 'video/mp4'),
      incompleteFrames: 0,
    })
    let finishShare!: () => void
    const shareFile = vi.fn<() => Promise<{ shared: boolean }>>(
      () =>
        new Promise<{ shared: boolean }>((resolve) => {
          finishShare = () => resolve({ shared: true })
        }),
    )
    const deleteFile = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: { shareFile, deleteFile } } })
    const { wrapper } = await mountView(period)
    const button = wrapper
      .findAll('button')
      .find((el) => el.text() === i18n.global.t('film.export.start'))!
    await button.trigger('click')
    await flushPromises()
    expect(shareFile).toHaveBeenCalledWith({
      path: 'exports/film.mp4',
      mimeType: 'video/mp4',
      filename: 'velotrace-recap-2025-01-01_2025-01-07-landscape-30s.mp4',
    })
    expect(button.element.disabled).toBe(true)
    expect(deleteFile).not.toHaveBeenCalled()
    finishShare()
    await flushPromises()
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: 'exports/film.mp4' })
    expect(button.element.disabled).toBe(false)
  })

  it('keeps the selected type and matching photos until the user clears the filter', async () => {
    const { wrapper, router, photos } = await mountView({ ...period, type: 'gravel_ride' })
    expect(filters.value).toEqual({
      startDate: period.from,
      endDate: period.to,
      activityType: 'gravel_ride',
      sport: '',
    })
    expect(photos).toEqual(['/one.jpg'])
    const label = i18n.global.t('activities.types.gravelRide')
    const clear = wrapper.get(
      'button[aria-label="' + i18n.global.t('film.recap.clearType', { type: label }) + '"]',
    )
    expect(clear.text()).toContain(label)
    await clear.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual(period)
    expect(filters.value).toEqual({
      startDate: period.from,
      endDate: period.to,
      activityType: null,
      sport: 'bike',
    })
  })
  it('loads photos only for selected rides, even without a sport filter', async () => {
    const { wrapper, photos } = await mountView(period)
    expect(photos).toEqual(['/one.jpg'])
    photos.length = 0
    const box = wrapper.get('input[type=checkbox]')
    await box.setValue(false)
    await flushPromises()
    expect(photos).toEqual([])
    await box.setValue(true)
    await flushPromises()
    expect(photos).toEqual(['/one.jpg'])
  })

  it('uses the ride’s FIT offset across New Year', async () => {
    const { wrapper } = await mountView(period)
    const jan1 = new Intl.DateTimeFormat(i18n.global.locale.value, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(period.from))
    expect(wrapper.get('li').text()).toContain(jan1)
  })
  it.each(['2025-02-29', '2025-03-10'])(
    'rejects invalid or inverted start date %s',
    async (from) => {
      await mountView({ mode: 'range', from, to: '2025-02-28' })
      expect(filters.value).toMatchObject({ startDate: '2025-01-30', endDate: '2025-02-28' })
    },
  )
  it('allows the inclusive end of the current week even if it is later than today', async () => {
    const from = todayIsoDate()
    const lastDay = parseIsoDate(from)
    lastDay.setUTCDate(lastDay.getUTCDate() + 6)
    const to = toIsoDate(lastDay)
    const { wrapper } = await mountView({ mode: 'range', from, to })
    expect(filters.value).toMatchObject({ startDate: from, endDate: to })
    expect(
      wrapper.get<HTMLInputElement>('input[type="date"]:last-child').element.checkValidity(),
    ).toBe(true)
  })
  it('accepts the earliest year the statistics view allows', async () => {
    await mountView({ year: '1900' })
    expect(filters.value).toMatchObject({ startDate: '1900-01-01', endDate: '1900-12-31' })
  })
  it('keeps the activity filter across year changes', async () => {
    const { wrapper } = await mountView({ year: '2025', type: 'ride' })
    await wrapper
      .get('button[aria-label="' + i18n.global.t('film.recap.previousYear') + '"]')
      .trigger('click')
    await flushPromises()
    expect(filters.value).toEqual({
      startDate: '2024-01-01',
      endDate: '2024-12-31',
      activityType: 'ride',
      sport: '',
    })
  })
  it.each([['unknown'], ['run'], [['ride', 'gravel_ride']]])(
    'ignores unsupported or repeated type %j',
    async (type) => {
      await mountView({ type })
      expect(filters.value).toMatchObject({ activityType: null, sport: 'bike' })
    },
  )
  it.each([
    ['/summary?viewType=month&month=2025-01', '/summary?viewType=month&month=2025-01'],
    ['/other', '/summary'],
    [null, '/summary'],
  ])('returns to statistics from history entry %s', async (back, expected) => {
    const { wrapper, router } = await mountView(period, back)
    await wrapper
      .findAll('button,a')
      .find((el) => el.text() === i18n.global.t('film.recap.back'))!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(expected)
  })
})
