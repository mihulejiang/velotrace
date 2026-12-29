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
import { fetchJob, JobTimeoutError } from '@/services/jobStatus'
import { uploadActivityFile } from '@/features/upload/services/upload'
import { useActivityImport } from '@/features/upload/stores/activityImport'
import { bulkImportFromArchive } from '@/features/import/services/import'
import { takePendingProfileBackup } from '@/features/profile/composables/useDataTransfer'
import { type ActivityIngestionJob } from '@/features/upload/types'
import { buildTestZip } from '@/local/__tests__/buildTestZip'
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
const uploadMutateAsync = vi.mocked(uploadActivityFile)
const importArchive = vi.mocked(bulkImportFromArchive)

function job(overrides: Partial<ActivityIngestionJob> = {}): ActivityIngestionJob {
  return {
    id: activityUuid(12),
    kind: 'activity_upload',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    status: 'succeeded',
    activity_ids: [],
    import_receipt: { created_count: 1, duplicate_count: 0, failed_files: [] },
    ...overrides,
  }
}

function archive(name: string, paths: string[]): File {
  return new File([buildTestZip(paths.map((path) => ({ name: path, data: path })))], name, {
    type: 'application/zip',
  })
}

vi.mock('vue-router', () => ({
  RouterLink: { template: '<a href="#" @click.prevent><slot /></a>' },
  useRouter: () => ({
    push,
    resolve: ({ name, params }: { name: string; params: { id: string } }) => ({
      fullPath: '/activity/' + params.id + (name === 'activity-create' ? '/create' : ''),
    }),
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

vi.mock('@/features/upload/services/upload', async (original) => ({
  ...(await original<typeof import('@/features/upload/services/upload')>()),
  uploadActivityFile: vi.fn<typeof uploadActivityFile>(),
}))
vi.mock('@/features/import/services/import', () => ({
  bulkImportFromArchive: vi.fn<typeof bulkImportFromArchive>(),
}))
vi.mock('@/services/jobStatus', async (original) => ({
  ...(await original<typeof import('@/services/jobStatus')>()),
  fetchJob: vi.fn<typeof fetchJob>(),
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
    vi.unstubAllEnvs()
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

  it('restores the period and creator link focus on return from the studio', async () => {
    const pinia = createPinia()
    const id = activityUuid(1)
    history.replaceState({ current: '/', position: 3 }, '')
    feed.value = [makeActivitySummary({ id, userId: viewer.value })]
    const wrapper = mountHome(pinia)
    await wrapper.get('.period').trigger('click')
    await wrapper.get('[data-home-create]').trigger('click', { metaKey: true })
    expect(history.state.feedToken).toBeUndefined()
    await wrapper.get('[data-home-create]').trigger('click')
    wrapper.unmount()
    history.replaceState({ ...history.state, forward: '/activity/' + id + '/create' }, '')
    const back = mountHome(pinia)
    expect(back.get('.period').text()).toBe('month')
    await new Promise(requestAnimationFrame)
    expect(document.activeElement).toBe(back.get('[data-home-create]').element)
    back.unmount()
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
    uploadMutateAsync.mockReset().mockResolvedValue(job())
    importArchive.mockReset().mockResolvedValue(job({ kind: 'activity_bulk_import' }))
    vi.mocked(fetchJob).mockReset()
    push.mockClear()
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

  it('keeps a single visible import action as the empty feed starts, fails and fills', async () => {
    let finish!: (result: ActivityIngestionJob) => void
    uploadMutateAsync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const wrapper = mountHome()
    const input = wrapper.get('input[type=file]')
    const pick = vi.spyOn(input.element as HTMLInputElement, 'click')
    const emptyButton = '[data-slot=empty-state] button'
    expect(wrapper.find('header button').exists()).toBe(false)
    expect(wrapper.get(emptyButton).text()).toBe(i18n.global.t('home.addActivity'))
    await wrapper.get(emptyButton).trigger('click')
    expect(pick).toHaveBeenCalledTimes(1)
    await wrapper.trigger('drop', { dataTransfer: { files: [new File(['a'], 'broken.fit')] } })
    await flushPromises()
    expect(wrapper.get(emptyButton).attributes('disabled')).toBeDefined()
    expect(wrapper.find('header button').exists()).toBe(false)
    await wrapper.trigger('dragenter', { dataTransfer: { types: ['Files'] } })
    expect(wrapper.find('[data-testid=home-drop-overlay]').exists()).toBe(false)
    finish(job({ status: 'failed', error_code: 'invalid_file' }))
    await flushPromises()
    expect(wrapper.get(emptyButton).attributes('disabled')).toBeUndefined()
    expect(wrapper.get('details').text()).toContain('broken.fit')
    feed.value = [makeActivitySummary()]
    await flushPromises()
    expect(wrapper.find(emptyButton).exists()).toBe(false)
    expect(wrapper.get('header button').text()).toBe(i18n.global.t('home.addActivity'))
    expect(wrapper.get('header button').html()).not.toContain('max-sm:sr-only')
    await wrapper.get('header button').trigger('click')
    expect(pick).toHaveBeenCalledTimes(2)
  })

  it('enables multi-file selection on the upload input and uploads selected files sequentially', async () => {
    const order: string[] = []
    uploadMutateAsync.mockImplementation(async (file) => {
      order.push(file.name)
      return job()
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
    uploadMutateAsync
      .mockResolvedValueOnce(job())
      .mockResolvedValueOnce(job({ status: 'failed', error_code: 'invalid_file' }))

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

  it('declines local-only backups in server mode without staging or posting them', async () => {
    const wrapper = mountHome()
    const upload = vi.spyOn(useActivityImport(), 'uploadFiles')
    const mobile = archive('mobile.zip', ['velotrace-local-backup.json'])
    await wrapper.trigger('drop', { dataTransfer: { files: [mobile] } })
    // Finish ZIP detection before the next test changes the runtime mode.
    await upload.mock.results[0]!.value
    expect(wrapper.text()).toContain(i18n.global.t('home.upload.mobileBackup'))
    expect(push).not.toHaveBeenCalled()
    expect(takePendingProfileBackup()).toBeUndefined()
    expect(importArchive).not.toHaveBeenCalled()
    expect(uploadMutateAsync).not.toHaveBeenCalled()
  })

  it('routes GZ, ZIP, a wrapped Strava export and both kinds of backups through one mobile picker', async () => {
    vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
    const wrapper = mountHome()
    const upload = vi.spyOn(useActivityImport(), 'uploadFiles')
    const input = wrapper.get('input[type=file]')
    expect(input.attributes('accept')).toContain('.zip')
    const gzip = new File(['a'], 'ride.fit.gz')
    const generic = archive('ordinary.zip', ['tracks/ride.gpx'])
    const strava = archive('activities.zip', [
      'export/activities.csv',
      'export/activities/ride.fit',
    ])
    const mobile = archive('mobile.zip', ['velotrace-local-backup.json'])
    const server = archive('desktop.zip', ['data/activities_1.json'])
    Object.defineProperty(input.element, 'files', {
      value: [gzip, generic, mobile, strava, server],
    })
    await input.trigger('change')
    await upload.mock.results[0]!.value
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith({ name: 'settings-profile', query: { tab: 'privacy' } })
    expect(takePendingProfileBackup()).toBe(mobile)
    expect(takePendingProfileBackup()).toBe(server)
    expect(uploadMutateAsync).toHaveBeenCalledTimes(1)
    expect(uploadMutateAsync.mock.calls[0]![0]).toBe(gzip)
    expect(importArchive.mock.calls.map(([file, source]) => [file.name, source])).toEqual([
      ['ordinary.zip', 'generic'],
      ['activities.zip', 'strava'],
    ])
  })

  it('lists only failures and retries only failed standalone or generic ZIP entries', async () => {
    const wrapper = mountHome()
    const failed = new File(['a'], 'failed.tcx')
    const generic = archive('ordinary.zip', ['ok.fit', 'nested/failed.fit'])
    const strava = archive('strava.zip', ['activities.csv', 'activities/failed.gpx'])
    uploadMutateAsync.mockResolvedValueOnce(job({ status: 'failed', error_code: 'invalid_file' }))
    for (const name of ['nested/failed.fit', 'activities/failed.gpx']) {
      importArchive.mockResolvedValueOnce(
        job({
          kind: 'activity_bulk_import',
          files_failed: 1,
          import_receipt: {
            created_count: 1,
            duplicate_count: 1,
            failed_files: [{ name, error_code: 'no_activities_found' }],
          },
        }),
      )
    }
    await wrapper.trigger('drop', { dataTransfer: { files: [failed, generic, strava] } })
    await vi.waitFor(() => expect(wrapper.findAll('details li')).toHaveLength(3))
    expect(wrapper.get('details').text()).not.toContain('ok.fit')
    expect(wrapper.get('details').text()).toContain('nested/failed.fit')
    expect(wrapper.findAll('details li')[1]!.text()).toContain(
      i18n.global.t('home.upload.failed.no_activities_found'),
    )
    expect(wrapper.get('details').text()).toContain('activities/failed.gpx')
    await wrapper.get('details button').trigger('click')
    await vi.waitFor(() => expect(uploadMutateAsync).toHaveBeenCalledTimes(3))
    expect(uploadMutateAsync.mock.calls.map(([file]) => file.name)).toEqual([
      'failed.tcx',
      'failed.tcx',
      'failed.fit',
    ])
    expect(importArchive).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('details li')).toHaveLength(1)
    expect(wrapper.get('details').text()).toContain('activities/failed.gpx')
  })

  it('does not turn a failed archive member into a new bulk import on retry', async () => {
    const wrapper = mountHome()
    const data = buildTestZip([{ name: 'other.fit', data: 'ride' }])
    const archive = new File([buildTestZip([{ name: 'broken.fit', data }])], 'ordinary.zip')
    importArchive.mockResolvedValueOnce(
      job({
        kind: 'activity_bulk_import',
        files_failed: 1,
        import_receipt: {
          created_count: 0,
          duplicate_count: 0,
          failed_files: [{ name: 'broken.fit', error_code: 'invalid_file' }],
        },
      }),
    )
    await wrapper.trigger('drop', { dataTransfer: { files: [archive] } })
    await vi.waitFor(() => expect(wrapper.findAll('details button')).toHaveLength(2))
    await wrapper.get('details button').trigger('click')
    await vi.waitFor(() => expect(wrapper.findAll('details button')).toHaveLength(1))
    expect(importArchive).toHaveBeenCalledTimes(1)
    expect(uploadMutateAsync).not.toHaveBeenCalled()
    expect(wrapper.get('details').text()).toContain('ordinary.zip / broken.fit')
  })

  it('keeps following the same accepted job after a timeout and reports a duplicate', async () => {
    vi.useFakeTimers()
    try {
      const pending = job({ status: 'queued', import_receipt: null })
      uploadMutateAsync.mockResolvedValueOnce(pending)
      vi.mocked(fetchJob)
        .mockRejectedValueOnce(new JobTimeoutError())
        .mockResolvedValueOnce(
          job({
            import_receipt: { created_count: 0, duplicate_count: 1, failed_files: [] },
          }),
        )
      const wrapper = mountHome()
      await wrapper.trigger('drop', { dataTransfer: { files: [new File(['a'], 'again.fit')] } })
      await vi.advanceTimersByTimeAsync(25)
      expect(fetchJob).toHaveBeenCalledTimes(1)
      expect(wrapper.find('details').exists()).toBe(false)
      expect(useToasts().toasts.value).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(3500)
      expect(vi.mocked(fetchJob).mock.calls.map(([id]) => id)).toEqual([pending.id, pending.id])
      expect(uploadMutateAsync).toHaveBeenCalledTimes(1)
      expect(useToasts().toasts.value[0]?.message).toContain(
        i18n.global.t('home.upload.duplicates', { count: 1 }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not offer another submission when the original POST outcome is unknown', async () => {
    uploadMutateAsync.mockRejectedValueOnce(new TypeError('connection lost'))
    const wrapper = mountHome()
    await wrapper.trigger('drop', { dataTransfer: { files: [new File(['a'], 'unknown.fit')] } })
    await flushPromises()
    expect(wrapper.find('details').exists()).toBe(false)
    expect(wrapper.text()).toContain(i18n.global.t('home.upload.unconfirmed', { count: 1 }))
  })

  it('continues an archive after navigation and counts unnamed failures on an older job', async () => {
    const pinia = createPinia()
    const client = new QueryClient()
    const pending = job({
      status: 'running',
      kind: 'activity_bulk_import',
      files_total: 3,
      files_done: 1,
      files_failed: 1,
      import_receipt: null,
    })
    importArchive.mockResolvedValueOnce(pending)
    let finish!: (result: ActivityIngestionJob) => void
    vi.mocked(fetchJob).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const wrapper = mountHome(pinia, client)
    const zip = archive('ordinary.zip', ['one.fit', 'broken.gpx', 'three.fit'])
    await wrapper.trigger('drop', { dataTransfer: { files: [zip] } })
    await vi.waitFor(() => expect(fetchJob).toHaveBeenCalledTimes(1))
    wrapper.unmount()
    const back = mountHome(pinia, client)
    expect(back.text()).toContain(
      i18n.global.t('home.upload.uploadingBatch', { done: 2, total: 3 }),
    )
    finish({ ...pending, status: 'succeeded', files_done: 2 })
    await vi.waitFor(() => expect(back.find('details').exists()).toBe(true))
    expect(back.get('details').text()).toContain(i18n.global.t('home.upload.unnamed', { count: 1 }))
    expect(back.findAll('details button')).toHaveLength(1)
    expect(importArchive).toHaveBeenCalledTimes(1)
  })

  it('keeps a previous owner’s late upload response out of the new queue', async () => {
    let late!: (result: ActivityIngestionJob) => void
    let current!: (result: ActivityIngestionJob) => void
    uploadMutateAsync
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            late = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            current = resolve
          }),
      )
    const wrapper = mountHome()
    try {
      await wrapper.trigger('drop', {
        dataTransfer: { files: [new File(['a'], 'old.fit'), new File(['b'], 'skip.fit')] },
      })
      await flushPromises()
      viewer.value = userUuid(9)
      await wrapper.trigger('drop', { dataTransfer: { files: [new File(['c'], 'new.fit')] } })
      await flushPromises()
      late(job({ status: 'running' }))
      await flushPromises()
      expect(fetchJob).not.toHaveBeenCalled()
      current(job({ id: activityUuid(13) }))
      await flushPromises()
      expect(uploadMutateAsync.mock.calls.map(([file]) => file.name)).toEqual([
        'old.fit',
        'new.fit',
      ])
      expect(useToasts().toasts.value).toHaveLength(1)
    } finally {
      viewer.value = userUuid(7)
    }
  })

  it('shows the drag overlay while dragging files and uploads dropped files', async () => {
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
    expect(uploadMutateAsync).toHaveBeenNthCalledWith(
      1,
      dropped[0],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
    expect(uploadMutateAsync).toHaveBeenNthCalledWith(
      2,
      dropped[1],
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
  })
})

it('features ride milestones and a creation action only once, separating fresh imports from the dated feed', async () => {
  const { pinActivities, unpinActivity } =
    await import('@/features/upload/composables/usePinnedActivities')
  const imported = makeActivitySummary({
    id: activityUuid(81),
    userId: viewer.value,
    activityType: 'ride',
    distance: 100000,
    startTime: '2024-02-03T12:00:00Z',
  })
  feed.value = [
    imported,
    { ...imported, id: activityUuid(82), startTime: '2024-01-03T12:00:00Z' },
    makeActivitySummary({ id: activityUuid(83), startTime: '2024-05-03T12:00:00Z' }),
  ]
  pinActivities(feed.value.slice(0, 2))
  try {
    const home = mountHome()
    await flushPromises()
    expect(home.findAll('[data-home-create]')).toHaveLength(1)
    expect(home.get('[data-milestone]').text()).toContain(i18n.global.t('home.creation.century'))
    expect(home.get('home-month-divider-stub').attributes('month')).toBe('2024-05')
    expect(home.text()).toContain(i18n.global.t('home.creation.imported', { n: 2 }))
  } finally {
    for (const ride of feed.value) unpinActivity(ride.id)
  }
})
