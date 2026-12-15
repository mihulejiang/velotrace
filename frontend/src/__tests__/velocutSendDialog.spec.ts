import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

import VelocutSendDialog from '@/features/film/components/VelocutSendDialog.vue'
import i18n from '@/i18n'

const toasts = {
  error: vi.fn<(message: string) => void>(),
  success: vi.fn<(message: string) => void>(),
}
vi.mock('@/composables/useToasts', () => ({ useToasts: () => toasts }))

const passthrough = { template: '<div><slot /></div>' }
function mountDialog() {
  return mount(VelocutSendDialog, {
    props: {
      open: true,
      base: 'http://127.0.0.1:8765',
      film: { blob: new Blob(['film']), filename: 'ride.mp4' },
    },
    global: {
      plugins: [i18n],
      stubs: {
        Dialog: passthrough,
        DialogContent: passthrough,
        DialogHeader: passthrough,
        DialogTitle: passthrough,
        DialogDescription: passthrough,
        ConfirmDialog: true,
      },
    },
  })
}

enableAutoUnmount(afterEach)
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('VelocutSendDialog', () => {
  it.each([
    ['status', 'close'],
    ['episodes', 'unmount'],
    ['upload', 'close'],
    ['upload', 'unmount'],
  ])('cancels the %s request on %s without a toast', async (stage, action) => {
    const request = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/status') && stage !== 'status')
        return Response.json({ app: 'velocut', bridge_version: 1 })
      if (url.endsWith('/episodes') && stage === 'upload')
        return Response.json({ episodes: [{ name: 'Lake' }] })
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    })
    vi.stubGlobal('fetch', request)
    const dialog = mountDialog()
    await flushPromises()
    if (stage === 'upload') await dialog.get('li button').trigger('click')
    const [url, init] = request.mock.lastCall!
    expect(url).toContain(stage === 'upload' ? '/episodes/Lake/velotrace-film' : '/' + stage)
    expect(init?.signal?.aborted).toBe(false)
    if (action === 'close') await dialog.setProps({ open: false })
    else dialog.unmount()
    await flushPromises()
    expect(init?.signal?.aborted).toBe(true)
    expect(toasts.error).not.toHaveBeenCalled()
    expect(toasts.success).not.toHaveBeenCalled()
  })

  it('does not let late results from the previous dialog replace a new list', async () => {
    let resolve!: (value: Response) => void
    const status = () => Response.json({ app: 'velocut', bridge_version: 1 })
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(status())
      .mockReturnValueOnce(new Promise((done) => (resolve = done)))
      .mockResolvedValueOnce(status())
      .mockResolvedValueOnce(Response.json({ episodes: [{ name: 'Lake' }] }))
    vi.stubGlobal('fetch', request)
    const dialog = mountDialog()
    await flushPromises()
    await dialog.setProps({ open: false })
    await dialog.setProps({ open: true })
    await flushPromises()
    resolve(Response.json({ episodes: [{ name: 'Old' }] }))
    await flushPromises()
    expect(dialog.get('li button').text()).toBe('Lake')
    expect(toasts.error).not.toHaveBeenCalled()
  })

  it('still reports a real connection failure', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')))
    const dialog = mountDialog()
    await flushPromises()
    expect(toasts.error).toHaveBeenCalledOnce()
    expect(dialog.emitted('update:open')).toEqual([[false]])
  })
})
