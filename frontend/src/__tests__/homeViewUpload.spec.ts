import { computed, ref } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import i18n from '@/i18n'
import { useToasts } from '@/composables/useToasts'
import HomeView from '@/features/home/views/HomeView.vue'
import HomeActivityCard from '@/features/home/components/HomeActivityCard.vue'
import type { ActivitySummary } from '@/features/activities/types'
import { fetchRoutePreview } from '@/features/heatmap/services/heatmap'
import { queryKeys } from '@/services/queryKeys'
import { activityUuid, makeActivitySummary, userUuid } from './fixtures/activity'

enableAutoUnmount(afterEach)

const feed = ref<ActivitySummary[]>([])
const previousPage = ref<ActivitySummary[]>([])
const hasNextPage = ref(false)
const fetchNextPage = vi.fn<() => Promise<void>>()
const viewer = ref(userUuid(7))
const routePoints: [number, number][] = [
  [0, 0],
  [1, 1],
]
const push = vi.fn<(route: unknown) => Promise<void>>()
const uploadMutateAsync = vi.fn<(file: File) => Promise<void>>()

vi.mock('vue-router', () => ({
  RouterLink: { template: '<a href="#" @click.prevent><slot /></a>' },
  useRouter: () => ({
    push,
    resolve: ({ params }: { params: { id: string } }) => ({ fullPath: '/activity/' + params.id }),
  }),
}))

vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({
    data: computed(() => ({
      id: viewer.value,
      units: 'metric',
      firstDayOfWeek: 'monday',
      isStravaLinked: false,
      isGarminConnectLinked: false,
    })),
  }),
}))

vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useDisplayUnits: () => computed(() => 'metric' as const),
  useActivityOwnerQuery: () => ({ data: ref(null) }),
}))

