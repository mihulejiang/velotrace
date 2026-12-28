import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import { useToasts } from '@/composables/useToasts'
import * as filmClips from '@/features/film/composables/useFilmClips'
import * as filmAudio from '@/features/film/utils/filmAudio'
import { startFromFileName } from '@/features/film/utils/filmClips'
import * as filmExport from '@/features/film/utils/filmExport'
import * as filmHud from '@/features/film/utils/filmHud'
import CompareFilmView from '@/features/film/views/CompareFilmView.vue'
import FilmStudioView from '@/features/film/views/FilmStudioView.vue'
import RecapFilmView from '@/features/film/views/RecapFilmView.vue'
import i18n from '@/i18n'
import * as download from '@/lib/download'
import { activityUuid, makeActivity } from './fixtures/activity'

const ride = ref(makeActivity({ startTime: '2026-11-30T19:00:00Z', timezone: 'UTC+05:30' }))
const clipName = 'VID_20261201_003005.mp4'
const velocutInstalled = ref(false)
const paintMap = vi.fn<() => void>()
const studioUser = ref<{ id: string } | null>(null)

vi.mock('@/features/auth/stores/auth', () => ({ useAuthStore: () => ({ isAuthenticated: false }) }))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: studioUser }),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useDisplayUnits: () => ref('metric'),
  useActivityQuery: () => ({ data: ride }),
  useActivityStreamsQuery: () => ({
    data: ref([
      {
        streamType: 'map',
        waypoints: [
          { lat: 31, lon: 121, time: '2026-11-30T19:00:00Z' },
          { lat: 31.01, lon: 121, time: '2026-11-30T19:00:10Z' },
        ],
      },
    ]),
  }),
}))
vi.mock('@/features/heatmap/composables/useHeatmapQuery', () => ({
  useFootprintPhotosQuery: () => ({ data: ref(null), isFetching: ref(false), isError: ref(false) }),
  useHeatmapQuery: () => ({
    data: ref({
      tracks: [
        {
          ...ride.value,
          points: [
            [121, 31],
            [121.01, 31.01],
          ],
        },
      ],
    }),
  }),
}))
vi.mock('@/features/activities/composables/useRoutePlaces', () => ({
  useRoutePlaces: () => ({ places: ref([]), pending: ref(false) }),
}))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: ref({ branding: { appName: 'VeloTrace' }, map: {} }) }),
}))
vi.mock('@/services/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/runtime')>()),
  useVelocutInstalled: () => velocutInstalled,
  useVelocutUrl: () => ref(null),
}))
vi.mock('@/features/film/utils/filmRenderer', () => ({
  FILM_PIXEL_RATIO: 1,
  filmBasemapAttribution: (_b: string, fallback: string) => fallback.replace(/&copy;/g, '©'),
  recommendedExaggeration: () => 1.5,
  FilmMap: class {
    map = {
      on: (_event: 'render', handler: () => void) => paintMap.mockImplementation(handler),
      triggerRepaint: () => paintMap(),
    }
    async init() {}
    setColorStops() {}
    setAtmosphere() {}
    overviewCamera() {
      return { center: [121, 31], zoom: 9, pitch: 0, bearing: 0 }
    }
    outroOverviewCamera() {
      return { center: [121, 31], zoom: 9, pitch: 0, bearing: 0 }
    }
    project() {
      return null
    }
    setFrame() {}
    destroy() {}
  },
}))
vi.mock('@/features/film/utils/compareRenderer', async () => ({
  CompareMap: (await import('@/features/film/utils/filmRenderer')).FilmMap,
  RIDER_COLORS: ['red', 'blue'],
}))
vi.mock('@/features/film/utils/recapRenderer', () => ({
  RecapMap: class {
    async init() {}
    cameraFor() {
      return {}
    }
    destroy() {}
  },
}))
vi.mock('@/features/film/services/clipStore', () => ({
  loadClips: async () => [{ file: new File([], clipName), highlight: null }],
}))
vi.mock('@/features/film/utils/filmClipMedia', () => ({
  clipSourceId: (file: File) => file.name,
  readClipSource: async (file: File, timezone: string) => ({
    id: file.name,
    name: file.name,
    startMs: startFromFileName(file.name, timezone),
    durationS: 3,
    decodable: true,
    hasAudio: false,
  }),
}))

