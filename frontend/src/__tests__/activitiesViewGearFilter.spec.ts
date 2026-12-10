import { ref, toValue, type MaybeRefOrGetter } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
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

describe('ActivitiesView gear filter', () => {
  beforeEach(() => {
    route.query = {}
    capturedFilters.current = null
    replaceMock.mockReset()
    replaceMock.mockResolvedValue(undefined)
  })

  it('lists user gears, filters activities by gearId, and clears with Clear filters', async () => {
    const wrapper = mount(ActivitiesView, {
      global: {
        plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
        stubs: {
          ActivityListItem: { template: '<div />' },
          ActivityBulkTypeBar: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    const select = wrapper.get('#activity-gear-filter')
    expect(select.text()).toContain('Canyon Ultimate')
    expect(toValue(capturedFilters.current)?.gearId).toBeNull()

    await select.setValue(GEAR_ID)
    await flushPromises()

    expect(toValue(capturedFilters.current)?.gearId).toBe(GEAR_ID)

    const clearButton = wrapper
      .findAll('button')
      .find((b) => b.text().includes(i18n.global.t('activities.list.filters.clear')))
    expect(clearButton).toBeDefined()
    await clearButton!.trigger('click')
    await flushPromises()

    expect(toValue(capturedFilters.current)?.gearId).toBeNull()
  })
})
