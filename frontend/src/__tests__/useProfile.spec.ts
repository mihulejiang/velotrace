import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProfileEditInput } from '@/features/profile/types'

import { loadLocaleMessages, setI18nLocale } from '@/i18n'
import { useUpdateProfileMutation } from '@/features/profile/composables/useProfile'
import { updateProfile } from '@/features/profile/services/profile'
import { queryKeys } from '@/services/queryKeys'

vi.mock('@/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/i18n')>()),
  loadLocaleMessages: vi.fn<typeof loadLocaleMessages>().mockResolvedValue(),
  setI18nLocale: vi.fn<typeof setI18nLocale>(),
}))

vi.mock('@/features/profile/services/profile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/profile/services/profile')>()),
  updateProfile: vi.fn<(input: ProfileEditInput) => Promise<void>>(),
}))

const profileInput: ProfileEditInput = {
  name: 'Ada Lovelace',
  city: null,
  birthdate: null,
  gender: 'unspecified',
  units: 'metric',
  weightUnits: null,
  currency: 'euro',
  height: null,
  maxHeartRate: null,
  ftp: null,
  preferredLanguage: 'en',
  firstDayOfWeek: 'sunday',
  timezone: 'Europe/Lisbon',
}

let wrapper: ReturnType<typeof mount> | undefined

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.clearAllMocks()
})

function mountMutation(queryClient: QueryClient): ReturnType<typeof useUpdateProfileMutation> {
  let mutation: ReturnType<typeof useUpdateProfileMutation> | undefined
  const TestComponent = defineComponent({
    setup() {
      mutation = useUpdateProfileMutation()
      return () => h('div')
    },
  })

  wrapper = mount(TestComponent, {
    global: {
      plugins: [[VueQueryPlugin, { queryClient }]],
    },
  })

  if (!mutation) {
    throw new Error('Profile mutation was not initialized')
  }
  return mutation
}

describe('useUpdateProfileMutation', () => {
  it.each([
    { ftp: 200 },
    { maxHeartRate: 185 },
    { birthdate: '1986-06-02' },
    { timezone: 'Asia/Tokyo' },
  ])('refreshes both training and ride details after changing %o', async (input) => {
    const queryClient = new QueryClient()
    const history = queryKeys.activities.trainingLoad({ startDate: '2026-01-01' })
    const ride = queryKeys.activities.trainingLoad({ endDate: '2026-02-03' })
    const streams = queryKeys.activities.streams('ride')
    for (const key of [history, ride, streams]) queryClient.setQueryData(key, {})
    queryClient.setQueryData(queryKeys.profile.detail(), profileInput)
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({ input, version: 1 })

    expect(queryClient.getQueryState(history)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(ride)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(streams)?.isInvalidated).toBe(!('ftp' in input))
  })

  it('invalidates week-dependent data when the first weekday changes', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(queryKeys.currentUser(), { firstDayOfWeek: 'monday' })
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({ input: profileInput, version: 1 })
    await flushPromises()

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.activities.all() })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.goals.all() })
  })

  it('does not invalidate week-dependent data when the weekday is unchanged', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(queryKeys.profile.detail(), profileInput)
    queryClient.setQueryData(queryKeys.currentUser(), { firstDayOfWeek: 'sunday' })
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({ input: profileInput, version: 1 })
    await flushPromises()

    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: queryKeys.activities.all() })
    expect(invalidateQueries).not.toHaveBeenCalledWith({
      queryKey: queryKeys.activities.trainingLoad(),
    })
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: queryKeys.activities.details() })
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: queryKeys.goals.all() })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.profile.all() })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.currentUser() })
  })

  it('invalidates the admin users domain, whose rows share the profile version', async () => {
    const queryClient = new QueryClient()
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({ input: profileInput, version: 1 })
    await flushPromises()

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.users.all() })
  })

  it('invalidates health data when the height changes', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(queryKeys.profile.detail(), { height: 170 })
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({ input: { ...profileInput, height: 180 }, version: 1 })
    await flushPromises()

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: queryKeys.health.all() })
  })

  it('leaves health data alone when the height is unchanged', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(queryKeys.profile.detail(), { height: 170 })
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({ input: { ...profileInput, height: 170 }, version: 1 })
    await flushPromises()

    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: queryKeys.health.all() })
  })

  it('applies a changed preferred language immediately', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(queryKeys.profile.detail(), { preferredLanguage: 'en' })
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({
      input: { ...profileInput, preferredLanguage: 'pt-PT' },
      version: 1,
    })
    await flushPromises()

    expect(loadLocaleMessages).toHaveBeenCalledWith('pt-PT')
    expect(setI18nLocale).toHaveBeenCalledWith('pt-PT')
  })

  it('leaves the interface language alone when it is unchanged', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(queryKeys.profile.detail(), { preferredLanguage: 'en' })
    vi.mocked(updateProfile).mockResolvedValue()
    const mutation = mountMutation(queryClient)

    await mutation.mutateAsync({ input: profileInput, version: 1 })
    await flushPromises()

    expect(setI18nLocale).not.toHaveBeenCalled()
  })
})
