import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import { useToasts } from '@/composables/useToasts'
import * as filmClips from '@/features/film/composables/useFilmClips'
import type { StoredClip } from '@/features/film/services/clipStore'
import * as filmAudio from '@/features/film/utils/filmAudio'
import { startFromFileName } from '@/features/film/utils/filmClips'
import * as filmEvents from '@/features/film/utils/filmEvents'
import * as filmExport from '@/features/film/utils/filmExport'
import * as filmHud from '@/features/film/utils/filmHud'
import CompareFilmView from '@/features/film/views/CompareFilmView.vue'
import FilmStudioView from '@/features/film/views/FilmStudioView.vue'
import RecapFilmView from '@/features/film/views/RecapFilmView.vue'
import i18n from '@/i18n'
import * as download from '@/lib/download'
import { activityUuid, makeActivity, userUuid } from './fixtures/activity'

const ride = ref(makeActivity({ startTime: '2026-11-30T19:00:00Z', timezone: 'UTC+05:30' }))
const clipName = 'VID_20261201_003005.mp4'
const velocutInstalled = ref(false)
const paintMap = vi.fn<() => void>()
const editor = { id: userUuid(12) }
const studioUser = ref<{ id: string } | null>(editor)
const signedIn = ref(true)
const loadClips = vi.fn<(key: string) => Promise<StoredClip[]>>(async (key) =>
  key.includes(userUuid(13)) ? [] : [{ file: new File([], clipName), highlight: null }],
)

