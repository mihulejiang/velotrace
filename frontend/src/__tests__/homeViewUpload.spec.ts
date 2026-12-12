import { computed, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import i18n from '@/i18n'
import { useToasts } from '@/composables/useToasts'
import HomeView from '@/features/home/views/HomeView.vue'
import HomeActivityCard from '@/features/home/components/HomeActivityCard.vue'
import type { ActivitySummary } from '@/features/activities/types'
import { activityUuid, makeActivitySummary, userUuid } from './fixtures/activity'

const feed = ref<ActivitySummary[]>([])
const uploadMutateAsync = vi.fn<(file: File) => Promise<void>>()

vi.mock('vue-router', () => ({
  RouterLink: { template: '<a><slot /></a>' },
}))

vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({
    data: ref({
      id: userUuid(7),
      units: 'metric',
      firstDayOfWeek: 'monday',
      isStravaLinked: false,
      isGarminConnectLinked: false,
    }),
  }),
}))

vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useDisplayUnits: () => computed(() => 'metric' as const),
  useActivityOwnerQuery: () => ({ data: ref(null) }),
}))

vi.mock('@/features/heatmap/composables/useHeatmapQuery', () => ({
  useRoutePreviewQuery: () => ({
    data: ref([
      [0, 0],
      [1, 1],
    ]),
  }),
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
    data: computed(() => ({ pages: [{ items: feed.value }] })),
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
        HomePeriodCard: { template: '<div />' },
        UserGoalResults: { template: '<div />' },
        ActivityRoutePreview: true,
        ActivityGallery: true,
        ActivityActionsMenu: true,
        HomeActivityCardSkeleton: { template: '<div />' },
        HomeMonthDivider: true,
      },
    },
  })
}

describe('HomeView ride feed and upload', () => {
  let resize: (height: number) => void
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: (entries: { contentRect: { height: number } }[]) => void) {
          resize = (height) => callback([{ contentRect: { height } }])
        }
        observe() {}
        disconnect() {}
      },
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('expands a clipped note and removes the toggle when it fits', async () => {
    feed.value = [makeActivitySummary({ description: 'A note on the climb' })]
    const wrapper = mountHome()
    const card = wrapper.get('article')
    resize(100)
    await wrapper.vm.$nextTick()
    const button = card.get('button[aria-expanded="false"]')
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('true')
    await button.trigger('click')
    resize(40)
    await wrapper.vm.$nextTick()
    expect(card.find('button[aria-expanded]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('folds imported training reports while preserving the complete formatted note and links', async () => {
    feed.value = [
      makeActivitySummary({
        description:
          '【WANATE 训练分析】\n**骑行** 6 小时\n\n[来源](https://example.org)\n【WANATE 训练分析结束】',
      }),
    ]
    const wrapper = mountHome()
    const card = wrapper.get('article')
    const toggle = card.get('button[aria-expanded="false"]')
    expect(toggle.text()).toContain('WANATE 训练分析')
    expect(card.find('.markdown-content').exists()).toBe(false)
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(card.get('.markdown-content strong').text()).toBe('骑行')
    expect(card.get('.markdown-content a').attributes('rel')).toContain('noopener')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    wrapper.unmount()
  })

  it('keeps short personal notes readable and asks for a feed gallery only on the card', () => {
    feed.value = [makeActivitySummary({ description: '晴天 **出发**' })]
    const wrapper = mountHome()
    const card = wrapper.get('article')
    expect(card.get('.markdown-content strong').text()).toBe('出发')
    expect(card.find('button[aria-expanded]').exists()).toBe(false)
    expect(card.get('activity-gallery-stub').attributes('feed')).toBeDefined()
    wrapper.unmount()
  })

  beforeEach(() => {
    feed.value = []
    uploadMutateAsync.mockReset()
    const { toasts, dismiss } = useToasts()
    for (const toast of toasts.value) {
      dismiss(toast.id)
    }
  })

  it('features only the first ride and keeps the list accessible alongside upload', () => {
    feed.value = [
      makeActivitySummary({ name: 'Latest', activityType: 'ride' }),
      makeActivitySummary({
        name: 'Earlier',
        activityType: 'ride',
        id: activityUuid(2),
        startTime: '2024-04-20T07:00:00Z',
      }),
    ]
    const wrapper = mountHome()
    const cards = wrapper.findAllComponents(HomeActivityCard)
    expect(cards.map((card) => card.props('featured'))).toEqual([true, false])
    expect(cards[0]!.get('a').text()).toBe('Latest')
    expect(cards[0]!.get('a').classes()).not.toContain('truncate')
    expect(cards[0]!.find('activity-actions-menu-stub').exists()).toBe(true)
    expect(cards[0]!.find('activity-route-preview-stub').exists()).toBe(true)
    expect(wrapper.get('home-month-divider-stub').attributes('month')).toBe('2024-04')
    expect(wrapper.get('header a').text()).toContain(i18n.global.t('home.header.list'))
    expect(wrapper.findAll('h1')).toHaveLength(1)
    expect(wrapper.findAll('header button')).toHaveLength(1)
    wrapper.unmount()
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
