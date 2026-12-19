import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import {
  DOMWrapper,
  enableAutoUnmount,
  flushPromises,
  mount,
  type GlobalMountOptions,
} from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConfirmDialog } from '@/components/ui/confirm-dialog'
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
import { uint8ToBase64 } from '@/local/db/crypto'
import { LOCAL_USER_ID } from '@/local/db/database'
import { MemoryLocalSqlDriver, type NativeLocalStoragePlugin } from '@/local/db/driver'
import { installIncomingFileListener } from '@/local/incomingFiles'
import { getLocalEngine, installLocalMobile, uninstallLocalMobile } from '@/local/install'
import { openZipArchive } from '@/local/parsers/zipReader'
import { createStoredZip } from '@/local/parsers/zipWriter'
import { NodeSqliteDriver } from './nodeSqliteDriver'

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

  it('can load the statistics for recorded rides in the mobile web preview', async () => {
    const engine = getLocalEngine()!
    await engine.db.execute(
      'INSERT INTO activities (id, activity_type, is_hidden, local_date, start_time) VALUES (?, ?, ?, ?, ?)',
      ['sample', 'ride', 0, '2026-01-01', '2026-01-01T05:00:00Z'],
    )
    const response = await fetch('/api/v1/activities/summaries?period=week&date=2026-01-01')
    expect(response.status).toBe(200)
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

  it('requires a separate in-app confirmation for each cold-start backup after native cleanup', async ({
    onTestFinished,
  }) => {
    const driver = new NodeSqliteDriver()
    onTestFinished(() => driver.cleanup())
    const engine = await installLocalMobile({ driver })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    onTestFinished(() => confirm.mockRestore())
    const backup = (name: string) =>
      createStoredZip(
        new Map([['data/user.json', new TextEncoder().encode(JSON.stringify([{ name }]))]]),
      )
    const first = backup('Cancelled')
    const second = backup('Restored')
    const files = [
      {
        id: 'a',
        name: 'first.zip',
        mimeType: 'application/zip',
        size: first.length,
        dataBase64: uint8ToBase64(first),
      },
      {
        id: 'b',
        name: 'second.zip',
        mimeType: 'application/zip',
        size: second.length,
        nativePath: '/second.zip',
      },
    ]
    const initial = await engine.db.query('SELECT name FROM user_profile')
    const push = vi.fn<() => Promise<void>>()
    const listener = installIncomingFileListener({
      router: { push },
      plugin: {
        async getPending() {
          return { files: [...files] }
        },
        async deletePending({ id }) {
          files.splice(
            files.findIndex((file) => file.id === id),
            1,
          )
          return { deleted: true }
        },
        async addListener() {
          return { async remove() {} }
        },
      },
      fetchBinary: async () => new Response(new Uint8Array(second)),
    })!
    await listener.drainNow()
    listener.dispose()
    expect(files).toHaveLength(0)
    expect(confirm).not.toHaveBeenCalled()
    expect(push).toHaveBeenCalledExactlyOnceWith({
      name: 'settings-profile',
      query: { tab: 'privacy' },
    })
    expect(engine.context.jobs.size).toBe(0)
    const wrapper = mount(DataTransferCard, {
      global: { plugins: localPage().plugins },
      attachTo: document.body,
      props: { userId: LOCAL_USER_ID, hasLocalPassword: false, mfaEnabled: false, resume: null },
    })
    await flushPromises()
    const dialog = () => new DOMWrapper(document.body).get('[role="dialog"]')
    expect(dialog().text()).toContain('first.zip')
    await dialog()
      .findAll('button')
      .find((button) => button.text() === 'Cancel')!
      .trigger('click')
    await flushPromises()
    expect(engine.context.jobs.size).toBe(0)
    expect(await engine.db.query('SELECT name FROM user_profile')).toEqual(initial)
    expect(dialog().text()).toContain('second.zip')
    await dialog()
      .findAll('button')
      .find((button) => button.text() === 'Restore backup')!
      .trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Import finished'))
    expect(engine.context.jobs.size).toBe(1)
    expect(await engine.db.query('SELECT name FROM user_profile')).toEqual([{ name: 'Restored' }])
    expect(useToasts().toasts.value).toContainEqual(
      expect.objectContaining({ kind: 'success', message: wrapper.get('[role="status"]').text() }),
    )
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('shows the native profile job with its actual activity and gear counts on opening the card', async () => {
    const encoder = new TextEncoder()
    const activity = {
      name: 'Gravel',
      start_time: '2026-03-09T09:00:00Z',
      activity_type: 'gravel_ride',
    }
    const zip = createStoredZip(
      new Map([
        [
          'data/activities.json',
          encoder.encode(
            JSON.stringify([
              { ...activity, id: 'a' },
              { ...activity, id: 'b' },
            ]),
          ),
        ],
        [
          'data/gears.json',
          encoder.encode(JSON.stringify([{ id: 'g', gear_type: 'bike', nickname: 'Road' }])),
        ],
      ]),
    )
    await getLocalEngine()!.importProfileBackup(zip, 'restore.zip')
    const wrapper = mount(DataTransferCard, {
      global: localPage(),
      props: { userId: LOCAL_USER_ID, hasLocalPassword: false, mfaEnabled: false, resume: null },
    })
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toBe(
      'Import finished: 2 activities and 1 gear imported.',
    )
  })

  it('shares a local ZIP without a server password and requires confirmation to restore it', async () => {
    const driver = getLocalEngine()!.db.driver
    const path = 'exports/profile-export.zip'
    const existsFile = vi.fn<NativeLocalStoragePlugin['existsFile']>(async ({ path }) => ({
      exists: await driver.existsFile(path),
    }))
    const shareFile = vi
      .fn<NonNullable<NativeLocalStoragePlugin['shareFile']>>()
      .mockResolvedValue({ shared: true })
    const writeFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
      .mockResolvedValue({ size: 1 })
    vi.stubGlobal('Capacitor', {
      Plugins: { LocalStorage: { existsFile, shareFile, writeFileChunk } },
    })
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
    const readFile = vi.spyOn(driver, 'readFile')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Download export')!
      .trigger('click')
    await flushPromises()
    expect(existsFile).toHaveBeenCalledExactlyOnceWith({ path })
    expect(shareFile).toHaveBeenCalledExactlyOnceWith({
      path,
      mimeType: 'application/zip',
      filename: expect.stringMatching(/^velotrace_user_.*\.zip$/),
    })
    expect(writeFileChunk).not.toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalled()
    readFile.mockRestore()
    const data = (await driver.readFile(path))!
    expect(openZipArchive(data).has('velotrace-local-backup.json')).toBe(true)

    const input = wrapper.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', {
      value: [new File([new Uint8Array(data)], 'backup.zip', { type: 'application/zip' })],
    })
    await input.trigger('change')
    await flushPromises()
    const dialog = () => wrapper.getComponent(ConfirmDialog)
    expect(dialog().props('open')).toBe(true)
    expect(dialog().text()).toContain('backup.zip')
    expect(wrapper.text()).toContain(i18n.global.t('settings.profile.dataTransfer.localNote'))
    expect(wrapper.text()).not.toContain(i18n.global.t('settings.profile.dataTransfer.note'))
    expect(getLocalEngine()!.context.jobs.size).toBe(1)
    await dialog()
      .findAll('button')
      .find((button) => button.text() === 'Cancel')!
      .trigger('click')
    expect(wrapper.findComponent(ConfirmDialog).exists()).toBe(false)
    expect(getLocalEngine()!.context.jobs.size).toBe(1)
    await input.trigger('change')
    await dialog()
      .findAll('button')
      .find((button) => button.text() === 'Restore backup')!
      .trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Import finished'))
    expect(getLocalEngine()!.context.jobs.size).toBe(2)
    expect(useToasts().toasts.value.at(-1)).toMatchObject({
      kind: 'success',
      message: wrapper.findAll('[role="status"]').at(-1)!.text(),
    })
    expect(useToasts().toasts.value.map((toast) => toast.message)).not.toContain(
      i18n.global.t('settings.profile.dataTransfer.importQueued'),
    )
  })
})