vi.mock('@/features/auth/stores/auth', () => ({
  useAuthStore: () => ({
    get isAuthenticated() {
      return signedIn.value
    },
  }),
}))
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
  loadClips: (key: string) => loadClips(key),
}))
vi.mock('@/features/film/utils/filmClipMedia', () => ({
  ClipFrames: class {
    async frameAt() {
      return null
    }
    dispose() {}
  },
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
afterEach(() => {
  studioUser.value = editor
  signedIn.value = true
  loadClips.mockClear()
  vi.unstubAllEnvs()
  ride.value.startTime = '2026-11-30T19:00:00Z'
  for (const name of Object.keys(sessionStorage))
    if (name.startsWith('velotrace.share.v1.')) sessionStorage.removeItem(name)
  for (const name of Object.keys(localStorage))
    if (name.startsWith('velotrace.film.v1.')) localStorage.removeItem(name)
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
// Vitest runs afterEach hooks in reverse. Flush pending drafts on unmount before clearing storage.
enableAutoUnmount(afterEach)

async function mountStudio(
  name = 'activity-film',
  query: Record<string, string> = {},
  realTimeline = false,
) {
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
      { path: '/activity/:id/create', name: 'activity-create', component: { template: '<div />' } },
      { path: '/film/:id', name: 'activity-film', component: FilmStudioView },
      { path: '/compare/:id', name: 'compare', component: CompareFilmView },
      { path: '/activity/:id/compare', name: 'activity-compare', component: CompareFilmView },
      { path: '/recap', name: 'recap', component: RecapFilmView },
    ],
  })
  await router.push({
    name,
    params: name === 'recap' ? {} : { id: ride.value.id },
    query: name === 'compare' ? { with: activityUuid(2) } : query,
  })
  const view = mount(RouterView, {
    global: {
      plugins: [router, i18n],
      stubs: { FilmTimeline: !realTimeline, VelocutImportDialog: true, VelocutSendDialog: true },
    },
  })
  await flushPromises()
  return { view, draw, router }
}

it('isolates film drafts and camera footage on a shared public ride, including logout with a cached user', async () => {
  const { view } = await mountStudio()
  const title = () => view.get<HTMLInputElement>('#film-title')
  expect(view.text()).toContain(clipName)
  await title().setValue('First account')
  studioUser.value = { id: userUuid(13) }
  await flushPromises()
  expect(title().element.value).not.toBe('First account')
  expect(view.text()).not.toContain(clipName)
  expect(loadClips.mock.calls[0]![0]).toContain(editor.id)
  expect(loadClips.mock.calls[1]![0]).toContain(userUuid(13))
  await title().setValue('Second account')
  signedIn.value = false
  await flushPromises()
  expect(title().element.value).not.toBe('Second account')
  expect(view.text()).toContain(i18n.global.t('film.clips.guestHint'))
  expect(loadClips).toHaveBeenCalledTimes(2)
  await title().setValue('Temporary draft')
  await vi.advanceTimersByTimeAsync(350)
  expect(JSON.stringify(localStorage)).not.toContain('Temporary draft')
  studioUser.value = editor
  signedIn.value = true
  await flushPromises()
  expect(title().element.value).toBe('First account')
  expect(view.text()).toContain(clipName)
})

it('never opens or overwrites unowned legacy drafts or footage when visiting as a guest', async () => {
  signedIn.value = false
  studioUser.value = null
  const key = 'velotrace.film.v1.' + ride.value.id
  const legacy = JSON.stringify({ title: 'Legacy private title' })
  localStorage.setItem(key, legacy)
  const { view } = await mountStudio()
  expect(view.get<HTMLInputElement>('#film-title').element.value).not.toBe('Legacy private title')
  expect(loadClips).not.toHaveBeenCalled()
  await view.get('#film-title').setValue('Transient')
  view.unmount()
  expect(localStorage.getItem(key)).toBe(legacy)
})

it('restores edits for the signed-in offline mobile profile without claiming old unowned records', async () => {
  vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
  studioUser.value = { id: '00000000-0000-4000-8000-000000000001' }
  const key = 'velotrace.film.v1.' + ride.value.id
  localStorage.setItem(key, JSON.stringify({ title: 'Unscoped draft' }))
  const { view, router } = await mountStudio()
  expect(view.get<HTMLInputElement>('#film-title').element.value).not.toBe('Unscoped draft')
  await view.get('#film-title').setValue('Offline edit')
  await router.replace({ query: { highlight: '1' } })
  await flushPromises()
  await router.replace({ query: {} })
  await flushPromises()
  expect(view.get<HTMLInputElement>('#film-title').element.value).toBe('Offline edit')
  expect(localStorage.getItem(key)).toContain('Unscoped draft')
})

it('anchors the clock and camera to the first timed GPS fix after a delayed start', async () => {
  ride.value.startTime = '2026-11-30T18:58:30Z'
  const { view, draw } = await mountStudio()
  expect(draw.mock.lastCall![3].clockAt(0)).toBe('00:30')
  expect(view.get('li input[type="checkbox"]').attributes('disabled')).toBeUndefined()
  ride.value.privacy.hideStartTime = true
  await flushPromises()
  expect(draw.mock.lastCall![3].clockAt(0)).toBeNull()
  expect(view.text()).not.toContain(clipName)
})

it('keeps the creation centre duration preset separate from the regular film draft', async () => {
  const { view, router } = await mountStudio()
  await view.get('#film-title').setValue('Regular edit')
  await router.replace({ query: { studio: '1', duration: '30' } })
  await flushPromises()
  expect(view.get<HTMLInputElement>('#film-title').element.value).not.toBe('Regular edit')
  await view.get('#film-title').setValue('Preset edit')
  await router.replace({ query: {} })
  await flushPromises()
  expect(view.get<HTMLInputElement>('#film-title').element.value).toBe('Regular edit')
})

it('keeps deliberate blanks in a highlight across preset changes and restores legacy suggestions on demand', async () => {
  const key = 'velotrace.film.v1.' + editor.id + ':' + ride.value.id + ':highlight'
  localStorage.setItem(key, JSON.stringify({ title: '', hook: '' }))
  const { view, draw, router } = await mountStudio('activity-film', { highlight: '1' })
  const initial = draw.mock.lastCall![3]
  expect(initial.title).toBe(ride.value.name)
  expect(initial.hook).toBeTruthy()
  for (const field of ['title', 'hook'] as const) {
    const input = view.get<HTMLInputElement>('#film-' + field)
    expect(input.element.value).toBe(initial[field])
    await input.setValue('')
    expect(draw.mock.lastCall![3][field]).toBe('')
  }
  await router.replace({ query: {} })
  await flushPromises()
  expect(draw.mock.lastCall![3].title).toBe(ride.value.name)
  await router.replace({ query: { highlight: '1' } })
  await flushPromises()
  for (const field of ['title', 'hook'] as const) {
    const input = view.get<HTMLInputElement>('#film-' + field)
    expect(input.element.value).toBe('')
    expect(input.element.placeholder).toBe('')
    expect(draw.mock.lastCall![3][field]).toBe('')
    await view
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('film.copy.restore'))!
      .trigger('click')
    expect(draw.mock.lastCall![3][field]).toBe(initial[field])
  }
})

it.each([
  [2, 5.3],
  [0.8, 6],
] as const)(
  'keeps a %s s automatic clip when a beat summit grows to %s s',
  async (clipLength, maximum) => {
    vi.spyOn(filmEvents, 'detectFilmEvents').mockReturnValue([
      { id: 'top', kind: 'summit', distanceM: 100, value: 180 },
    ])
    const { view } = await mountStudio('activity-film', {}, true)
    await view
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('film.template.beat'))!
      .trigger('click')
    const panel = view.get('.timeline')
    const holds = () => panel.findAll('button[aria-keyshortcuts]')
    const length = () => panel.get<HTMLInputElement>('label input[type=range]')
    expect(holds()).toHaveLength(2)
    await holds()[1]!.trigger('click')
    if (clipLength !== 2) await length().setValue(String(clipLength))
    await holds()[0]!.trigger('click')
    expect(length().element.max).toBe(String(maximum))
    await holds()[0]!.trigger('keydown', { key: 'End' })
    expect(length().element.valueAsNumber).toBeCloseTo(maximum)
    expect(holds()).toHaveLength(2)
    await holds()[1]!.trigger('click')
    expect(length().element.valueAsNumber).toBeCloseTo(clipLength)
  },
)