vi.mock('@/features/heatmap/services/heatmap', () => ({
  fetchRoutePreview: vi.fn<typeof fetchRoutePreview>(),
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
    data: computed(() => ({
      pages: [
        ...(previousPage.value.length ? [{ items: previousPage.value }] : []),
        { items: feed.value },
      ],
    })),
    isPending: ref(false),
    isError: ref(false),
    hasNextPage,
    isFetching: ref(false),
    isFetchingNextPage: ref(false),
    fetchNextPage,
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

function mountHome(pinia = createPinia(), queryClient = new QueryClient()) {
  return mount(HomeView, {
    attachTo: document.body,
    global: {
      plugins: [i18n, pinia, [VueQueryPlugin, { queryClient }]],
      stubs: {
        HomePeriodCard: {
          props: ['period'],
          template: `<button class="period" @click="$emit('update:period', 'month')">{{ period }}</button>`,
        },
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
    previousPage.value = []
    hasNextPage.value = false
    fetchNextPage.mockClear()
    vi.mocked(fetchRoutePreview).mockClear().mockResolvedValue(routePoints)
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
  afterEach(() => {
    vi.unstubAllGlobals()
    history.replaceState(null, '')
    viewer.value = userUuid(7)
  })

  it('only records a same-tab primary ride click', async () => {
    feed.value = [makeActivitySummary()]
    const wrapper = mountHome()
    const card = wrapper.getComponent(HomeActivityCard)
    const link = card.get('a')
    for (const modifier of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
      await link.trigger('click', { [modifier]: true })
    }
    await link.trigger('click', { button: 1 })
    expect(card.emitted('openRide')).toBeUndefined()
    await link.trigger('click')
    expect(card.emitted('openRide')).toHaveLength(1)
    wrapper.unmount()
  })

  it('fetches previews only for approaching owner cards and shows cached routes immediately', async () => {
    const enter = new Map<Element, () => void>()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        private target?: Element
        constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(target: Element) {
          this.target = target
          enter.set(target, () => this.callback([{ isIntersecting: true }]))
        }
        disconnect() {
          if (this.target) enter.delete(this.target)
        }
      },
    )
    const client = new QueryClient()
    client.setQueryData(queryKeys.activities.routePreview(activityUuid(1)), routePoints)
    client.setQueryData(queryKeys.activities.routePreview(activityUuid(4)), routePoints)
    feed.value = [
      makeActivitySummary(),
      makeActivitySummary({ id: activityUuid(2) }),
      makeActivitySummary({ id: activityUuid(3) }),
      makeActivitySummary({ id: activityUuid(4), userId: userUuid(8) }),
    ]
    const wrapper = mountHome(createPinia(), client)
    await flushPromises()
    const cards = wrapper.findAll('article')
    expect(cards[0]!.find('activity-route-preview-stub').exists()).toBe(true)
    expect(cards[3]!.find('activity-route-preview-stub').exists()).toBe(false)
    expect(fetchRoutePreview).not.toHaveBeenCalled()
    const approaching = cards[1]!.get('.ride-overview').element
    enter.get(approaching)!()
    await flushPromises()
    expect(enter.has(approaching)).toBe(false)
    expect(fetchRoutePreview).toHaveBeenCalledExactlyOnceWith(activityUuid(2), expect.anything())
    expect(cards[1]!.find('activity-route-preview-stub').exists()).toBe(true)
    expect(enter.has(cards[2]!.get('.ride-overview').element)).toBe(true)
    expect(enter.has(cards[3]!.get('.ride-overview').element)).toBe(false)
    wrapper.unmount()
    expect(enter.size).toBe(0)
  })

  it('waits for the browser to capture the card before navigating even with a warm cache', async () => {
    const id = activityUuid(22)
    feed.value = [makeActivitySummary({ id, userId: viewer.value })]
    const client = new QueryClient()
    client.setQueryData(queryKeys.activities.routePreview(id), routePoints)
    const wrapper = mountHome(createPinia(), client)
    const original = document.startViewTransition
    let navigate: (() => Promise<void>) | undefined
    document.startViewTransition = ((callback: () => Promise<void>) => {
      navigate = callback
      return { finished: Promise.resolve() }
    }) as typeof document.startViewTransition
    try {
      await wrapper.get('[data-ride-link]').trigger('click')
      expect(push).not.toHaveBeenCalled()
      expect(navigate).toBeDefined()
      await navigate!()
      expect(push).toHaveBeenCalledWith({
        name: 'activity',
        params: { id },
        state: { rideCard: { id, owner: viewer.value } },
      })
    } finally {
      document.startViewTransition = original
      push.mockClear()
    }
  })

  it('returns to the same card, open report and period only for the original user and history entry', async () => {
    const pinia = createPinia()
    const original = { current: '/', position: 2, back: '/summary' }
    history.replaceState(original, '')
    const description = '【训练分析】\n**骑行**\n【训练分析结束】'
    feed.value = [
      makeActivitySummary({ description }),
      makeActivitySummary({ id: activityUuid(2), description }),
    ]
    const wrapper = mountHome(pinia)
    await wrapper.get('.period').trigger('click')
    await wrapper.get('article button[aria-expanded]').trigger('click')
    const second = wrapper.findAll('article')[1]!
    await second.get('button[aria-expanded]').trigger('click')
    await second.get('button[aria-expanded]').trigger('click')
    vi.spyOn(second.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 140, 320, 230))
    await second.get('a').trigger('click')
    wrapper.unmount()
    const state = { ...history.state, forward: '/activity/' + activityUuid(2) }
    history.replaceState(state, '')
    expect(state).toMatchObject(original)
    const scrollBy = vi.fn<(x: number, y: number) => void>()
    vi.stubGlobal('scrollBy', scrollBy)
    const back = mountHome(pinia)
    const target = back.findAll('article')[1]!
    vi.spyOn(target.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 205, 320, 230))
    expect(back.get('.period').text()).toBe('month')
    expect(back.get('article button[aria-expanded]').attributes('aria-expanded')).toBe('true')
    expect(target.get('button[aria-expanded]').attributes('aria-expanded')).toBe('false')
    await new Promise(requestAnimationFrame)
    expect(scrollBy).toHaveBeenCalledWith(0, 65)
    expect(document.activeElement).toBe(target.get('a').element)
    back.unmount()
    viewer.value = userUuid(9)
    const other = mountHome(pinia)
    expect(other.get('.period').text()).toBe('week')
    expect(other.get('article button[aria-expanded]').attributes('aria-expanded')).toBe('false')
    other.unmount()
    viewer.value = userUuid(7)
    history.replaceState({ ...state, forward: '/summary' }, '')
    const unrelated = mountHome(pinia)
    expect(unrelated.get('.period').text()).toBe('week')
    unrelated.unmount()
    history.replaceState(original, '')
    const fresh = mountHome(pinia)
    expect(fresh.get('.period').text()).toBe('week')
    expect(fresh.get('article button[aria-expanded]').attributes('aria-expanded')).toBe('false')
    fresh.unmount()
  })

  it.each([false, true])(
    'recovers evicted pages until the ride renders, interrupted=%s',
    async (interrupted) => {
      const pinia = createPinia()
      const first = makeActivitySummary()
      const second = makeActivitySummary({ id: activityUuid(2) })
      history.replaceState({ current: '/', position: 3 }, '')
      previousPage.value = [first]
      feed.value = [second]
      const wrapper = mountHome(pinia)
      await wrapper.findAll('article')[1]!.get('a').trigger('click')
      wrapper.unmount()

      history.replaceState({ ...history.state, forward: '/activity/' + second.id }, '')
      previousPage.value = []
      feed.value = [first]
      hasNextPage.value = true
      const back = mountHome(pinia)
      await back.vm.$nextTick()
      expect(fetchNextPage).toHaveBeenCalledOnce()
      if (interrupted) await back.trigger('wheel')
      previousPage.value = [first]
      feed.value = [second]
      hasNextPage.value = false
      await back.vm.$nextTick()
      await new Promise(requestAnimationFrame)
      const link = back.findAll('article')[1]!.get('a')
      expect(document.activeElement === link.element).toBe(!interrupted)
      expect(fetchNextPage).toHaveBeenCalledOnce()
      back.unmount()
    },
  )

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

  it('features only the first ride and keeps the list accessible alongside upload', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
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
    await flushPromises()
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
