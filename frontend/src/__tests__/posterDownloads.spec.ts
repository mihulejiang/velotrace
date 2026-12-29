import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, type Ref } from 'vue'

import type { ActivityStream } from '@/features/activities/types'
import { useToasts } from '@/composables/useToasts'
import { drawCover, drawPosterOverlay } from '@/features/poster/utils/posterRender'
import { drawShareSetPage } from '@/features/poster/utils/shareSetRender'
import PosterView from '@/features/poster/views/PosterView.vue'
import ShareSetView from '@/features/poster/views/ShareSetView.vue'
import i18n from '@/i18n'
import { downloadBlob, downloadImages } from '@/lib/download'
import { makeActivity } from './fixtures/activity'

const mapSnapshot = vi.fn<(signal?: AbortSignal) => Promise<HTMLCanvasElement>>()
const query: Record<string, string> = {}
const streams = ref<ActivityStream[]>([])
const displayUnits = ref('metric')
const viewer = ref<{ id: string } | undefined>({ id: makeActivity().userId! })
let mediaQueryId: Ref<string | null>
const album = [{ id: 'photo-1', activityId: makeActivity().id, url: '/whole-ride.jpg' }]
vi.mock('vue-router', () => ({
  useRouter: () => ({}),
  useRoute: () => ({ query, params: { id: makeActivity().id } }),
  RouterLink: { template: '<a><slot /></a>' },
}))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: ref({ branding: { appName: 'VeloTrace' } }) }),
}))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: viewer }),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useActivityQuery: () => ({
    data: ref(makeActivity()),
    isLoading: ref(false),
    isError: ref(false),
  }),
  useActivityStreamsQuery: () => ({ data: streams, isLoading: ref(false), isError: ref(false) }),
  useActivityMediaQuery: (id: Ref<string | null>) => {
    mediaQueryId = id
    // Even a disabled query can have an activity's photos cached.
    return { data: ref(album) }
  },
  useDisplayUnits: () => displayUnits,
}))
vi.mock('@/features/poster/components/PosterMap.vue', () => ({
  default: { template: '<div />', setup: () => ({ snapshot: mapSnapshot }) },
}))
vi.mock('@/features/poster/utils/posterRender', () => ({
  drawPosterOverlay: vi.fn<() => void>(),
  drawCover: vi.fn<typeof drawCover>(),
}))
vi.mock('@/features/poster/utils/shareSetRender', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/poster/utils/shareSetRender')>()),
  SHARE_SET_WIDTH: 1080,
  SHARE_SET_HEIGHT: 1440,
  drawShareSetPage: vi.fn<() => void>(),
}))
vi.mock('@/lib/download', () => ({
  downloadBlob: vi.fn<typeof downloadBlob>(),
  downloadImages: vi.fn<typeof downloadImages>(),
}))

const png = new Blob(['poster'], { type: 'image/png' })

function holdNextDownload() {
  let finish!: () => void
  const share = new Promise<void>((resolve) => {
    finish = resolve
  })
  vi.mocked(downloadBlob).mockReturnValueOnce(share)
  return finish
}

async function selectPanel(
  wrapper: VueWrapper,
  name: 'privacy' | 'story' | 'background' | 'pages',
) {
  await wrapper
    .findAll('[role="tab"]')
    .find((button) => button.text() === i18n.global.t('poster.panels.' + name))!
    .trigger('mousedown', { button: 0 })
  await flushPromises()
}

function mockPhotos() {
  vi.stubGlobal(
    'Image',
    class {
      onload?: () => void
      set src(_url: string) {
        queueMicrotask(() => this.onload?.())
      }
      async decode() {}
    },
  )
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL() {
        return 'blob:local'
      }
      static override revokeObjectURL() {}
    },
  )
}

function selectSegment() {
  const start = 1714546800
  streams.value = [
    {
      id: 'g',
      streamType: 'map',
      hrZones: null,
      waypoints: [0, 9, 10].map((i) => ({ lat: 31 + i * 0.001, lon: 121, time: start + i })),
    },
    {
      id: 'v',
      streamType: 'speed',
      hrZones: null,
      waypoints: [
        { vel: 5, time: start },
        { vel: 15, time: start + 10 },
      ],
    },
  ]
  query.fromM = '0'
  query.toM = '9000.0001'
}

