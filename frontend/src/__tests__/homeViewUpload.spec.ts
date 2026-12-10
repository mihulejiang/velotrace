import { computed, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import i18n from '@/i18n'
import { useToasts } from '@/composables/useToasts'
import HomeView from '@/features/home/views/HomeView.vue'

const uploadMutateAsync = vi.fn<(file: File) => Promise<void>>()

vi.mock('vue-router', () => ({
  RouterLink: { template: '<a><slot /></a>' },
}))

vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({
    data: ref({
      id: '00000000-0000-4000-8000-000000000001',
      units: 'metric',
      firstDayOfWeek: 'monday',
      isStravaLinked: false,
      isGarminConnectLinked: false,
    }),
  }),
}))

vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useDisplayUnits: () => computed(() => 'metric' as const),
}))

vi.mock('@/features/summary/composables/useSummary', () => ({
  useActivitySummaryQuery: () => ({ data: ref(null) }),
}))

vi.mock('@/features/home/composables/useHome', () => ({
  useGoalResultsQuery: () => ({ isLoading: ref(false), data: ref([]) }),
  useRefreshActivitiesMutation: () => ({
    isPending: ref(false),
    mutate: vi.fn<() => void>(),
  }),
  useUserActivitiesFeed: () => ({
    data: ref({ pages: [{ items: [] }] }),
    isPending: ref(false),
    isError: ref(false),
    hasNextPage: ref(false),
    isFetchingNextPage: ref(false),
    fetchNextPage: vi.fn<() => Promise<void>>(),
    refetch: vi.fn<() => Promise<void>>(),
  }),
}))

vi.mock('@/features/upload/composables/useUpload', () => ({
  useUploadActivityFileMutation: () => ({
    isPending: ref(false),
    mutateAsync: uploadMutateAsync,
  }),
  uploadErrorMessage: () => 'upload failed',
}))

function mountHome() {
  return mount(HomeView, {
    global: {
      plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      stubs: {
        HomeYearCard: { template: '<div />' },
        HomePeriodCard: { template: '<div />' },
        UserGoalResults: { template: '<div />' },
        HomeActivityCard: { template: '<div />' },
        HomeActivityCardSkeleton: { template: '<div />' },
        HomeMonthDivider: { template: '<div />' },
      },
    },
  })
}

describe('HomeView multi-file selection and drag-and-drop upload', () => {
  beforeEach(() => {
    uploadMutateAsync.mockReset()
    const { toasts, dismiss } = useToasts()
    for (const toast of toasts.value) {
      dismiss(toast.id)
    }
  })

  it('enables multi-file selection on the upload input and uploads selected files sequentially', async () => {
    const order: string[] = []
    uploadMutateAsync.mockImplementation(async (file) => {
      order.push(file.name)
    })

    const wrapper = mountHome()
    const input = wrapper.get('input[type="file"]')
    expect(input.attributes('multiple')).toBeDefined()

    const fileA = new File(['a'], 'ride-1.fit')
    const fileB = new File(['b'], 'ride-2.gpx')
    Object.defineProperty(input.element, 'files', {
      value: [fileA, fileB],
      configurable: true,
    })

    await input.trigger('change')
    await flushPromises()

    expect(order).toEqual(['ride-1.fit', 'ride-2.gpx'])
    expect(useToasts().toasts.value[0]).toMatchObject({
      kind: 'success',
      message: i18n.global.t('home.upload.batchSuccess', { count: 2 }),
    })
  })

  it('summarizes partial batch failures when some files fail to import', async () => {
    uploadMutateAsync.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('bad file'))

    const wrapper = mountHome()
    const input = wrapper.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', {
      value: [new File(['a'], 'ok.fit'), new File(['b'], 'bad.gpx')],
      configurable: true,
    })

    await input.trigger('change')
    await flushPromises()

    expect(useToasts().toasts.value[0]).toMatchObject({
      kind: 'warning',
      message: i18n.global.t('home.upload.batchPartial', {
        succeeded: 1,
        total: 2,
        failed: 1,
      }),
    })
  })

  it('shows the drag overlay while dragging files and uploads dropped files', async () => {
    uploadMutateAsync.mockResolvedValue(undefined)
    const wrapper = mountHome()

    expect(wrapper.find('[data-testid="home-drop-overlay"]').exists()).toBe(false)

    await wrapper.trigger('dragenter', { dataTransfer: { types: ['Files'] } })
    expect(wrapper.find('[data-testid="home-drop-overlay"]').exists()).toBe(true)

    const dropped = [new File(['a'], 'drop-1.fit'), new File(['b'], 'drop-2.tcx')]
    await wrapper.trigger('drop', {
      dataTransfer: { types: ['Files'], files: dropped },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="home-drop-overlay"]').exists()).toBe(false)
    expect(uploadMutateAsync).toHaveBeenCalledTimes(2)
    expect(uploadMutateAsync).toHaveBeenNthCalledWith(1, dropped[0])
    expect(uploadMutateAsync).toHaveBeenNthCalledWith(2, dropped[1])
  })
})
