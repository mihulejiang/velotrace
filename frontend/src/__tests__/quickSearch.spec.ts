import { createPinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { DOMWrapper, flushPromises, mount, shallowMount } from '@vue/test-utils'
import { computed, defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from '@/App.vue'
import TypePicker from '@/components/ui/select/TypePicker.vue'
import SearchView from '@/features/search/views/SearchView.vue'
import { useSearchStore } from '@/features/search/stores/search'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useRouteQueryReplacement } from '@/composables/useRouteQuery'
import AppBottomNav from '@/components/layout/AppBottomNav.vue'
import { useSearch } from '@/features/search/composables/useSearch'
import { useAuthStore } from '@/features/auth/stores/auth'
import i18n from '@/i18n'
import { searchActivitiesByName } from '@/features/activities/services/activities'

vi.mock('konsta/vue', () => ({ kProvider: { template: '<slot />' } }))
vi.mock('@/features/config/composables/useAppConfig', () => ({
  useAppConfig: () => ({ configError: false }),
}))
vi.mock('@/features/activities/services/activities', () => ({
  searchActivitiesByName: vi.fn<typeof searchActivitiesByName>(async () => []),
}))

function setup() {
  const pinia = createPinia()
  const auth = useAuthStore(pinia)
  auth.isAuthenticated = true
  auth.sessionId = 'first'
  const plugins = [
    pinia,
    i18n,
    [VueQueryPlugin, { queryClient: new QueryClient() }] as [
      typeof VueQueryPlugin,
      { queryClient: QueryClient },
    ],
  ]
  const start = () =>
    mount(defineComponent({ setup: useSearch, render: () => h('div') }), { global: { plugins } })
  return { auth, plugins, start }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('type picker', () => {
  it('preserves a linked map filter while choices load and resets to an empty string', async () => {
    const picker = mount(TypePicker, {
      attachTo: document.body,
      props: {
        compact: true,
        label: 'Type',
        allLabel: 'All',
        modelValue: 'ride',
        options: [],
        optionLabel: (value: string) => value.toUpperCase(),
      },
    })
    try {
      const trigger = picker.get('[aria-haspopup="menu"]')
      expect(trigger.text()).toBe('RIDE')
      await picker.setProps({ options: ['ride'] })
      await trigger.trigger('keydown', { key: 'Enter' })
      await flushPromises()
      const list = new DOMWrapper(document.body).get('[role="menu"]')
      expect(list.find('style').exists()).toBe(false)
      expect(list.get('[aria-checked="true"]').text()).toBe('RIDE')
      await list.get('[role="menuitemradio"]').trigger('keydown', { key: 'Enter' })
      await flushPromises()
      expect(picker.emitted('update:modelValue')).toEqual([['']])
    } finally {
      picker.unmount()
    }
  })
})

describe('quick search', () => {
  it('selects a ride or gear type in one menu and keeps each scope independent', async () => {
    const { plugins } = setup()
    const view = mount(SearchView, { attachTo: document.body, global: { plugins } })
    const store = useSearchStore()
    const picker = () => view.get('button[aria-haspopup="menu"]')
    async function choose(label: string) {
      await picker().trigger('keydown', { key: 'Enter' })
      await flushPromises()
      const list = new DOMWrapper(document.body).get('[role="menu"]')
      expect(list.get('[aria-checked="true"]').text()).toBe(picker().text())
      const choice = list.findAll('[role="menuitemradio"]').find((item) => item.text() === label)
      expect(choice).toBeDefined()
      await choice!.trigger('keydown', { key: 'Enter' })
      await flushPromises()
      expect(picker().attributes('aria-expanded')).toBe('false')
      expect(picker().text()).toBe(label)
    }
    try {
      const { t } = i18n.global
      expect(picker().attributes('aria-label')).toBe(t('search.filters.activityType'))
      await choose(t('activities.types.mtbRide'))
      expect(store.activityCategory).toBe('mtb_ride')
      store.scope = 'gears'
      await flushPromises()
      expect(picker().attributes('aria-label')).toBe(t('search.filters.gearType'))
      await choose(t('gears.types.bicycle'))
      expect(store.gearTypeFilter).toBe('bike')
      store.scope = 'activities'
      await flushPromises()
      expect(picker().text()).toBe(t('activities.types.mtbRide'))
      await choose(t('search.filters.all'))
      expect(store.activityCategory).toBe('all')
      expect(store.gearTypeFilter).toBe('bike')
    } finally {
      view.unmount()
    }
  })

  it('keeps terms and independent filters across tabs and remounts, clearing on sign-out', async () => {
    const { auth, start } = setup()
    const first = start()
    expect(first.vm.scope).toBe('activities')
    first.vm.searchTerm = '范崎路'
    first.vm.activityCategory = 'mtb_ride'
    first.vm.scope = 'gears'
    await flushPromises()
    first.vm.gearTypeFilter = 'bike'
    first.vm.scope = 'activities'
    await flushPromises()
    first.unmount()
    const back = start()
    expect(back.vm.debouncedSearch).toBe('范崎路')
    expect(back.vm.activityCategory).toBe('mtb_ride')
    expect(back.vm.gearTypeFilter).toBe('bike')
    expect(searchActivitiesByName).toHaveBeenCalledExactlyOnceWith(
      '范崎路',
      expect.any(AbortSignal),
      'mtb_ride',
    )
    back.unmount()
    auth.isAuthenticated = false
    auth.sessionId = null
    const next = start()
    expect(next.vm.searchTerm).toBe('')
    expect(next.vm.activityCategory).toBe('all')
    expect(next.vm.gearTypeFilter).toBe('all')
    next.unmount()
  })

  it('removes stale results immediately on edits and cancels pending work on clear', async () => {
    vi.useFakeTimers()
    const { start } = setup()
    const view = start()
    view.vm.scope = 'activities'
    view.vm.searchTerm = '山'
    await vi.advanceTimersByTimeAsync(500)
    expect(view.vm.isSearching).toBe(true)
    view.vm.searchTerm = '山路'
    await view.vm.$nextTick()
    expect(view.vm.isSearching).toBe(false)
    view.vm.clearSearch()
    await vi.advanceTimersByTimeAsync(500)
    expect(view.vm.isSearching).toBe(false)
    expect(view.vm.debouncedSearch).toBe('')
    view.unmount()
  })

  it('offers a visible close button when opened from a direct search URL', async () => {
    const { plugins } = setup()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/home', name: 'home', component: { render: () => null } }],
    })
    await router.push('/home?quickSearch=1')
    const app = shallowMount(App, {
      global: {
        plugins: [...plugins, router],
        renderStubDefaultSlot: true,
        stubs: { SearchView: true },
      },
    })
    try {
      await flushPromises()
      expect(app.getComponent(DialogContent).props('showClose')).toBe(true)
      app.getComponent(Dialog).vm.$emit('update:open', false)
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe('/home')
    } finally {
      app.unmount()
    }
  })

  it('accepts the first mouse click at startup, preserving the current map on a repeat click', async () => {
    const { plugins } = setup()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: ['home', 'heatmap', 'summary', 'training', 'menu', 'search'].map((name) => ({
        name,
        path: '/' + name,
        component: { render: () => null },
      })),
    })
    await router.push('/home')
    const nav = mount(AppBottomNav, { global: { plugins: [...plugins, router] } })
    vi.spyOn(performance, 'now').mockReturnValue(20)
    await nav.get('a[href*="heatmap"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/heatmap?mode=lines3d')
    await router.push('/heatmap?mode=elevation&ride=one')
    await nav.get('a[aria-current="page"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/heatmap?mode=elevation&ride=one')
    await nav.get('a[href*="quickSearch"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      mode: 'elevation',
      ride: 'one',
      quickSearch: '1',
    })
    const underlyingPage = mount(
      defineComponent({
        setup() {
          useRouteQueryReplacement(computed(() => ({ mode: 'elevation', ride: 'one' })))
          return () => h('section')
        },
      }),
      { global: { plugins: [router] } },
    )
    await flushPromises()
    expect(router.currentRoute.value.query.quickSearch).toBe('1')
    underlyingPage.unmount()
    nav.unmount()
  })
})
