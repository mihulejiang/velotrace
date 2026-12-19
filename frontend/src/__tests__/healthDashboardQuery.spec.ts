import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { HealthDashboard, HealthTargets } from '@/features/health/types'

import { queryKeys } from '@/services/queryKeys'
import {
  useDeleteSleepEntryMutation,
  useDeleteWaterEntryMutation,
  useHealthDashboardQuery,
} from '@/features/health/composables/useHealth'
import { fetchHealthDashboard } from '@/features/health/services/health'

vi.mock('pinia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('pinia')>()),
  storeToRefs: () => ({ isAuthenticated: ref(true) }),
}))

vi.mock('@/features/auth/stores/auth', () => ({ useAuthStore: () => ({}) }))

vi.mock('@/features/health/services/health', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/health/services/health')>()),
  fetchHealthDashboard: vi.fn<typeof fetchHealthDashboard>(),
  deleteSleepEntry: vi.fn<() => Promise<void>>().mockResolvedValue(),
  deleteWaterEntry: vi.fn<() => Promise<void>>().mockResolvedValue(),
}))

const targets: HealthTargets = {
  id: '00000000-0000-4000-8000-000000000002',
  userId: '00000000-0000-4000-8000-000000000009',
  version: 3,
  sleepSeconds: 28800,
  steps: 8000,
  weightKg: 70,
  fastingSeconds: 57600,
  waterMl: 2000,
  poopCount: 1,
}

const dashboard: HealthDashboard = {
  sleepSeconds: null,
  restingHeartRate: null,
  hrvStatus: null,
  skinTempDeviation: null,
  weightKg: null,
  bmi: null,
  steps: 7500,
  fasting: null,
  waterMl: null,
  poopCount: null,
  targets,
}

let wrapper: ReturnType<typeof mount> | undefined

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.clearAllMocks()
})

describe('health entry invalidation', () => {
  it.each([
    { useMutation: useDeleteSleepEntryMutation, changesRestingHeartRate: true },
    { useMutation: useDeleteWaterEntryMutation, changesRestingHeartRate: false },
  ])(
    'refreshes training windows only when resting HR may change ($changesRestingHeartRate)',
    async ({ useMutation, changesRestingHeartRate }) => {
      const client = new QueryClient()
      const history = queryKeys.activities.trainingLoad({ startDate: '2026-01-01' })
      const detail = queryKeys.activities.trainingLoad({ endDate: '2026-02-03' })
      const power = queryKeys.activities.powerCurve()
      for (const key of [history, detail, power]) client.setQueryData(key, {})
      let mutation!: ReturnType<typeof useMutation>
      wrapper = mount(
        defineComponent({
          setup() {
            mutation = useMutation()
            return () => h('div')
          },
        }),
        { global: { plugins: [[VueQueryPlugin, { queryClient: client }]] } },
      )
      await mutation.mutateAsync({ id: 'night', version: 1 })
      expect(client.getQueryState(history)?.isInvalidated).toBe(changesRestingHeartRate)
      expect(client.getQueryState(detail)?.isInvalidated).toBe(changesRestingHeartRate)
      expect(client.getQueryState(power)?.isInvalidated).toBe(false)
    },
  )
})

describe('useHealthDashboardQuery', () => {
  it('seeds the health-targets cache from the dashboard response', async () => {
    vi.mocked(fetchHealthDashboard).mockResolvedValue(dashboard)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    wrapper = mount(
      defineComponent({
        setup() {
          useHealthDashboardQuery()
          return () => h('div')
        },
      }),
      { global: { plugins: [[VueQueryPlugin, { queryClient: client }]] } },
    )
    await flushPromises()

    expect(client.getQueryData(queryKeys.health.targets())).toEqual(targets)
    expect(fetchHealthDashboard).toHaveBeenCalledOnce()
    const query = client.getQueryCache().find({ queryKey: queryKeys.health.dashboard() })
    expect((query?.options as { staleTime?: number } | undefined)?.staleTime).toBe(60_000)
  })
})