it('counts only the camera excerpts that actually appear on the timeline', async () => {
  loadClips.mockResolvedValueOnce(
    [clipName, 'front-' + clipName].map((name) => ({ file: new File([], name), highlight: null })),
  )
  const { view } = await mountStudio('activity-film', {}, true)
  expect(view.get('.timeline').findAll('button[aria-keyshortcuts]')).toHaveLength(1)
  expect(view.text()).toContain(i18n.global.t('film.clips.summary', { used: 1, total: 2 }))
  expect(view.text()).toContain(i18n.global.t('film.events.notUsed'))
  expect(view.text()).toContain(i18n.global.t('film.clips.skipped'))
})

it('keeps a displaced highlight editable and lets the rider restore just that card', async () => {
  loadClips.mockResolvedValueOnce([])
  vi.spyOn(filmEvents, 'detectFilmEvents').mockReturnValue([
    { id: 'peak', kind: 'maxPower', distanceM: ride.value.distance / 2, value: 380 },
  ])
  const { view } = await mountStudio('activity-film', { duration: '15' }, true)
  const panel = view.get('.timeline')
  const block = () => panel.find('button[title="' + i18n.global.t('film.timeline.cardHint') + '"]')
  const slider = () => panel.find<HTMLInputElement>('label input[min="-4"]')
  await block().trigger('click')
  await slider().setValue('4')
  expect(block().exists()).toBe(false)
  expect(slider().exists()).toBe(true)
  expect(panel.get('[role=status]').text()).toContain(i18n.global.t('film.timeline.outside'))
  await panel
    .get('button[aria-label="' + i18n.global.t('film.timeline.close') + '"]')
    .trigger('click')
  expect(slider().exists()).toBe(false)
  await view.get('button[title="' + i18n.global.t('film.events.jump') + '"]').trigger('click')
  expect(slider().element.valueAsNumber).toBe(4)
  await panel
    .findAll('button')
    .find((b) => b.text() === i18n.global.t('film.timeline.reset'))!
    .trigger('click')
  expect(block().exists()).toBe(true)
  expect(slider().element.valueAsNumber).toBe(0)
  expect(panel.find('[role=status]').exists()).toBe(false)
})

it('closes the inspector when the selected photo no longer fits a shorter film', async () => {
  loadClips.mockResolvedValueOnce([])
  vi.spyOn(filmEvents, 'detectFilmEvents').mockReturnValue([
    { id: 'top', kind: 'summit', distanceM: 100, value: 180 },
    { id: 'pic', kind: 'photo', distanceM: 500, value: null },
  ])
  const { view } = await mountStudio('activity-film', {}, true)
  const panel = view.get('.timeline')
  const holds = () => panel.findAll('button[aria-keyshortcuts]')
  const duration = (n: number) =>
    view.findAll('button').find((b) => b.text() === i18n.global.t('film.seconds', { n }))!
  expect(holds()).toHaveLength(2)
  await holds()[1]!.trigger('click')
  expect(panel.find('label input').exists()).toBe(true)
  await duration(15).trigger('click')
  expect(holds()).toHaveLength(1)
  expect(panel.find('label input').exists()).toBe(false)
  await duration(30).trigger('click')
  expect(holds()).toHaveLength(2)
  expect(panel.find('label input').exists()).toBe(false)
})