const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
enableAutoUnmount(afterEach)
afterEach(() => {
  vi.restoreAllMocks()
  paintMap.mockReset()
  const { toasts, dismiss } = useToasts()
  toasts.value.forEach(({ id }) => dismiss(id))
  ride.value.privacy.hideStartTime = false
  velocutInstalled.value = false
  vi.unstubAllGlobals()
  vi.useRealTimers()
  if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts)
  else Reflect.deleteProperty(document, 'fonts')
})

async function mountStudio(name = 'activity-film') {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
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
  const context = {
    clearRect: vi.fn<CanvasRenderingContext2D['clearRect']>(),
  } as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    name === 'activity-film' ? context : null,
  )
  const draw = vi.spyOn(filmHud, 'drawFilmHud').mockImplementation(() => {})
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/activity/:id', name: 'activity', component: { template: '<div />' } },
      { path: '/film/:id', name: 'activity-film', component: FilmStudioView },
      { path: '/compare/:id', name: 'compare', component: CompareFilmView },
      { path: '/activity/:id/compare', name: 'activity-compare', component: CompareFilmView },
      { path: '/recap', name: 'recap', component: RecapFilmView },
    ],
  })
  await router.push({
    name,
    params: name === 'recap' ? {} : { id: ride.value.id },
    query: name === 'compare' ? { with: activityUuid(2) } : {},
  })
  const view = mount(RouterView, {
    global: {
      plugins: [router, i18n],
      stubs: { FilmTimeline: true, VelocutImportDialog: true, VelocutSendDialog: true },
    },
  })
  await flushPromises()
  return { view, draw }
}

it('resamples the paused preview when the map finishes painting new tiles', async () => {
  const { draw } = await mountStudio()
  draw.mockClear()
  paintMap()
  expect(draw).toHaveBeenCalledOnce()
  expect(draw.mock.lastCall![4].t).toBe(0)
})

it('keeps the comparison entry in the ride creation menu only', async () => {
  studioUser.value = { id: ride.value.userId! }
  try {
    const { view } = await mountStudio()
    expect(view.text()).not.toContain(i18n.global.t('film.compare.open'))
  } finally {
    studioUser.value = null
  }
})

