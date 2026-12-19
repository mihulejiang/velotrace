import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

import type { ProfileExportStatus, ProfileImportStatus } from '@/features/profile/types'
import type { IdpStepUpResume } from '@/features/security/composables/useIdpStepUp'

import i18n from '@/i18n'
import { buildTestZip } from '@/local/__tests__/buildTestZip'
import DataTransferCard from '@/features/profile/components/DataTransferCard.vue'
import { downloadBlob } from '@/lib/download'
import { HttpError } from '@/services/http'

const importStatus = ref<ProfileImportStatus | null>(null)
const exportStatus = ref<ProfileExportStatus | null>(null)
const exportMutate = vi.fn<(...args: unknown[]) => void>()
const importMutate = vi.fn<(...args: unknown[]) => void>()
const downloadMutate =
  vi.fn<(input: void, callbacks: { onSuccess: (blob: Blob) => void }) => void>()
const toastError = vi.fn<(message: string) => void>()
const toastSuccess = vi.fn<(message: string) => void>()
const toastInfo = vi.fn<(message: string) => void>()
const challenge = vi.fn<(error: unknown) => boolean>()

vi.mock('@/lib/download', () => ({ downloadBlob: vi.fn<typeof downloadBlob>() }))
vi.mock('@/composables/useToasts', () => ({
  useToasts: () => ({ success: toastSuccess, error: toastError, info: toastInfo }),
}))
vi.mock('@/features/security/composables/useIdpStepUp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/security/composables/useIdpStepUp')>()),
  useIdpStepUp: () => ({ start: vi.fn<() => Promise<void>>() }),
  useIdpReauthChallenge: () => challenge,
}))
vi.mock('@/features/security/composables/useLinkedAccounts', () => ({
  useLinkedProvidersQuery: () => ({
    data: computed(() => []),
    isPending: computed(() => false),
    isError: computed(() => false),
  }),
}))
vi.mock('@/features/profile/composables/useDataTransfer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/profile/composables/useDataTransfer')>()),
  useExportProfileMutation: () => ({ mutate: exportMutate, isPending: ref(false) }),
  useDownloadProfileExportMutation: () => ({ mutate: downloadMutate, isPending: ref(false) }),
  useImportProfileMutation: () => ({ mutate: importMutate, isPending: ref(false) }),
  useProfileExportQuery: () => computed(() => exportStatus.value),
  useProfileImportQuery: () => computed(() => importStatus.value),
}))

const passthrough = { template: '<div><slot /></div>' }
const mounted: Array<{ unmount: () => void }> = []

function mountCard(
  props: { hasLocalPassword?: boolean; mfaEnabled?: boolean; resume?: IdpStepUpResume | null } = {},
) {
  const wrapper = mount(DataTransferCard, {
    props: {
      userId: '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b',
      hasLocalPassword: true,
      mfaEnabled: false,
      resume: null,
      ...props,
    },
    global: {
      plugins: [i18n],
      stubs: {
        Dialog: passthrough,
        DialogContent: passthrough,
        DialogHeader: passthrough,
        DialogTitle: passthrough,
        DialogDescription: passthrough,
        DialogFooter: passthrough,
      },
    },
  })
  mounted.push(wrapper)
  return wrapper
}

afterEach(() => {
  exportMutate.mockReset()
  importMutate.mockReset()
  downloadMutate.mockReset()
  vi.mocked(downloadBlob).mockReset()
  exportStatus.value = null
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
  challenge.mockReset()
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
})

async function startDownload() {
  exportStatus.value = {
    id: '00000000-0000-4000-8000-0000000000c1',
    kind: 'profile_export',
    status: 'succeeded',
    created_at: '2026-01-01T00:00:00Z',
  }
  const zip = new Blob(['archive'], { type: 'application/zip' })
  downloadMutate.mockImplementationOnce((_, callbacks) => callbacks.onSuccess(zip))
  const wrapper = mountCard()
  const button = wrapper.findAll('button').find((b) => b.text() === 'Download export')!
  await button.trigger('click')
  return { button, zip }
}

