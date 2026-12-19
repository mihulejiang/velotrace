import { ref, toValue, type MaybeRefOrGetter } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import type { ActivityListFilters } from '@/features/activities/services/activities'
import i18n from '@/i18n'
import ActivitiesView from '@/features/activities/views/ActivitiesView.vue'

const GEAR_ID = '22222222-2222-4222-8222-222222222222'
const { route, capturedFilters, replaceMock } = vi.hoisted(() => ({
  route: { query: {} as Record<string, unknown> },
  capturedFilters: { current: null as MaybeRefOrGetter<ActivityListFilters> | null },
  replaceMock: vi.fn<(to: unknown) => Promise<void>>(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ replace: replaceMock }),
  RouterLink: { template: '<a><slot /></a>' },
}))

vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({
    data: ref({ id: '00000000-0000-4000-8000-000000000001', units: 'metric' }),
  }),
}))

vi.mock('@/features/config/composables/useRecordsPerPage', () => ({
  useRecordsPerPage: () => ({ recordsPerPage: ref(25) }),
}))

vi.mock('@/features/gears/composables/useGears', () => ({
  useAllGearsQuery: () => ({
    data: ref([
      {
        id: GEAR_ID,
        userId: '00000000-0000-4000-8000-000000000001',
        gearType: 'bike',
        nickname: 'Canyon Ultimate',
        brand: 'Canyon',
        model: 'Ultimate',
        active: true,
        acquiredOn: null,
        initialKms: 0,
        purchaseValue: null,
        stravaGearId: null,
        garminConnectGearId: null,
        version: 1,
      },
    ]),
  }),
}))

vi.mock('@/features/activities/composables/useActivities', () => ({
  useUserActivityTypesQuery: () => ({ data: ref(['ride']) }),
  useUserActivitiesQuery: (
    _userId: unknown,
    _page: unknown,
    _pageSize: unknown,
    filters: MaybeRefOrGetter<ActivityListFilters>,
  ) => {
    capturedFilters.current = filters
    return {
      data: ref({ records: [], total: 0 }),
      isPending: ref(false),
      isError: ref(false),
      refetch: vi.fn<() => Promise<void>>(),
    }
  },
}))

describe('ActivitiesView', () => {
  beforeEach(() => {
    route.query = {}
    capturedFilters.current = null
    replaceMock.mockReset()
    replaceMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    window.env = undefined
  })

  function mountActivities() {
    return mount(ActivitiesView, {
      attachTo: document.body,
      global: {
        plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
        stubs: {
          ActivityListItem: { template: '<div />' },
          ActivityBulkTypeBar: { template: '<div />' },
        },
      },
    })
  }

  it.each([
    { platform: 'web', desktop: false, mobile: 'false', connect: true },
    { platform: 'desktop', desktop: true, mobile: 'false', connect: true },
    { platform: 'local mobile', desktop: false, mobile: 'true', connect: false },
  ])(
    'shows available import actions on $platform when no activities exist',
    async ({ desktop, mobile, connect }) => {
      vi.stubEnv('VITE_LOCAL_MOBILE', mobile)
      if (desktop) window.env = { DESKTOP: '1' }
      const wrapper = mountActivities()
      await flushPromises()
      const links = wrapper.findAll('a').map((link) => link.text())
      expect(links).toContain(i18n.global.t('activities.list.empty.importAction'))
      expect(links.includes(i18n.global.t('activities.list.empty.connectAction'))).toBe(connect)
      wrapper.unmount()
    },
  )

  it('restores the excluded filter from the URL and clears it without changing activity data', async () => {
    route.query = { isHidden: 'true' }
    const wrapper = mountActivities()
    await flushPromises()
    expect(toValue(capturedFilters.current)?.isHidden).toBe(true)
    const picker = wrapper.get(
      `button[aria-label="${i18n.global.t('activities.list.filters.counting')}"]`,
    )
    expect(picker.text()).toContain(i18n.global.t('activities.hidden'))
    await picker.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const included = new DOMWrapper(document.body)
      .findAll('[role="menuitemradio"]')
      .find((item) => item.text() === i18n.global.t('activities.list.filters.counted'))
    await included!.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(toValue(capturedFilters.current)?.isHidden).toBe(false)
    expect(replaceMock).toHaveBeenLastCalledWith({
      query: expect.objectContaining({ isHidden: 'false' }),
    })
    await wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.list.filters.clear')))!
      .trigger('click')
    await flushPromises()
    expect(toValue(capturedFilters.current)?.isHidden).toBeUndefined()
    wrapper.unmount()
  })

  it('filters and clears gear by id, then sorts by name using the keyboard', async () => {
    const wrapper = mountActivities()
    await flushPromises()

    const body = new DOMWrapper(document.body)
    const select = wrapper.get(
      `button[aria-label="${i18n.global.t('activities.list.filters.gear')}"]`,
    )
    expect(toValue(capturedFilters.current)?.gearId).toBeNull()
    await select.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const gear = body
      .findAll('[role="menuitemradio"]')
      .find((item) => item.text() === 'Canyon Ultimate')
    expect(gear).toBeDefined()
    await gear!.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(toValue(capturedFilters.current)?.gearId).toBe(GEAR_ID)

    const clearButton = wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.list.filters.clear')))
    expect(clearButton).toBeDefined()
    await clearButton!.trigger('click')
    await flushPromises()

    expect(toValue(capturedFilters.current)?.gearId).toBeNull()
    await wrapper
      .get(`button[aria-label="${i18n.global.t('activities.list.sort.label')}"]`)
      .trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const sort = body.get('[role="menu"]')
    expect(sort.get('[aria-checked="true"]').text()).toBe(
      i18n.global.t('activities.list.sort.startTime'),
    )
    expect(sort.find('[role="separator"]').exists()).toBe(false)
    await sort.findAll('[role="menuitemradio"]')[1]!.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(
      wrapper.get(`button[aria-label="${i18n.global.t('activities.list.sort.label')}"]`).text(),
    ).toBe(i18n.global.t('activities.list.sort.name'))
    wrapper.unmount()
  })
})
