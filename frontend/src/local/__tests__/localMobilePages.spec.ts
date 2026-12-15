import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount, type GlobalMountOptions } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useToasts } from '@/composables/useToasts'
import { useAuthStore } from '@/features/auth/stores/auth'
import {
  createFastingEntry,
  createPoopEntry,
  fetchHealthDashboard,
  fetchFastingStats,
} from '@/features/health/services/health'
import HealthFastingView from '@/features/health/views/HealthFastingView.vue'
import HealthPoopView from '@/features/health/views/HealthPoopView.vue'
import DataTransferCard from '@/features/profile/components/DataTransferCard.vue'
import i18n from '@/i18n'
import { LOCAL_USER_ID } from '@/local/db/database'
import { MemoryLocalSqlDriver, type NativeLocalStoragePlugin } from '@/local/db/driver'
import { installLocalMobile, uninstallLocalMobile } from '@/local/install'
import { base64ToUint8 } from '@/local/db/crypto'
import { openZipArchive } from '@/local/parsers/zipReader'

enableAutoUnmount(afterEach)

const passthrough = { template: '<div><slot /></div>' }
function localPage(): GlobalMountOptions {
  const pinia = createPinia()
  useAuthStore(pinia).isAuthenticated = true
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return {
    plugins: [i18n, pinia, [VueQueryPlugin, { queryClient }]],
    stubs: {
      Dialog: passthrough,
      DialogContent: passthrough,
      DialogHeader: passthrough,
      DialogTitle: passthrough,
      DialogDescription: passthrough,
      DialogFooter: passthrough,
    },
  }
}

describe('mobile pages with the local HTTP dispatcher', () => {
  beforeEach(async () => {
    vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
    await installLocalMobile({ driver: new MemoryLocalSqlDriver() })
  })
  afterEach(() => {
    uninstallLocalMobile()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('renders a Bristol entry from the service and dashboard with the same local date', async () => {
    await createPoopEntry({
      dateTime: new Date().toISOString(),
      bristolType: 'type_4',
      color: 'brown',
      notes: 'Local entry',
    })
    const wrapper = mount(HealthPoopView, { global: localPage() })
    await flushPromises()
    expect(wrapper.text()).toContain('Local entry')
    expect(wrapper.text()).toContain(i18n.global.t('health.poop.list.bristolBadge', { type: 4 }))
    expect((await fetchHealthDashboard()).poopCount).toBe(1)
  })

  it('completes the active fast from the real view and refreshes the history', async () => {
    await createFastingEntry({
      fastStartTime: new Date(Date.now() - 3600_000).toISOString(),
      fastEndTime: null,
      fastingType: 'custom',
      targetDurationSeconds: null,
      status: null,
      notes: 'Local fast',
    })
    const wrapper = mount(HealthFastingView, { global: localPage() })
    await flushPromises()
    const complete = i18n.global.t('health.fasting.active.complete')
    const button = wrapper.findAll('button').find((btn) => btn.text() === complete)
    expect(button?.element.disabled).toBe(false)
    await button!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('button').some((btn) => btn.text() === complete)).toBe(false)
    expect(wrapper.text()).toContain('Local fast')
    expect((await fetchFastingStats()).totalFasts).toBe(1)
  })

  it('confirms an export without a server password and hands the ZIP to the share bridge', async () => {
    const shareFile = vi
      .fn<NonNullable<NativeLocalStoragePlugin['shareFile']>>()
      .mockResolvedValue({ shared: true })
    const writeFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
      .mockResolvedValue({ size: 1 })
    vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: { shareFile, writeFileChunk } } })
    const wrapper = mount(DataTransferCard, {
      global: localPage(),
      props: { userId: LOCAL_USER_ID, hasLocalPassword: false, mfaEnabled: false, resume: null },
    })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Export data')!
      .trigger('click')
    expect(wrapper.find('#stepup-password').exists()).toBe(false)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toBe('Your export is ready to download.')
    expect(useToasts().toasts.value.map((toast) => toast.message)).not.toContain(
      i18n.global.t('settings.profile.dataTransfer.exportQueued'),
    )
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Download export')!
      .trigger('click')
    await flushPromises()
    expect(shareFile).toHaveBeenCalledExactlyOnceWith({
      path: expect.stringMatching(/^exports\/velotrace_user_.*\.zip$/),
      mimeType: 'application/zip',
      filename: expect.stringMatching(/^velotrace_user_.*\.zip$/),
    })
    const data = base64ToUint8(writeFileChunk.mock.calls[0]![0].dataBase64)
    expect(openZipArchive(data).has('velotrace-local-backup.json')).toBe(true)

    const input = wrapper.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', {
      value: [new File([new Uint8Array(data)], 'backup.zip', { type: 'application/zip' })],
    })
    await input.trigger('change')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Import finished'))
    expect(useToasts().toasts.value.map((toast) => toast.message)).not.toContain(
      i18n.global.t('settings.profile.dataTransfer.importQueued'),
    )
  })
})