it('reveals the pause controls above the timeline and keeps the summit selected at its limit', async () => {
  vi.spyOn(filmEvents, 'detectFilmEvents').mockReturnValue([
    { id: 'top', kind: 'summit', distanceM: 500, value: 180 },
  ])
  const { view } = await mountStudio('activity-film', { highlight: '1' }, true)
  await view
    .findAll('button')
    .find((b) => b.text() === i18n.global.t('film.panels.timeline'))!
    .trigger('click')
  const panel = view.get('.timeline')
  panel.element.scrollTop = 100
  const block = panel.get('button[title]')
  await block.trigger('click')
  const pause = () => panel.get<HTMLInputElement>('label input[type=range]')
  expect(pause().attributes('max')).toBe('2.2')
  expect(panel.element.scrollTop).toBe(0)
  expect(panel.get('input').element).toBe(pause().element)
  const reset = () =>
    panel.findAll('button').find((b) => b.text() === i18n.global.t('film.timeline.reset'))!
  expect(reset().attributes('disabled')).toBeDefined()
  await pause().setValue('2.2')
  expect(panel.get('[role=status]').text()).toContain('2.2')
  await reset().trigger('click')
  expect(pause().element.valueAsNumber).toBeCloseTo(1.3)
  expect(useToasts().toasts.value.at(-1)?.message).toBe(i18n.global.t('film.timeline.restored'))
  expect(reset().attributes('disabled')).toBeDefined()
  expect(panel.text()).not.toContain('2.2')
  await block.trigger('keydown', { key: 'End' })
  expect(pause().element.valueAsNumber).toBeCloseTo(2.2)
  await block.trigger('keydown', { key: 'ArrowLeft' })
  expect(pause().element.valueAsNumber).toBeCloseTo(2.1)
  await block.trigger('keydown', { key: 'Home' })
  expect(pause().element.valueAsNumber).toBeCloseTo(0.8)
  await block.trigger('keydown', { key: 'ArrowRight' })
  expect(pause().element.valueAsNumber).toBeCloseTo(0.9)
  const handle = block.get('span.cursor-ew-resize').element as HTMLElement
  handle.setPointerCapture = vi.fn<(id: number) => void>()
  Object.defineProperty(panel.get('.select-none').element, 'clientWidth', { value: 300 })
  for (const [type, x] of [
    ['pointerdown', 20],
    ['pointermove', 210],
    ['pointerup', 210],
  ] as const) {
    const event = new MouseEvent(type, { bubbles: true, clientX: x })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    handle.dispatchEvent(event)
  }
  await flushPromises()
  expect(block.attributes('aria-pressed')).toBe('true')
  expect(pause().element.valueAsNumber).toBeCloseTo(2.2)
  expect(panel.get('[role=status]').text()).toContain(
    i18n.global.t('film.timeline.atLimit', { n: '2.2' }),
  )
  await vi.advanceTimersByTimeAsync(350)
  const draft = localStorage.getItem(
    'velotrace.film.v1.' + editor.id + ':' + ride.value.id + ':highlight',
  )!
  expect(JSON.parse(draft)).toMatchObject({ holds: { top: 2.2 } })
})

it.each(['activity-film', 'activity-compare'])(
  'replaces direct %s links with the originating creation centre',
  async (name) => {
    const { view, router } = await mountStudio(name, { studio: '1' })
    const replace = vi.spyOn(router, 'replace')
    const link = view.get('a[href$="/create"]')
    await link.trigger('click')
    await flushPromises()
    expect(replace).toHaveBeenCalledOnce()
    expect(router.currentRoute.value.name).toBe('activity-create')
  },
)

it.each(['activity-film', 'activity-compare'])(
  'pops a matching history entry from %s without replacing it',
  async (name) => {
    const { view, router } = await mountStudio(name, { studio: '1' })
    const replace = vi.spyOn(router, 'replace')
    const back = vi.spyOn(router, 'back')
    const link = view.get('a[href$="/create"]')
    vi.spyOn(window.history, 'state', 'get').mockReturnValue({ back: link.attributes('href') })
    await link.trigger('click')
    expect(back).toHaveBeenCalledOnce()
    expect(replace).not.toHaveBeenCalled()
  },
)

it('starts a 15-second portrait highlight with a visible first frame and an editor-only guide', async () => {
  const { view, draw } = await mountStudio('activity-film', { highlight: '1' })
  expect(view.get('canvas').attributes('height')).toBe('1920')
  expect(draw.mock.lastCall![4].cards[0]?.alpha).toBe(1)
  expect(view.text()).toContain('0.0 / 15 s')
  const guide = view.get('button[aria-label="Preview app overlays"]')
  await guide.trigger('click')
  expect(guide.attributes('aria-pressed')).toBe('true')
})