describe('DataTransferCard', () => {
  it('keeps a partial export downloadable and points to the list of missing files', async () => {
    exportStatus.value = {
      id: '00000000-0000-4000-8000-0000000000c1',
      kind: 'profile_export',
      status: 'succeeded',
      created_at: '2026-01-01T00:00:00Z',
      warning_count: 2,
    }
    const wrapper = mountCard()
    const status = wrapper.get('[role="status"]')
    expect(status.text()).toContain('2')
    expect(status.text()).toContain('export_warnings.json')
    expect(wrapper.findAll('button').some((b) => b.text() === 'Download export')).toBe(true)
    exportStatus.value.warning_count = 0
    await nextTick()
    expect(status.text()).toBe(
      i18n.global.t('settings.profile.dataTransfer.exportStatus.succeeded'),
    )
  })

  it('imports a ZIP directly in server mode', async () => {
    const wrapper = mountCard()
    expect(wrapper.text()).toContain(i18n.global.t('settings.profile.dataTransfer.note'))
    const input = wrapper.get('input[type="file"]')
    const archive = new File(
      [buildTestZip([{ name: 'data/activities_1.json', data: '[]' }])],
      'server.zip',
    )
    Object.defineProperty(input.element, 'files', { value: [archive] })
    await input.trigger('change')
    await vi.waitFor(() =>
      expect(importMutate).toHaveBeenCalledExactlyOnceWith(archive, expect.any(Object)),
    )
  })

  it('rejects a phone backup locally before a direct upload on the server', async () => {
    const input = mountCard().get('input[type="file"]')
    const archive = new File(
      [buildTestZip([{ name: 'velotrace-local-backup.json', data: '{}' }])],
      'mobile.zip',
    )
    Object.defineProperty(input.element, 'files', { value: [archive] })
    await input.trigger('change')
    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(i18n.global.t('home.upload.mobileBackup')),
    )
    expect(importMutate).not.toHaveBeenCalled()
  })

  it('waits for the file share before reporting download success', async () => {
    let finish!: () => void
    const share = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.mocked(downloadBlob).mockReturnValueOnce(share)
    const { button, zip } = await startDownload()
    expect(downloadBlob).toHaveBeenCalledWith(
      zip,
      expect.stringMatching(/^velotrace_user_.+\.zip$/),
    )
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(button.element.disabled).toBe(true)
    finish()
    await flushPromises()
    expect(button.element.disabled).toBe(false)
    expect(toastSuccess).toHaveBeenCalledWith(
      i18n.global.t('settings.profile.dataTransfer.downloadSuccess'),
    )
    expect(toastError).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'reports the native receipt without claiming the backup was saved (%s)',
    async (shared) => {
      vi.mocked(downloadBlob).mockResolvedValueOnce({ shared })
      const { button } = await startDownload()
      await flushPromises()
      expect(button.element.disabled).toBe(false)
      expect(toastInfo).toHaveBeenCalledWith(
        i18n.global.t(shared ? 'app.share.handedOff' : 'app.share.cancelled'),
      )
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(toastError).not.toHaveBeenCalled()
    },
  )

  it('reports file sharing errors and allows downloading the archive again', async () => {
    vi.mocked(downloadBlob).mockRejectedValueOnce(new Error('share failed'))
    const { button } = await startDownload()
    await flushPromises()
    expect(button.element.disabled).toBe(false)
    expect(toastError).toHaveBeenCalledWith(
      i18n.global.t('settings.profile.dataTransfer.downloadError'),
    )
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('explains that an archive from a different account was refused', () => {
    importStatus.value = {
      status: 'failed',
      error_code: 'wrong_account',
      imported: null,
    } as ProfileImportStatus
    const wrapper = mountCard()

    expect(wrapper.get('[role="status"]').text()).toBe(
      "The import didn't complete: the archive was exported from a different account. Nothing was imported.",
    )
    importStatus.value = null
  })

  it('explains that an archive from an older VeloTrace version was refused', () => {
    importStatus.value = {
      status: 'failed',
      error_code: 'older_version',
      imported: null,
    } as ProfileImportStatus
    const wrapper = mountCard()

    expect(wrapper.get('[role="status"]').text()).toBe(
      "The import didn't complete: the archive was exported by an older VeloTrace version. Nothing was imported.",
    )
    importStatus.value = null
  })

  it('asks for step-up before queueing an export and sends the credentials with it', async () => {
    const wrapper = mountCard({ mfaEnabled: true })
    const exportButton = wrapper.findAll('button').find((b) => b.text() === 'Export data')
    await exportButton!.trigger('click')
    expect(exportMutate).not.toHaveBeenCalled()

    await wrapper.find('#stepup-password').setValue('pw')
    await wrapper.find('#stepup-mfa').setValue('123456')
    await wrapper.find('form').trigger('submit')

    expect(exportMutate.mock.calls[0]![0]).toEqual({
      currentPassword: 'pw',
      mfaCode: '123456',
      idpReauth: null,
    })
  })

  it('reopens the dialog with the proof when the identity-provider sign-in returns', async () => {
    const wrapper = mountCard({
      hasLocalPassword: false,
      resume: { action: 'profile_export', reauth: { ticket: 't', codeVerifier: 'v' }, pending: {} },
    })
    await nextTick()

    await wrapper.find('form').trigger('submit')

    expect(exportMutate.mock.calls[0]![0]).toEqual({
      currentPassword: null,
      mfaCode: null,
      idpReauth: { ticket: 't', codeVerifier: 'v' },
    })
  })

  it('ignores a resume that was started for another operation', async () => {
    const wrapper = mountCard({
      hasLocalPassword: false,
      resume: { action: 'account_delete', reauth: { ticket: 't', codeVerifier: 'v' }, pending: {} },
    })
    await nextTick()

    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  })

  it('reports a refused step-up as wrong credentials and any other failure as an export error', async () => {
    const wrapper = mountCard()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Export data')!
      .trigger('click')
    await wrapper.find('#stepup-password').setValue('pw')
    await wrapper.find('form').trigger('submit')
    const onError = (exportMutate.mock.calls[0]![1] as { onError: (e: unknown) => void }).onError

    challenge.mockReturnValue(false)
    onError(new HttpError(403, 'Forbidden', null, 'urn:velotrace:error:step-up-failed'))
    onError(new Error('boom'))

    expect(toastError.mock.calls.map((call) => call[0])).toEqual([
      'Your password or code is incorrect.',
      "Couldn't start the export. Please try again.",
    ])
  })

  it('leaves the error to the identity-provider challenge handler when it takes it', async () => {
    const wrapper = mountCard()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Export data')!
      .trigger('click')
    await wrapper.find('#stepup-password').setValue('pw')
    await wrapper.find('form').trigger('submit')
    const onError = (exportMutate.mock.calls[0]![1] as { onError: (e: unknown) => void }).onError

    challenge.mockReturnValue(true)
    onError(new HttpError(403, 'Forbidden', null, 'urn:velotrace:error:step-up-failed'))

    expect(toastError).not.toHaveBeenCalled()
  })
})
