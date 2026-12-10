import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import i18n from '@/i18n'
import SecuritySettingsView from '@/features/security/views/SecuritySettingsView.vue'
import ApiKeyCreateDialog from '@/features/security/components/ApiKeyCreateDialog.vue'

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ replace: vi.fn<(to: unknown) => Promise<void>>() }),
}))

vi.mock('@/features/profile/composables/useProfile', () => ({
  useProfileQuery: () => ({
    isPending: ref(false),
    isError: ref(false),
    refetch: vi.fn<() => Promise<void>>(),
    data: ref({
      email: 'rider@local.velotrace',
      pendingEmail: null,
      pendingEmailExpiresAt: null,
      username: 'rider',
      hasLocalPassword: true,
      mfaEnabled: false,
      accessType: 'admin',
    }),
  }),
}))

const passthrough = { template: '<div><slot /></div>' }

function mountSecurityView() {
  return mount(SecuritySettingsView, {
    global: {
      plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      stubs: {
        ApiKeysCard: { template: '<div data-testid="api-keys-card" />' },
        ChangeEmailCard: { template: '<div data-testid="change-email-card" />' },
        ChangeUsernameCard: { template: '<div data-testid="change-username-card" />' },
        ChangePasswordCard: { template: '<div data-testid="change-password-card" />' },
        MfaCard: { template: '<div data-testid="mfa-card" />' },
        LinkedAccountsCard: { template: '<div data-testid="linked-accounts-card" />' },
        SessionsCard: { template: '<div data-testid="sessions-card" />' },
        KnownDevicesCard: { template: '<div data-testid="known-devices-card" />' },
        DeleteAccountCard: { template: '<div data-testid="delete-account-card" />' },
        SectionTabsBar: { template: '<div data-testid="security-tabs" />' },
      },
    },
  })
}

describe('SecuritySettingsView desktop standalone mode', () => {
  afterEach(() => {
    window.env = undefined
  })

  it('exposes only ApiKeysCard in desktop mode and hides password/MFA/session/account cards', () => {
    window.env = { DESKTOP: '1' }
    const wrapper = mountSecurityView()

    expect(wrapper.find('[data-testid="api-keys-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="security-tabs"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="change-password-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mfa-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sessions-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="delete-account-card"]').exists()).toBe(false)
    expect(wrapper.text()).toContain(i18n.global.t('settings.security.apiKeys.title'))
  })

  it('renders the full security tabs in server web mode', () => {
    window.env = undefined
    const wrapper = mountSecurityView()

    expect(wrapper.find('[data-testid="security-tabs"]').exists()).toBe(true)
    expect(wrapper.text()).toContain(i18n.global.t('settings.security.title'))
  })

  it('lets desktop users create an API key without entering a password or MFA code', async () => {
    window.env = { DESKTOP: '1' }
    const wrapper = mount(ApiKeyCreateDialog, {
      props: {
        open: true,
        requirePassword: true,
        requireMfa: true,
        pending: false,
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

    expect(wrapper.find('#apikey-password').exists()).toBe(false)
    expect(wrapper.find('#apikey-mfa').exists()).toBe(false)

    await wrapper.get('#apikey-name').setValue('VeloCut local')
    await wrapper.findAll('input[role="switch"]')[0]!.setValue(true)
    await wrapper.get('form').trigger('submit')

    const submitted = wrapper.emitted('submit')
    expect(submitted).toHaveLength(1)
    expect(submitted?.[0]?.[0]).toMatchObject({
      name: 'VeloCut local',
      currentPassword: null,
      mfaCode: null,
      idpReauth: null,
    })
  })
})