describe.each(['activity-film', 'compare', 'recap'])('%s soundtrack', (name) => {
  const message = i18n.global.t('film.music.decodeFailed')
  const remove = `button[aria-label="${i18n.global.t('film.music.remove')}"]`
  const errors = () =>
    useToasts()
      .toasts.value.filter((toast) => toast.kind === 'error')
      .map((toast) => toast.message)

  async function mountSoundtrack() {
    const decode = vi.fn<AudioContext['decodeAudioData']>().mockResolvedValue({
      duration: 20,
      sampleRate: 48000,
      numberOfChannels: 0,
      length: 0,
    } as AudioBuffer)
    vi.stubGlobal(
      'AudioContext',
      class {
        decodeAudioData = decode
        close() {}
      },
    )
    const output = vi
      .spyOn(filmExport, 'exportFilm')
      .mockResolvedValue({ blob: new Blob(), incompleteFrames: 0 })
    vi.spyOn(download, 'downloadBlob').mockResolvedValue(undefined)
    const { view } = await mountStudio(name)
    const mix = vi
      .spyOn(filmAudio, 'mixSoundtrack')
      .mockImplementation(async (track) => track?.buffer ?? null)
    const input = view.get('input[accept="audio/*"]')
    async function choose(fileName: string) {
      Object.defineProperty(input.element, 'files', {
        configurable: true,
        value: [new File([], fileName)],
      })
      await input.trigger('change')
      await flushPromises()
    }
    const button = (label: string) => view.findAll('button').find((b) => b.text() === label)!
    const start = button(i18n.global.t('film.export.start'))
    return { view, decode, mix, output, choose, button, start }
  }

  it('blocks export after a failed first selection until the user dismisses the error', async () => {
    const { view, decode, choose, start, output } = await mountSoundtrack()
    expect(view.find(remove).exists()).toBe(false)
    decode.mockRejectedValueOnce(new Error('invalid audio'))
    await choose('broken.wav')
    expect(view.text()).toContain(message)
    expect(view.text()).not.toContain('broken.wav')
    await start.trigger('click')
    await flushPromises()
    expect(output).not.toHaveBeenCalled()
    expect(errors()).toEqual([message, message])

    await view.get(remove).trigger('click')
    expect(view.text()).not.toContain(message)
    expect(view.find(remove).exists()).toBe(false)
    await start.trigger('click')
    await flushPromises()
    expect(output).toHaveBeenCalledOnce()
    expect(output.mock.calls[0]![0].audio).toBeNull()
  })

  it('removes a selected track and exports without it', async () => {
    const { view, choose, start, output } = await mountSoundtrack()
    await choose('music.wav')
    expect(view.text()).toContain('music.wav')
    await view.get(remove).trigger('click')
    expect(view.text()).not.toContain('music.wav')
    await start.trigger('click')
    await flushPromises()
    expect(output).toHaveBeenCalledOnce()
    expect(output.mock.calls[0]![0].audio).toBeNull()
  })

  it('reports a late remix failure, blocks muted exports and waits for a successful remix', async () => {
    const { view, choose, mix, button, start, output } = await mountSoundtrack()
    await choose('music.wav')
    expect(view.text()).toContain('music.wav')
    expect(errors()).toEqual([])

    mix.mockRejectedValueOnce(new Error('mix failed'))
    await button(i18n.global.t('film.seconds', { n: 60 })).trigger('click')
    await flushPromises()
    expect(view.text()).toContain(message)
    expect(errors()).toEqual([message])
    await start.trigger('click')
    await flushPromises()
    expect(output).not.toHaveBeenCalled()
    expect(errors()).toEqual([message, message])
    expect(start.element.disabled).toBe(false)

    let finish!: (audio: AudioBuffer) => void
    mix.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await button(i18n.global.t('film.seconds', { n: 30 })).trigger('click')
    await start.trigger('click')
    await flushPromises()
    expect(output).not.toHaveBeenCalled()
    expect(start.element.disabled).toBe(true)
    const soundtrack = { duration: 30 } as AudioBuffer
    finish(soundtrack)
    await flushPromises()
    expect(view.text()).not.toContain(message)
    expect(output).toHaveBeenCalledOnce()
    expect(output.mock.calls[0]![0].audio).toBe(soundtrack)

    let fail!: (error: Error) => void
    mix.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    await button(i18n.global.t('film.seconds', { n: 60 })).trigger('click')
    await start.trigger('click')
    await flushPromises()
    fail(new Error('mix failed while exporting'))
    await flushPromises()
    expect(output).toHaveBeenCalledOnce()
    expect(start.element.disabled).toBe(false)
    expect(errors()).toEqual([message, message, message])

    await view.get(remove).trigger('click')
    expect(view.text()).not.toContain(message)
    expect(view.text()).not.toContain('music.wav')
    await start.trigger('click')
    await flushPromises()
    expect(output).toHaveBeenCalledTimes(2)
    expect(output.mock.calls[1]![0].audio).toBeNull()
  })
})