it('expands the live preview in place and closes on Escape without replacing the canvas', async () => {
  const { view } = await mountStudio('activity-film', { highlight: '1' })
  const canvas = view.get('canvas').element
  const expand = view.get('button[aria-label="Expand preview"]')
  await expand.trigger('click')
  expect(document.querySelector('[role="dialog"] canvas')).toBe(canvas)
  expect(document.body.style.overflow).toBe('hidden')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await flushPromises()
  expect(document.querySelector('[role="dialog"] canvas')).toBeNull()
  expect(document.body.style.overflow).not.toBe('hidden')
  expect(view.get('canvas').element).toBe(canvas)
})

it('drops cached media, location captions and personalised text when hiding locations', async () => {
  const { view, draw } = await mountStudio()
  await view.get('#film-title').setValue('My address')
  await view.get('#film-hook').setValue('My street')
  expect(view.text()).toContain(clipName)
  await view.get('[data-hide="hideLocation"] input').setValue(true)
  await flushPromises()
  expect(view.text()).not.toContain(clipName)
  const hud = draw.mock.lastCall![3]
  expect(hud.title).toBe('')
  expect(hud.hook).toBe('')
  expect(hud.subtitle).not.toContain(ride.value.city)
  expect(hud.placeAt(0)).toBeNull()
})

it('restores the previous offset on invalid manual input and shows the clamped value on repeated edits', async () => {
  const { view } = await mountStudio()
  const field = view.get<HTMLInputElement>('input[type="number"][min="-3600"]')
  await field.setValue('0.7')
  await field.setValue('')
  expect(field.element.value).toBe('0.7')
  await field.setValue('3900')
  await field.setValue('4500')
  expect(field.element.value).toBe('3600')
})

it('checks a matching camera frame in a loop and applies its offset to the editor', async () => {
  const revoke = vi.fn<typeof URL.revokeObjectURL>()
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL() {
        return 'blob:clip-sync'
      }
      static override revokeObjectURL = revoke
    },
  )
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const { view } = await mountStudio()
  await view
    .findAll('button')
    .find((b) => b.text() === i18n.global.t('film.sync.title'))!
    .trigger('click')
  await flushPromises()
  const dialog = new DOMWrapper(document.querySelector<HTMLElement>('[role=dialog]')!)
  const video = dialog.get<HTMLVideoElement>('video')
  await video.trigger('loadeddata')
  await dialog.get('#sync-frame').setValue('1.2')
  await dialog.get('#sync-ride').setValue('7.8')
  const action = (key: string) =>
    dialog.findAll('button').find((b) => b.text() === i18n.global.t(key))!
  await action('film.sync.loop').trigger('click')
  expect(play).toHaveBeenCalledTimes(1)
  video.element.currentTime = 3
  Object.defineProperty(video.element, 'ended', { value: true })
  await video.trigger('ended')
  expect(play).toHaveBeenCalledTimes(2)
  await action('film.sync.apply').trigger('click')
  expect(view.get<HTMLInputElement>('input[type="number"][min="-3600"]').element.value).toBe('1.6')
  expect(revoke).toHaveBeenCalledWith('blob:clip-sync')
})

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

async function mountSoundtrack(name: string) {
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

it('releases loaded and pending local audio on account change', async () => {
  const { view, choose, decode } = await mountSoundtrack('activity-film')
  await choose('personal.wav')
  expect(view.text()).toContain('personal.wav')
  let finish!: (buffer: AudioBuffer) => void
  decode.mockReturnValueOnce(
    new Promise<AudioBuffer>((resolve) => {
      finish = resolve
    }),
  )
  await choose('pending.wav')
  signedIn.value = false
  await flushPromises()
  finish({ duration: 20, sampleRate: 48000, numberOfChannels: 0, length: 0 } as AudioBuffer)
  await flushPromises()
  expect(view.text()).not.toContain('personal.wav')
  expect(view.text()).not.toContain('pending.wav')
})

describe.each(['activity-film', 'compare', 'recap'])('%s soundtrack', (name) => {
  const message = i18n.global.t('film.music.decodeFailed')
  const remove = `button[aria-label="${i18n.global.t('film.music.remove')}"]`
  const errors = () =>
    useToasts()
      .toasts.value.filter((toast) => toast.kind === 'error')
      .map((toast) => toast.message)

  it('blocks export after a failed first selection until the user dismisses the error', async () => {
    const { view, decode, choose, start, output } = await mountSoundtrack(name)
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
    const { view, choose, start, output } = await mountSoundtrack(name)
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
    const { view, choose, mix, button, start, output } = await mountSoundtrack(name)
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
