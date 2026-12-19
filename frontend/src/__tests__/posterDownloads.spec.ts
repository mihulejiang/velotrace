import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { useToasts } from '@/composables/useToasts'
import PosterView from '@/features/poster/views/PosterView.vue'
import ShareSetView from '@/features/poster/views/ShareSetView.vue'
import i18n from '@/i18n'
import { downloadBlob, downloadImages } from '@/lib/download'
import { makeActivity } from './fixtures/activity'

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: makeActivity().id } }),
  RouterLink: { template: '<a><slot /></a>' },
}))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: ref({ branding: { appName: 'VeloTrace' } }) }),
}))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: ref({ id: makeActivity().userId }) }),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useActivityQuery: () => ({
    data: ref(makeActivity()),
    isLoading: ref(false),
    isError: ref(false),
  }),
  useActivityStreamsQuery: () => ({ data: ref([]) }),
  useActivityMediaQuery: () => ({ data: ref([]) }),
  useDisplayUnits: () => ref('metric'),
}))
vi.mock('@/features/poster/components/PosterMap.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/features/poster/utils/posterRender', () => ({ drawPosterOverlay: vi.fn<() => void>() }))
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

describe('poster downloads', () => {
  beforeEach(() => {
    Object.defineProperty(document, 'fonts', {
      value: { ready: Promise.resolve() },
      configurable: true,
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn<() => void>(),
      fillRect: vi.fn<() => void>(),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(png))
    vi.mocked(downloadBlob).mockResolvedValue(undefined)
  })

  afterEach(() => {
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
    await wrapper.findAll('figcaption button')[1]!.trigger('click')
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
    expect(downloadBlob).toHaveBeenCalledWith(png, 'velotrace-2024-05-01-portrait.png')
    expect(save.element.disabled).toBe(true)
    finish()
    await flushPromises()
    expect(save.element.disabled).toBe(false)
    wrapper.unmount()
  })

  it('downloads one card or waits for the whole set and reports the number handed off', async () => {
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await wrapper.findAll('figcaption button')[1]!.trigger('click')
    await flushPromises()
    expect(downloadBlob).toHaveBeenCalledWith(png, 'velotrace-2024-05-01-share-2.png')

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
