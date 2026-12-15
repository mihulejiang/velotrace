import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import i18n from '@/i18n'
import { useToasts } from '@/composables/useToasts'
import { downloadBlob } from '@/lib/download'
import { downloadActivityFile } from '@/features/activities/services/activities'
import ActivityActionsMenu from '@/features/activities/components/ActivityActionsMenu.vue'
import { HttpError } from '@/services/http'

import { makeActivity } from './fixtures/activity'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn<(to: unknown) => Promise<void>>() }),
}))

vi.mock('@/lib/download', () => ({
  downloadBlob: vi.fn<typeof downloadBlob>().mockResolvedValue(undefined),
}))

vi.mock('@/features/activities/services/activities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/activities/services/activities')>()),
  downloadActivityFile: vi.fn<typeof downloadActivityFile>(),
}))

const passthrough = { template: '<div><slot /></div>' }
const menuItemStub = {
  props: { disabled: Boolean },
  emits: ['select'],
  template:
    '<button type="button" :disabled="disabled" @click="$emit(\'select\')"><slot /></button>',
}

function mountMenu() {
  return mount(ActivityActionsMenu, {
    props: { activity: makeActivity() },
    global: {
      plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      stubs: {
        DropdownMenu: passthrough,
        DropdownMenuTrigger: passthrough,
        DropdownMenuContent: passthrough,
        DropdownMenuSeparator: { template: '<hr />' },
        DropdownMenuItem: menuItemStub,
        ActivityEditDialog: { template: '<div />' },
        ConfirmDialog: { template: '<div />' },
      },
    },
  })
}

describe('ActivityActionsMenu file download', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const { toasts, dismiss } = useToasts()
    for (const toast of toasts.value) {
      dismiss(toast.id)
    }
  })

  it('downloads the activity file with the server filename', async () => {
    const blob = new Blob(['fit-bytes'], { type: 'application/octet-stream' })
    vi.mocked(downloadActivityFile).mockResolvedValueOnce({ blob, filename: 'morning-ride.fit' })
    const wrapper = mountMenu()

    const downloadButton = wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.actions.download')))
    expect(downloadButton).toBeDefined()

    await downloadButton!.trigger('click')
    await flushPromises()

    expect(downloadActivityFile).toHaveBeenCalledWith(makeActivity().id)
    expect(downloadBlob).toHaveBeenCalledWith(blob, 'morning-ride.fit')
  })

  it('keeps the action disabled until sharing settles and reports a share failure', async () => {
    const blob = new Blob(['gpx'])
    vi.mocked(downloadActivityFile).mockResolvedValueOnce({ blob, filename: null })
    let failShare!: (error: Error) => void
    const share = new Promise<void>((_, reject) => {
      failShare = reject
    })
    vi.mocked(downloadBlob).mockReturnValueOnce(share)
    const wrapper = mountMenu()
    const button = wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.actions.download')))!

    await button.trigger('click')
    await flushPromises()
    expect(downloadBlob).toHaveBeenCalledWith(blob, `activity-${makeActivity().id}.gpx`)
    expect(button.element.disabled).toBe(true)
    failShare(new Error('share failed'))
    await flushPromises()
    expect(button.element.disabled).toBe(false)
    expect(useToasts().toasts.value[0]).toMatchObject({
      kind: 'error',
      message: i18n.global.t('activities.actions.downloadError'),
    })
  })

  it('shows a specific toast when neither an original file nor GPS route is available', async () => {
    vi.mocked(downloadActivityFile).mockRejectedValueOnce(
      new HttpError(404, 'Not Found', 'No file', 'urn:velotrace:error:not-found'),
    )
    const wrapper = mountMenu()

    const downloadButton = wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.actions.download')))
    await downloadButton!.trigger('click')
    await flushPromises()

    expect(downloadBlob).not.toHaveBeenCalled()
    expect(useToasts().toasts.value[0]).toMatchObject({
      kind: 'error',
      message: i18n.global.t('activities.actions.downloadNotFound'),
    })
  })
})
