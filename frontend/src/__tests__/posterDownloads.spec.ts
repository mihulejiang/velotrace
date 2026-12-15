import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import PosterView from '@/features/poster/views/PosterView.vue'
import ShareSetView from '@/features/poster/views/ShareSetView.vue'
import i18n from '@/i18n'
import { downloadBlob } from '@/lib/download'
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
vi.mock('@/features/poster/utils/shareSetRender', () => ({
  SHARE_SET_WIDTH: 1080,
  SHARE_SET_HEIGHT: 1440,
  SHARE_SET_PAGES: Array.from({ length: 4 }, () => vi.fn<() => void>()),
}))
vi.mock('@/lib/download', () => ({ downloadBlob: vi.fn<typeof downloadBlob>() }))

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
    Reflect.deleteProperty(document, 'fonts')
    vi.restoreAllMocks()
    vi.mocked(downloadBlob).mockReset()
    vi.useRealTimers()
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

  it('downloads one selected card and awaits each share when downloading the full set', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const wrapper = mount(ShareSetView, { global: { plugins: [i18n] } })
    await wrapper.findAll('figcaption button')[1]!.trigger('click')
    await flushPromises()
    expect(downloadBlob).toHaveBeenCalledWith(png, 'velotrace-2024-05-01-share-2.png')

    vi.mocked(downloadBlob).mockClear()
    const finish = holdNextDownload()
    const saveAll = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('poster.shareSet.downloadAll'))!
    await saveAll.trigger('click')
    await vi.advanceTimersByTimeAsync(2000)
    expect(downloadBlob).toHaveBeenCalledTimes(1)
    expect(saveAll.element.disabled).toBe(true)
    finish()
    await vi.advanceTimersByTimeAsync(2000)
    expect(vi.mocked(downloadBlob).mock.calls.map(([, filename]) => filename)).toEqual(
      [1, 2, 3, 4].map((index) => `velotrace-2024-05-01-share-${index}.png`),
    )
    expect(saveAll.element.disabled).toBe(false)
    wrapper.unmount()
  })
})