describe('poster downloads', () => {
  beforeEach(() => {
    Object.defineProperty(document, 'fonts', {
      value: { ready: Promise.resolve() },
      configurable: true,
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn<() => void>(),
      fillRect: vi.fn<() => void>(),
      drawImage: vi.fn<() => void>(),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(png))
    vi.mocked(downloadBlob).mockResolvedValue(undefined)
  })

  it('expands either preview without losing the canvas, title or active page', async () => {
    for (const [view, input] of [
      [PosterView, '#poster-title'],
      [ShareSetView, '#share-set-title'],
    ] as const) {
      const wrapper = mount(view, { attachTo: document.body, global: { plugins: [i18n] } })
      await flushPromises()
      await wrapper.get(input).setValue('Sunrise')
      if (view === ShareSetView) {
        await wrapper
          .get('figcaption [aria-label="' + i18n.global.t('poster.shareSet.next') + '"]')
          .trigger('click')
      }
      const canvas = wrapper.findAll('canvas[role="img"]').at(-1)!.element
      const toggle = wrapper.get('header button[aria-pressed]')
      await toggle.trigger('click')
      expect(toggle.attributes('aria-pressed')).toBe('true')
      expect(wrapper.get(input).isVisible()).toBe(false)
      expect(wrapper.get('header button[data-save]').isVisible()).toBe(true)
      expect(wrapper.findAll('canvas[role="img"]').at(-1)!.isVisible()).toBe(true)
      await toggle.trigger('keydown', { key: 'Escape' })
      expect(toggle.attributes('aria-pressed')).toBe('false')
      expect(wrapper.get(input).isVisible()).toBe(true)
      expect((wrapper.get(input).element as HTMLInputElement).value).toBe('Sunrise')
      expect(wrapper.findAll('canvas[role="img"]').at(-1)!.element).toBe(canvas)
      wrapper.unmount()
    }
  })

  it('keeps a cleared title empty on every page and when reopening the editor', async () => {
    const editor = () => mount(ShareSetView, { global: { plugins: [i18n] } })
    const wrapper = editor()
    await flushPromises()
    await wrapper.get('#share-set-title').setValue('')
    await flushPromises()
    expect(vi.mocked(drawShareSetPage).mock.lastCall?.[1].title).toBe('')
    wrapper.unmount()
    const reopened = editor()
    await flushPromises()
    expect((reopened.get('#share-set-title').element as HTMLInputElement).value).toBe('')
    reopened.unmount()
  })

  it('adds a story, reorders it and removes it without changing saved images', async () => {
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('[data-add-page="story"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('canvas')).toHaveLength(3)
    await wrapper.get('[data-move-up="story"]').trigger('click')
    await flushPromises()
    expect(vi.mocked(drawShareSetPage).mock.lastCall?.[2]).toEqual(['cover', 'story', 'data'])
    await wrapper.get('[data-remove-page="story"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('canvas')).toHaveLength(2)
    wrapper.unmount()
  })

  function routeWithBreak() {
    streams.value = [
      {
        id: 'g',
        streamType: 'map',
        hrZones: null,
        waypoints: Array.from({ length: 13 }, (_, i) => ({
          lat: 31 + i * 0.001,
          lon: 121,
          segment_start: i === 5,
        })),
      },
    ]
  }

  it('keeps a recorded fix across masking in the note slider, preview and export', async () => {
    routeWithBreak()
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('[data-add-page="story"]').trigger('click')
    await selectPanel(wrapper, 'story')
    await wrapper.get('#set-note-0').setValue('Summit')
    await flushPromises()
    function checkFix(expected: number) {
      const frame = vi.mocked(drawShareSetPage).mock.lastCall![1]
      const moment = frame.moments[0]!
      const slider = wrapper.get('input[type=range]').element as HTMLInputElement
      expect(moment.sample).toBe(expected)
      expect(slider.closest('label')!.textContent!.trim()).toBe(moment.distance)
      expect(slider.valueAsNumber).toBeCloseTo(frame.distances[expected]!)
      expect(slider.valueAsNumber).toBeLessThanOrEqual(Number(slider.max))
    }
    checkFix(3)
    await wrapper.get('input[type=range]').trigger('keydown', { key: 'ArrowRight' })
    checkFix(4)
    await wrapper.get('input[type=range]').trigger('keydown', { key: 'ArrowUp' })
    checkFix(6)
    const original = vi.mocked(drawShareSetPage).mock.lastCall![1].samples[6]
    await selectPanel(wrapper, 'privacy')
    await wrapper.get('select').setValue('200')
    await selectPanel(wrapper, 'story')
    checkFix(4)
    expect(vi.mocked(drawShareSetPage).mock.lastCall![1].samples[4]).toEqual(original)
    await wrapper.get('header button[data-save]').trigger('click')
    await flushPromises()
    checkFix(4)
    expect(downloadImages).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('restores a legacy note, hides it at a private point and lets the rider recover or move it', async () => {
    routeWithBreak()
    const editor = () =>
      mount(ShareSetView, { attachTo: document.body, global: { plugins: [i18n] } })
    const first = editor()
    await flushPromises()
    await first.get('[data-add-page="story"]').trigger('click')
    await selectPanel(first, 'story')
    await first.get('#set-note-0').setValue('Finish')
    await first.get('input[type=range]').setValue('10000')
    await flushPromises()
    first.unmount()
    const key = Object.keys(sessionStorage).find((k) => k.startsWith('velotrace.set.'))!
    const draft = JSON.parse(sessionStorage.getItem(key)!)
    delete draft.settings.notes[0].originalIndex
    sessionStorage.setItem(key, JSON.stringify(draft))
    const wrapper = editor()
    const mask = async (radius: string) => {
      await selectPanel(wrapper, 'privacy')
      await wrapper.get('select').setValue(radius)
      await flushPromises()
    }
    const notes = () => vi.mocked(drawShareSetPage).mock.lastCall![1].moments
    const save = wrapper.get('header button[data-save]')
    await flushPromises()
    expect(notes()[0]).toMatchObject({ text: 'Finish', sample: 12 })
    await mask('200')
    expect(notes()).toEqual([])
    expect(save.attributes()).toHaveProperty('disabled')
    expect(wrapper.get('[data-story-issue]').text()).toBe(
      i18n.global.t('poster.shareSet.hiddenNote'),
    )
    await mask('0')
    expect(notes()[0]?.sample).toBe(12)
    await mask('200')
    await wrapper.get('[data-story-issue]').trigger('click')
    await flushPromises()
    const reselect = wrapper
      .findAll('[data-note] button')
      .find((button) => button.text() === i18n.global.t('poster.shareSet.firstVisible'))!
    expect(document.activeElement).toBe(reselect.element)
    await wrapper
      .get('input[type=range]')
      .setValue(String(vi.mocked(drawShareSetPage).mock.lastCall![1].distances[1]!))
    expect(notes()[0]).toMatchObject({ text: 'Finish', sample: 1 })
    expect(save.attributes()).not.toHaveProperty('disabled')
    await mask('0')
    expect(notes()[0]?.sample).toBe(3)
    wrapper.unmount()
  })

  it('offers removal instead of a new point when the entire route is masked', async () => {
    routeWithBreak()
    const wrapper = mount(ShareSetView, { attachTo: document.body, global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('[data-add-page="story"]').trigger('click')
    await selectPanel(wrapper, 'story')
    await wrapper.get('#set-note-0').setValue('Lakeside')
    await selectPanel(wrapper, 'privacy')
    await wrapper.get('select').setValue('1000')
    await flushPromises()
    expect(vi.mocked(drawShareSetPage).mock.lastCall![1].samples).toHaveLength(0)
    const notice = wrapper.get('[data-story-issue]')
    await notice.trigger('click')
    await flushPromises()
    const row = wrapper.get('[data-note]')
    expect(document.activeElement).toBe(row.get('[data-remove-note]').element)
    expect(row.find('[data-place-first]').exists()).toBe(false)
    expect(row.find('input[type=range]').exists()).toBe(false)
    const hint = i18n.global.t('poster.shareSet.noVisiblePoint')
    expect(notice.text()).toBe(hint)
    expect(row.text()).toContain(hint)
    await selectPanel(wrapper, 'privacy')
    await wrapper.get('select').setValue('0')
    await flushPromises()
    expect(wrapper.find('[data-story-issue]').exists()).toBe(false)
    expect(vi.mocked(drawShareSetPage).mock.lastCall![1].moments[0]?.text).toBe('Lakeside')
    wrapper.unmount()
  })

  it('allows zoom and saving another card while an empty story has a shortcut to its editor', async () => {
    const wrapper = mount(ShareSetView, { attachTo: document.body, global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('[data-add-page="story"]').trigger('click')
    await wrapper
      .findAll('figure')
      .at(-1)!
      .get('[aria-label="' + i18n.global.t('poster.shareSet.prev') + '"]')
      .trigger('click')
    await wrapper.findAll('figure')[1]!.findAll('button').at(-1)!.trigger('click')
    await flushPromises()
    expect(downloadBlob).toHaveBeenCalledOnce()
    const zoom = wrapper.get('header button[aria-pressed]')
    await zoom.trigger('click')
    expect(zoom.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('header [data-save]').attributes()).toHaveProperty('disabled')
    await wrapper.get('[data-story-issue]').trigger('click')
    await flushPromises()
    expect(wrapper.get('#set-note-0').isVisible()).toBe(true)
    expect(document.activeElement).toBe(wrapper.get('#set-note-0').element)
    expect(wrapper.findAll('figure').at(-1)!.isVisible()).toBe(true)
    await wrapper.get('#set-note-0').setValue('Fog')
    expect(wrapper.find('[data-story-issue]').exists()).toBe(false)
    expect(wrapper.get('header [data-save]').attributes()).not.toHaveProperty('disabled')
    wrapper.unmount()
  })

  it('supports keyboard and pointer resizing, reset and panel collapse', async () => {
    const wrapper = mount(PosterView, { attachTo: document.body, global: { plugins: [i18n] } })
    await flushPromises()
    const handle = wrapper.get('[role=separator]')
    const ratio = () => Number(handle.attributes('aria-valuenow'))
    expect(ratio()).toBe(50)
    await handle.trigger('keydown', { key: 'ArrowUp' })
    expect(ratio()).toBeLessThan(50)
    await handle.trigger('keydown', { key: 'End' })
    expect(ratio()).toBe(Number(handle.attributes('aria-valuemax')))
    await handle.trigger('keydown', { key: 'Home' })
    expect(ratio()).toBe(Number(handle.attributes('aria-valuemin')))
    await wrapper.get('[data-reset-split]').trigger('click')
    expect(ratio()).toBe(50)
    Object.defineProperty(handle.element, 'setPointerCapture', { value: vi.fn<() => void>() })
    Object.defineProperty(wrapper.get('.workarea').element, 'clientHeight', { value: 500 })
    await handle.trigger('pointerdown', { pointerId: 1, button: 0, clientY: 250 })
    await handle.trigger('pointermove', { pointerId: 1, clientY: 300 })
    await handle.trigger('pointerup', { pointerId: 1 })
    expect(ratio()).toBe(60)
    await wrapper.get('[data-hide-panel]').trigger('click')
    expect(wrapper.get('#poster-title').isVisible()).toBe(false)
    await wrapper.get('header [aria-pressed]').trigger('click')
    expect(wrapper.get('#poster-title').isVisible()).toBe(true)
    expect(ratio()).toBe(60)
    wrapper.unmount()
  })

  it('reserves room for the editor on short screens and restores the requested split when space returns', async () => {
    let resize!: () => void
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          resize = fn
        }
        observe() {}
        disconnect() {}
      },
    )
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    const handle = wrapper.get('[role=separator]')
    let height = 600
    Object.defineProperty(wrapper.get('.workarea').element, 'clientHeight', { get: () => height })
    Object.defineProperty(wrapper.get('.divider').element, 'offsetHeight', { value: 40 })
    await handle.trigger('keydown', { key: 'End' })
    expect(handle.attributes('aria-valuenow')).toBe('68')
    height = 400
    resize()
    await flushPromises()
    expect(handle.attributes('aria-valuenow')).toBe('60')
    expect(handle.attributes('aria-valuemax')).toBe('60')
    height = 600
    resize()
    await flushPromises()
    expect(handle.attributes('aria-valuenow')).toBe('68')
    wrapper.unmount()
  })

  it.each(['background', 'title', 'unmount'])(
    'cancels an in-flight map export on %s',
    async (change) => {
      routeWithBreak()
      let finish!: (canvas: HTMLCanvasElement) => void
      mapSnapshot.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
      await flushPromises()
      const save = wrapper.get('header [data-save]')
      await save.trigger('click')
      expect(mapSnapshot).toHaveBeenCalledOnce()
      if (change === 'background') {
        await selectPanel(wrapper, 'background')
        await wrapper
          .findAll('button')
          .find((b) => b.text() === i18n.global.t('poster.background.color'))!
          .trigger('click')
      } else if (change === 'title') await wrapper.get('#poster-title').setValue('Changed')
      else wrapper.unmount()
      finish(document.createElement('canvas'))
      await flushPromises()
      expect(downloadBlob).not.toHaveBeenCalled()
      expect(mapSnapshot.mock.lastCall![0]?.aborted).toBe(true)
      const saveDisabled = change === 'unmount' ? undefined : save.attributes('disabled')
      expect(saveDisabled).toBeUndefined()
      if (change !== 'unmount') wrapper.unmount()
    },
  )

  it('keeps real sensor series in display units when an average is unavailable', async () => {
    displayUnits.value = 'imperial'
    streams.value = [
      {
        id: 'g',
        streamType: 'map',
        hrZones: null,
        waypoints: [0, 1, 2].map((i) => ({ lat: 31 + i * 0.001, lon: 121 })),
      },
      {
        id: 'v',
        streamType: 'speed',
        hrZones: null,
        waypoints: [10, 9, 8].map((vel) => ({ vel })),
      },
    ]
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    const speed = vi.mocked(drawShareSetPage).mock.lastCall![1].series[0]
    expect(speed?.unit).toBe('mph')
    expect(speed?.values[0]).toBeCloseTo(22.37, 1)
    expect(speed?.average).toBe('')
    wrapper.unmount()
  })
  it.each(['set', 'poster'])('discards invalid %s draft entries before rendering', async (kind) => {
    const view = kind === 'set' ? ShareSetView : PosterView
    const first = mount(view, { global: { plugins: [i18n] } })
    await flushPromises()
    const title = kind === 'set' ? '#share-set-title' : '#poster-title'
    await first.get(title).setValue('Draft')
    first.unmount()
    const key = Object.keys(sessionStorage).find((k) => k.startsWith('velotrace.' + kind + '.'))!
    const draft = JSON.parse(sessionStorage.getItem(key)!)
    if (kind === 'set') draft.settings.order = ['cover', 'cover']
    else draft.settings.entries = [{ key: 'distance', label: 55, value: '' }]
    sessionStorage.setItem(key, JSON.stringify(draft))
    const wrapper = mount(view, { global: { plugins: [i18n] } })
    await flushPromises()
    expect((wrapper.get(title).element as HTMLInputElement).value).toBe(makeActivity().name)
    expect(useToasts().toasts.value.at(-1)?.message).toBe(i18n.global.t('poster.draftError'))
    expect(sessionStorage.getItem(key) ?? '').not.toContain('Draft')
    wrapper.unmount()
  })

  it('uses the measured segment peak instead of a larger interpolated speed at the endpoint', async () => {
    selectSegment()
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    const frame = vi.mocked(drawShareSetPage).mock.lastCall![1]
    const peak = frame.metrics.find((m) => m.label === i18n.global.t('poster.field.maxSpeed'))!
    expect(Number(peak.value)).toBeCloseTo(18)
    expect(frame.highlights[0]!.metric.value).toBe(peak.value)
    expect(parseFloat(frame.highlights[0]!.distance)).toBe(0)
    wrapper.unmount()
  })

  it('does not pin a peak to an equal interpolated speed after masking the only measured fix', async () => {
    selectSegment()
    streams.value[0]!.waypoints = [0, 3, 6, 9, 10].map((i) => ({
      lat: 31 + i * 0.001,
      lon: 121,
      time: 1714546800 + i,
    }))
    streams.value[1]!.waypoints[1]!.vel = 5
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await selectPanel(wrapper, 'privacy')
    await wrapper.get('select').setValue('200')
    await flushPromises()
    const frame = vi.mocked(drawShareSetPage).mock.lastCall![1]
    expect(frame.samples).toHaveLength(2)
    expect(frame.highlights).toHaveLength(0)
    wrapper.unmount()
  })

  it('clears private notes and titles when switching into a viewer without a valid segment', async () => {
    selectSegment()
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('#share-set-title').setValue('Private title')
    await wrapper.get('[data-add-page="story"]').trigger('click')
    await selectPanel(wrapper, 'story')
    await wrapper.get('#set-note-0').setValue('Private moment')
    viewer.value = { id: 'other-account' }
    streams.value = []
    await flushPromises()
    expect(wrapper.find('[role=alert]').exists()).toBe(true)
    expect(vi.mocked(drawShareSetPage).mock.lastCall![1].title).toBe('')
    expect(vi.mocked(drawShareSetPage).mock.lastCall![1].moments).toEqual([])
    wrapper.unmount()
  })

  it('does not offer cached whole-ride photos for a segment', async () => {
    selectSegment()
    const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
    await selectPanel(wrapper, 'background')
    const gallery = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('poster.background.photo'))!
    expect(gallery.attributes()).toHaveProperty('disabled')
    expect(mediaQueryId.value).toBeNull()
    expect(wrapper.find('img').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['hideStartTime', 'hideLocation', 'radius'])(
    'clears a chosen activity photo after restricting %s',
    async (field) => {
      mockPhotos()
      const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
      await selectPanel(wrapper, 'background')
      await wrapper
        .findAll('button')
        .find((b) => b.text() === i18n.global.t('poster.background.photo'))!
        .trigger('click')
      await flushPromises()
      expect(mediaQueryId.value).toBe(makeActivity().id)
      const thumb = wrapper.get('img')
      expect(thumb.element.parentElement!.getAttribute('aria-pressed')).toBe('false')
      await thumb.trigger('click')
      await flushPromises()
      expect(drawCover).toHaveBeenCalled()
      await selectPanel(wrapper, 'privacy')
      vi.mocked(drawCover).mockClear()
      mapSnapshot.mockReset()
      if (field === 'radius') await wrapper.get('select').setValue('200')
      else await wrapper.get('[data-hide="' + field + '"] input').setValue(true)
      await flushPromises()
      expect(mediaQueryId.value).toBeNull()
      await wrapper.get('header button[data-save]').trigger('click')
      await flushPromises()
      expect(downloadBlob).toHaveBeenCalledOnce()
      expect(drawCover).not.toHaveBeenCalled()
      wrapper.unmount()
    },
  )

  it('retains a deliberately selected local image when hiding the location, and clears it at sign-out', async () => {
    mockPhotos()
    const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
    await selectPanel(wrapper, 'background')
    const local = wrapper.get('input[type=file]')
    Object.defineProperty(local.element, 'files', { value: [new File(['local'], 'p.png')] })
    await local.trigger('change')
    await selectPanel(wrapper, 'privacy')
    vi.mocked(drawCover).mockClear()
    mapSnapshot.mockReset()
    await wrapper.get('[data-hide="hideLocation"] input').setValue(true)
    await flushPromises()
    expect(drawCover).toHaveBeenCalled()
    vi.mocked(drawCover).mockClear()
    mapSnapshot.mockReset()
    viewer.value = undefined
    await flushPromises()
    await wrapper.get('header button[data-save]').trigger('click')
    await flushPromises()
    expect(drawCover).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('leaves an unscoped guest draft untouched and never imports its title', async () => {
    const editor = () =>
      mount(ShareSetView, { attachTo: document.body, global: { plugins: [i18n] } })
    const first = editor()
    await flushPromises()
    await first.get('#share-set-title').setValue('Private title')
    first.unmount()
    const key = Object.keys(sessionStorage).find((k) => k.startsWith('velotrace.set.'))!
    const legacy = key.replace(makeActivity().userId!, 'guest')
    const saved = sessionStorage.getItem(key)!
    sessionStorage.setItem(legacy, saved)
    viewer.value = undefined
    const reopened = editor()
    await flushPromises()
    expect((reopened.get('#share-set-title').element as HTMLInputElement).value).toBe(
      makeActivity().name,
    )
    await reopened.get('#share-set-title').setValue('Guest edit')
    await flushPromises()
    expect(sessionStorage.getItem(legacy)).toBe(saved)
    viewer.value = { id: 'second-account' }
    await flushPromises()
    expect((reopened.get('#share-set-title').element as HTMLInputElement).value).toBe(
      makeActivity().name,
    )
    viewer.value = { id: makeActivity().userId! }
    await flushPromises()
    expect((reopened.get('#share-set-title').element as HTMLInputElement).value).toBe(
      'Private title',
    )
    reopened.unmount()
  })

  it('clears a local set cover before restoring a different viewer’s existing draft', async () => {
    mockPhotos()
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('#share-set-title').setValue('One')
    viewer.value = { id: 'second-account' }
    await flushPromises()
    await wrapper.get('#share-set-title').setValue('Two')
    await selectPanel(wrapper, 'story')
    const input = wrapper.get('#set-photo-cover')
    Object.defineProperty(input.element, 'files', { value: [new File(['second'], 'second.png')] })
    await input.trigger('change')
    await flushPromises()
    expect(vi.mocked(drawShareSetPage).mock.lastCall![1].coverPhoto).toBeTruthy()
    viewer.value = { id: makeActivity().userId! }
    await flushPromises()
    const frame = vi.mocked(drawShareSetPage).mock.lastCall![1]
    expect(frame.title).toBe('One')
    expect(frame.coverPhoto).toBeUndefined()
    wrapper.unmount()
  })
  it('does not hand off a pending export across viewers of the same ride', async () => {
    let done!: BlobCallback
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce((cb) => {
      done = cb
    })
    const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('header button[data-save]').trigger('click')
    viewer.value = { id: 'second-account' }
    await flushPromises()
    done(png)
    await flushPromises()
    expect(downloadBlob).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('opens the requested sticker as transparent PNG without a background fill', async () => {
    query.template = 'sticker'
    const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
    await flushPromises()
    const overlay = wrapper.get('canvas[role="img"]').element as HTMLCanvasElement
    expect(overlay.height).toBe(1440)
    expect(vi.mocked(drawPosterOverlay).mock.lastCall?.[3].edition).toBe('sticker')
    expect(vi.mocked(drawPosterOverlay).mock.lastCall?.[4].scrim).toBe(0)
    await wrapper.get('header button[data-save]').trigger('click')
    await flushPromises()
    expect(overlay.getContext('2d')!.fillRect).not.toHaveBeenCalled()
    expect(downloadBlob).toHaveBeenCalledWith(
      png,
      'velotrace-2024-05-01-note.png',
      expect.any(AbortSignal),
    )
    wrapper.unmount()
  })

  it('blocks all downloads when there is no matching segment', async () => {
    query.fromM = '1'
    query.toM = '10'
    for (const view of [PosterView, ShareSetView]) {
      const wrapper = mount(view, { global: { plugins: [i18n] } })
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toBe(i18n.global.t('home.creation.invalid'))
      expect(wrapper.get('header button[data-save]').attributes()).toHaveProperty('disabled')
      await wrapper.get('header button[data-save]').trigger('click')
      expect(downloadBlob).not.toHaveBeenCalled()
      expect(downloadImages).not.toHaveBeenCalled()
      wrapper.unmount()
    }
  })

  it('respects location privacy without restoring names from drafts', async () => {
    const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
    await flushPromises()
    await wrapper.get('#poster-title').setValue(makeActivity().name + ' in the sun')
    await flushPromises()
    expect(JSON.stringify(sessionStorage)).not.toContain(makeActivity().name)
    await wrapper
      .findAll('[role="tab"]')
      .find((button) => button.text() === i18n.global.t('poster.panels.privacy'))!
      .trigger('mousedown', { button: 0 })
    await flushPromises()
    await wrapper.get('[data-hide="hideLocation"] input').setValue(true)
    await flushPromises()
    const frame = vi.mocked(drawPosterOverlay).mock.lastCall?.[3]
    expect(frame?.title).toBe('')
    expect(frame?.subtitle).not.toContain('Lisbon')
    wrapper.unmount()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(drawCover).mockClear()
    mapSnapshot.mockReset()
    viewer.value = { id: makeActivity().userId! }
    displayUnits.value = 'metric'
    streams.value = []
    for (const key in query) delete query[key]
    sessionStorage.clear()
    const { toasts, dismiss } = useToasts()
    toasts.value.forEach(({ id }) => dismiss(id))
    Reflect.deleteProperty(document, 'fonts')
    vi.restoreAllMocks()
    vi.mocked(downloadBlob).mockReset()
    vi.mocked(downloadImages).mockReset()
    vi.useRealTimers()
  })

  it.each([true, false])('reports the native poster share receipt (%s)', async (shared) => {
    vi.mocked(downloadBlob).mockResolvedValueOnce({ shared })
    const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
    await wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('poster.save'))!
      .trigger('click')
    await flushPromises()
    expect(useToasts().toasts.value.at(-1)?.message).toBe(
      i18n.global.t(shared ? 'app.share.handedOff' : 'app.share.cancelled'),
    )
    wrapper.unmount()
  })

  it('omits unavailable pages and numbers the remaining images consecutively', async () => {
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(wrapper.findAll('canvas').map((el) => el.attributes('aria-label'))).toEqual([
      i18n.global.t('poster.shareSet.page', {
        n: 1,
        name: i18n.global.t('poster.shareSet.heading.cover'),
      }),
      i18n.global.t('poster.shareSet.page', {
        n: 2,
        name: i18n.global.t('poster.shareSet.heading.data'),
      }),
    ])
    wrapper.unmount()
  })

  it('shares the set once and lets the user retry a single card after cancellation', async () => {
    vi.mocked(downloadImages).mockResolvedValueOnce({ shared: false })
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    const saveAll = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('poster.shareSet.downloadAll'))!
    await saveAll.trigger('click')
    await flushPromises()
    expect(downloadImages).toHaveBeenCalledTimes(1)
    expect(downloadBlob).not.toHaveBeenCalled()
    expect(saveAll.element.disabled).toBe(false)
    expect(useToasts().toasts.value.at(-1)?.message).toContain(i18n.global.t('app.share.cancelled'))
    vi.mocked(downloadBlob).mockResolvedValueOnce({ shared: true })
    await wrapper
      .get('figcaption [aria-label="' + i18n.global.t('poster.shareSet.next') + '"]')
      .trigger('click')
    const next = wrapper.findAll('figure')[1]!
    expect(next.attributes('style') ?? '').not.toContain('display: none')
    await next
      .findAll('figcaption button')
      .find((button) => button.text() === i18n.global.t('poster.shareSet.download'))!
      .trigger('click')
    await flushPromises()
    expect(useToasts().toasts.value.at(-1)?.message).toBe(i18n.global.t('app.share.handedOff'))
    wrapper.unmount()
  })

  it('waits for the poster download before re-enabling save', async () => {
    const finish = holdNextDownload()
    const wrapper = mount(PosterView, { global: { plugins: [i18n] } })
    const save = wrapper.findAll('button').find((b) => b.text() === i18n.global.t('poster.save'))!
    await save.trigger('click')
    await flushPromises()
    expect(downloadBlob).toHaveBeenCalledWith(
      png,
      'velotrace-2024-05-01-portrait.png',
      expect.any(AbortSignal),
    )
    expect(save.element.disabled).toBe(true)
    finish()
    await flushPromises()
    expect(save.element.disabled).toBe(false)
    wrapper.unmount()
  })

  it.each(['poster', 'set'])(
    'cancels an outstanding single %s native handoff on navigation',
    async (kind) => {
      const real = await vi.importActual<typeof import('@/lib/download')>('@/lib/download')
      vi.mocked(downloadBlob).mockImplementationOnce(real.downloadBlob)
      const shareFile = vi
        .fn<() => Promise<{ shared: boolean }>>()
        .mockResolvedValue({ shared: true })
      const deleteFile = vi.fn<() => void>()
      let finish!: () => void
      const staged = new Promise<void>((resolve) => {
        finish = resolve
      })
      const writeFile = vi.fn<() => Promise<void>>().mockReturnValue(staged)
      vi.stubGlobal('Capacitor', {
        Plugins: { LocalStorage: { writeFile, shareFile, deleteFile } },
      })
      const wrapper = mount(kind === 'poster' ? PosterView : ShareSetView, {
        global: { plugins: [i18n] },
      })
      await flushPromises()
      const save =
        kind === 'poster'
          ? wrapper.get('header [data-save]')
          : wrapper.findAll('figcaption button').at(2)!
      await save.trigger('click')
      await vi.waitFor(() => expect(writeFile).toHaveBeenCalledOnce())
      wrapper.unmount()
      finish()
      await flushPromises()
      expect(shareFile).not.toHaveBeenCalled()
      expect(deleteFile).toHaveBeenCalledOnce()
    },
  )

  it.each(['title', 'unmount'])(
    'stops the real queued browser downloads after %s',
    async (change) => {
      const real = await vi.importActual<typeof import('@/lib/download')>('@/lib/download')
      vi.mocked(downloadImages).mockImplementationOnce(real.downloadImages)
      routeWithBreak()
      const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
      await flushPromises()
      await wrapper.get('[data-add-page="story"]').trigger('click')
      await selectPanel(wrapper, 'story')
      await wrapper.get('#set-note-0').setValue('Fog')
      await selectPanel(wrapper, 'pages')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: {} } })
      vi.stubGlobal('URL', { createObjectURL: () => 'blob:page', revokeObjectURL: () => {} })
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      await wrapper.get('header [data-save]').trigger('click')
      await flushPromises()
      expect(vi.mocked(downloadImages).mock.lastCall![0]).toHaveLength(4)
      expect(click).toHaveBeenCalledOnce()
      if (change === 'title') await wrapper.get('#share-set-title').setValue('Afternoon')
      else wrapper.unmount()
      await vi.advanceTimersByTimeAsync(1500)
      expect(click).toHaveBeenCalledOnce()
      if (change !== 'unmount') wrapper.unmount()
    },
  )

  it('downloads one card or waits for the whole set and reports the number handed off', async () => {
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await wrapper
      .get('figcaption [aria-label="' + i18n.global.t('poster.shareSet.next') + '"]')
      .trigger('click')
    const next = wrapper.findAll('figure')[1]!
    expect(next.attributes('style') ?? '').not.toContain('display: none')
    await next
      .findAll('figcaption button')
      .find((button) => button.text() === i18n.global.t('poster.shareSet.download'))!
      .trigger('click')
    await flushPromises()
    expect(downloadBlob).toHaveBeenCalledWith(
      png,
      'velotrace-2024-05-01-share-2.png',
      expect.any(AbortSignal),
    )

    let finish!: () => void
    vi.mocked(downloadImages).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ shared: true })
      }),
    )
    const saveAll = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('poster.shareSet.downloadAll'))!
    await saveAll.trigger('click')
    await flushPromises()
    expect(downloadImages).toHaveBeenCalledExactlyOnceWith(
      [1, 2].map((index) => ({ blob: png, filename: `velotrace-2024-05-01-share-${index}.png` })),
      expect.any(AbortSignal),
    )
    expect(saveAll.element.disabled).toBe(true)
    finish()
    await flushPromises()
    expect(useToasts().toasts.value.at(-1)?.message).toBe(
      i18n.global.t('app.share.imagesHandedOff', { n: 2 }),
    )
    expect(saveAll.element.disabled).toBe(false)
    wrapper.unmount()
  })
})
