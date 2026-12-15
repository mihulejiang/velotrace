import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { defineComponent, h, ref } from 'vue'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { QueryClient, QueryObserver, VueQueryPlugin } from '@tanstack/vue-query'

import type { ProfileDetails } from '@/features/profile/types'

import { useLocale } from '@/composables/useLocale'
import { localizeDemoBody } from '@/demo/install'
import { queryKeys } from '@/services/queryKeys'
import LocaleSwitcher from '@/components/LocaleSwitcher.vue'
import { fetchProfile, updateProfile } from '@/features/profile/services/profile'
import { loadLocaleMessages, setI18nLocale } from '@/i18n'
import i18n from '@/i18n'

const isAuthenticated = ref(false)
const toastError = vi.fn<(message: string) => void>()

vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: () => ({ isAuthenticated }),
}))
vi.mock('@/features/auth/stores/auth', () => ({ useAuthStore: () => ({}) }))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ config: ref({ enabledLocales: [] }) }),
}))
vi.mock('@/composables/useToasts', () => ({
  useToasts: () => ({ success: vi.fn<() => void>(), error: toastError }),
}))
vi.mock('@/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/i18n')>()),
  loadLocaleMessages: vi.fn<typeof loadLocaleMessages>().mockResolvedValue(),
  setI18nLocale: vi.fn<typeof setI18nLocale>(),
}))
vi.mock('@/features/profile/services/profile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/profile/services/profile')>()),
  fetchProfile: vi.fn<typeof fetchProfile>(),
  updateProfile: vi.fn<typeof updateProfile>(),
}))

let wrapper: ReturnType<typeof mount> | undefined

function mountLocale(queryClient = new QueryClient()): ReturnType<typeof useLocale> {
  let locale: ReturnType<typeof useLocale> | undefined
  const TestComponent = defineComponent({
    setup() {
      locale = useLocale()
      return () => h('div')
    },
  })
  wrapper = mount(TestComponent, {
    global: { plugins: [i18n, [VueQueryPlugin, { queryClient }]] },
  })
  return locale!
}

describe('useLocale setLocale', () => {
  beforeEach(() => {
    isAuthenticated.value = false
    vi.mocked(fetchProfile).mockResolvedValue({
      version: 7,
      preferredLanguage: 'en',
    } as ProfileDetails)
    vi.mocked(updateProfile).mockResolvedValue()
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  it('exposes English and Simplified Chinese first and lets the keyboard choose a locale', async () => {
    wrapper = mount(LocaleSwitcher, {
      attachTo: document.body,
      global: { plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]] },
    })
    await wrapper.get('button[aria-haspopup="menu"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const options = new DOMWrapper(document.body).findAll('[role="menuitemradio"]')
    expect(options.slice(0, 2).map((option) => option.text())).toEqual(['English', '简体中文'])
    expect(options[0]!.attributes('aria-checked')).toBe('true')
    expect(options.some((item) => item.text() === '繁體中文')).toBe(true)
    await options[1]!.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(setI18nLocale).toHaveBeenCalledWith('zh-Hans')
  })

  it('keeps the language on the device in the read-only demo', async () => {
    vi.stubEnv('VITE_DEMO', 'true')
    isAuthenticated.value = true
    await mountLocale().setLocale('zh-Hans')
    expect(setI18nLocale).toHaveBeenCalledWith('zh-Hans')
    expect(fetchProfile).not.toHaveBeenCalled()
    expect(updateProfile).not.toHaveBeenCalled()
  })

  it('refreshes mounted demo responses after switching language and invalidates inactive data', async () => {
    vi.stubEnv('VITE_DEMO', 'true')
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    const { setLocale } = mountLocale(client)
    let language = 'en'
    const switchLanguage = (next: string) => {
      language = next
    }
    vi.mocked(setI18nLocale)
      .mockImplementationOnce(switchLanguage)
      .mockImplementationOnce(switchLanguage)
    const recorded = JSON.stringify({
      name: '骑手',
      city: '北京',
      ride: '雁栖湖环湖',
      gear: '通勤车',
    })
    const key = queryKeys.currentUser()
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: async () => localizeDemoBody(recorded, language),
    })
    const unsubscribe = observer.subscribe(() => {})
    try {
      await flushPromises()
      const english = JSON.stringify({
        name: 'Rider',
        city: 'Beijing',
        ride: 'Yanqi Lake Loop',
        gear: 'Commuter Bike',
      })
      expect(client.getQueryData(key)).toBe(english)
      client.setQueryData(queryKeys.gears.all(), 'Commuter Bike')
      await setLocale('zh-Hans')
      expect(client.getQueryData(key)).toBe(recorded)
      expect(client.getQueryState(queryKeys.gears.all())?.isInvalidated).toBe(true)
      await setLocale('en')
      expect(client.getQueryData(key)).toBe(english)
      expect(toastError).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
      client.clear()
      vi.mocked(setI18nLocale).mockReset()
    }
  })

  it('leaves the current language intact and reports a failed message download', async () => {
    vi.mocked(loadLocaleMessages).mockRejectedValueOnce(new Error('offline'))
    await mountLocale().setLocale('zh-Hans')
    expect(setI18nLocale).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledOnce()
  })

  it('only switches the interface when signed out', async () => {
    const { setLocale } = mountLocale()
    await setLocale('pt-PT')

    expect(setI18nLocale).toHaveBeenCalledWith('pt-PT')
    expect(updateProfile).not.toHaveBeenCalled()
  })

  it('also saves the language to the profile with its version when signed in', async () => {
    isAuthenticated.value = true
    const { setLocale } = mountLocale()
    await setLocale('pt-PT')
    await flushPromises()

    expect(setI18nLocale).toHaveBeenCalledWith('pt-PT')
    expect(updateProfile).toHaveBeenCalledWith({ preferredLanguage: 'pt-PT' }, 7)
  })

  it('does not write when the profile already has that language', async () => {
    isAuthenticated.value = true
    const { setLocale } = mountLocale()
    await setLocale('en')
    await flushPromises()

    expect(updateProfile).not.toHaveBeenCalled()
  })

  it('reports a failed save without undoing the switch', async () => {
    isAuthenticated.value = true
    vi.mocked(updateProfile).mockRejectedValue(new Error('boom'))
    const { setLocale } = mountLocale()
    await setLocale('pt-PT')
    await flushPromises()

    expect(setI18nLocale).toHaveBeenCalledWith('pt-PT')
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})
