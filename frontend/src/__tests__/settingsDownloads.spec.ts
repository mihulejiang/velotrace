import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import BackupCodesDialog from '@/features/security/components/BackupCodesDialog.vue'
import LogsTab from '@/features/serverSettings/components/tabs/LogsTab.vue'
import i18n from '@/i18n'
import { downloadBlob } from '@/lib/download'

const toastError = vi.fn<(message: string) => void>()
const logFile = new Blob(['log'])
vi.mock('@/composables/useToasts', () => ({ useToasts: () => ({ error: toastError }) }))
vi.mock('@/lib/download', () => ({ downloadBlob: vi.fn<typeof downloadBlob>() }))
vi.mock('@/features/profile/composables/useProfile', () => ({
  useProfileQuery: () => ({ data: ref(undefined) }),
}))
vi.mock('@/features/serverSettings/services/serverSettings', () => ({
  fetchLogs: async () => ({ items: [], num_records: 0, next_cursor: '0' }),
  downloadLogs: async () => logFile,
}))

afterEach(() => {
  vi.clearAllMocks()
})

describe('settings downloads', () => {
  it('reports a failure to save the log after fetching the file', async () => {
    vi.mocked(downloadBlob).mockRejectedValueOnce(new Error('share failed'))
    const wrapper = mount(LogsTab, {
      global: {
        plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
        stubs: { StepUpDialog: true },
      },
    })
    const button = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('settings.server.logs.download'))!
    await button.trigger('click')
    await flushPromises()

    expect(downloadBlob).toHaveBeenCalledWith(logFile, 'velotrace-app.log')
    expect(toastError).toHaveBeenCalledWith(i18n.global.t('settings.server.logs.downloadError'))
    wrapper.unmount()
  })

  it('reports a backup code download failure without dismissing the codes', async () => {
    vi.mocked(downloadBlob).mockRejectedValueOnce(new Error('share failed'))
    const passthrough = { template: '<div><slot /></div>' }
    const wrapper = mount(BackupCodesDialog, {
      props: { open: true, codes: ['abc', 'def'] },
      global: {
        plugins: [i18n],
        stubs: {
          Dialog: passthrough,
          DialogContent: passthrough,
          DialogHeader: true,
          DialogFooter: passthrough,
        },
      },
    })
    const button = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('settings.security.backupCodes.download'))!
    await button.trigger('click')
    await flushPromises()

    expect(downloadBlob).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'text/plain', size: 7 }),
      'velotrace-backup-codes.txt',
    )
    expect(toastError).toHaveBeenCalledWith(i18n.global.t('app.error.toast'))
    expect(wrapper.emitted('update:open')).toBeUndefined()
    wrapper.unmount()
  })
})