describe.each(['activity-film', 'compare', 'recap'])('%s native exports', (name) => {
  async function mountExport() {
    const files = ['exports/film-1.mp4', 'exports/film-2.mp4', 'exports/film-3.mp4']
    const output = vi.spyOn(filmExport, 'exportFilm')
    for (const path of files) {
      output.mockResolvedValueOnce({
        blob: download.createNativeFileBlob(path, 'video/mp4'),
        incompleteFrames: 0,
      })
    }
    const shareFile = vi
      .fn<(options: { path: string }) => Promise<{ shared: boolean }>>()
      .mockResolvedValue({ shared: true })
    const deleteFile = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: { shareFile, deleteFile } } })
    const { view } = await mountStudio(name)
    const button = (label: string) => view.findAll('button').find((b) => b.text() === label)!
    async function start() {
      await button(i18n.global.t('film.export.start')).trigger('click')
      await flushPromises()
    }
    async function retry() {
      await button(i18n.global.t('film.export.retryShare')).trigger('click')
      await flushPromises()
    }
    return { view, files, button, start, shareFile, deleteFile, output, retry }
  }

  it('keeps the current VeloCut handle until replacement, editing or unmount', async () => {
    velocutInstalled.value = true
    const { view, files, button, start, deleteFile } = await mountExport()
    const send = i18n.global.t('film.velocut.send')
    await start()
    expect(button(send)).toBeDefined()
    expect(deleteFile).not.toHaveBeenCalled()
    await start()
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: files[0] })
    expect(button(send)).toBeDefined()
    await button(i18n.global.t('film.seconds', { n: 60 })).trigger('click')
    expect(deleteFile).toHaveBeenNthCalledWith(2, { path: files[1] })
    expect(button(send)).toBeUndefined()
    await start()
    view.unmount()
    expect(deleteFile).toHaveBeenNthCalledWith(3, { path: files[2] })
    expect(deleteFile).toHaveBeenCalledTimes(3)
  })

  it('releases successful exports but keeps a failed share available until unmount', async () => {
    const { view, files, start, shareFile, deleteFile, button } = await mountExport()
    await start()
    expect(shareFile).toHaveBeenCalledBefore(deleteFile)
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: files[0] })
    shareFile.mockRejectedValueOnce(new Error('sharing failed'))
    await start()
    expect(deleteFile).toHaveBeenCalledTimes(1)
    expect(button(i18n.global.t('film.export.retryShare'))).toBeDefined()
    view.unmount()
    expect(deleteFile).toHaveBeenNthCalledWith(2, { path: files[1] })
    expect(deleteFile).toHaveBeenCalledTimes(2)
  })

  it('retries a cancelled or failed native share without encoding the film again', async () => {
    const { files, start, retry, shareFile, deleteFile, output } = await mountExport()
    const messages = () => useToasts().toasts.value.map((item) => item.message)
    shareFile.mockResolvedValueOnce({ shared: false }).mockRejectedValueOnce(new Error('offline'))
    await start()
    expect(messages()).toEqual([i18n.global.t('film.export.shareCancelled')])
    await retry()
    expect(messages().at(-1)).toBe(i18n.global.t('film.export.shareFailed'))
    expect(deleteFile).not.toHaveBeenCalled()
    await retry()
    expect(messages().at(-1)).toBe(i18n.global.t('app.share.handedOff'))
    expect(messages()).not.toContain(i18n.global.t('film.export.done'))
    expect(output).toHaveBeenCalledOnce()
    expect(shareFile.mock.calls.map(([options]) => options.path)).toEqual(Array(3).fill(files[0]))
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: files[0] })
  })

  it('invalidates a cancelled share when editing the film', async () => {
    const { files, start, button, shareFile, deleteFile, output } = await mountExport()
    shareFile.mockResolvedValueOnce({ shared: false })
    await start()
    expect(deleteFile).not.toHaveBeenCalled()
    await button(i18n.global.t('film.seconds', { n: 60 })).trigger('click')
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: files[0] })
    await start()
    expect(output).toHaveBeenCalledTimes(2)
    expect(shareFile.mock.calls.at(-1)![0].path).toBe(files[1])
  })

  it('drops the handle when VeloCut becomes unavailable or sharing outlives the view', async () => {
    velocutInstalled.value = true
    const { view, files, start, shareFile, deleteFile } = await mountExport()
    await start()
    velocutInstalled.value = false
    await flushPromises()
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: files[0] })

    velocutInstalled.value = true
    let finish!: () => void
    shareFile.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve({ shared: false }))),
    )
    await start()
    view.unmount()
    expect(deleteFile).toHaveBeenCalledTimes(1)
    finish()
    await flushPromises()
    expect(deleteFile).toHaveBeenNthCalledWith(2, { path: files[1] })
  })
})

describe('FilmStudioView ride timezone', () => {
  it('maps the camera wall clock to a UTC instant across a month boundary', () => {
    expect(startFromFileName(clipName, 'UTC+05:30')).toBe(Date.parse('2026-11-30T19:00:05Z'))
  })

  it('discards the saved default title when privacy now hides the original name', async () => {
    ride.value.privacy.hideStartTime = true
    const key = 'velotrace.film.v1.' + ride.value.id
    localStorage.setItem(key, JSON.stringify({ title: ride.value.name }))
    try {
      const { view, draw } = await mountStudio()
      expect(view.get<HTMLInputElement>('#film-title').element.value).toBe('')
      expect(draw.mock.lastCall![3].title).toBe('')
    } finally {
      localStorage.removeItem(key)
    }
  })

  it('renders the clip, HUD clock and title suggestions in the same fixed offset', async () => {
    const { view, draw } = await mountStudio()
    const content = draw.mock.lastCall![3]
    expect(content.clockAt(0)).toBe('00:30')
    expect(content.clockAt(1800)).toBe('01:00')
    expect(content.clockAt(null)).toBeNull()
    expect(view.text()).toContain('00:30:05')
    expect(view.get('li input[type="checkbox"]').attributes('disabled')).toBeUndefined()
    const suggest = view
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('film.copy.next'))!
    await suggest.trigger('click')
    expect(view.get<HTMLInputElement>('#film-title').element.value).toContain(
      i18n.global.t('film.copy.season.winter'),
    )
    await suggest.trigger('click')
    expect(view.get<HTMLInputElement>('#film-title').element.value).toContain(
      i18n.global.t('film.copy.dayPart.night'),
    )
    ride.value.privacy.hideStartTime = true
    await flushPromises()
    expect(draw.mock.lastCall![3].clockAt(0)).toBeNull()
  })
})

describe('FilmStudioView export', () => {
  async function startExport() {
    const setup = vi.spyOn(filmClips, 'useFilmClips')
    const share = vi.spyOn(download, 'downloadBlob').mockResolvedValue(undefined)
    const { view } = await mountStudio()
    const clips = setup.mock.results[0]!.value as ReturnType<typeof filmClips.useFilmClips>
    const release = vi.spyOn(clips, 'disposeExportFrames')
    const start = view
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('film.export.start'))!
    await start.trigger('click')
    await flushPromises()
    return { release, share }
  }

  it('releases full-size decoders before sharing the exported file', async () => {
    vi.spyOn(filmExport, 'exportFilm').mockResolvedValue({ blob: new Blob(), incompleteFrames: 0 })
    const { release, share } = await startExport()
    expect(release).toHaveBeenCalledOnce()
    expect(share).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledBefore(share)
  })

  it.each(['aborted', 'failed'] as const)(
    'releases full-size decoders when the export is %s',
    async (outcome) => {
      vi.spyOn(filmExport, 'exportFilm').mockRejectedValue(new filmExport.FilmExportError(outcome))
      const { release, share } = await startExport()
      expect(release).toHaveBeenCalledOnce()
      expect(share).not.toHaveBeenCalled()
    },
  )
})
