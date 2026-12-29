import { mount, RouterLinkStub } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { LocationQuery } from 'vue-router'
import i18n from '@/i18n'
import ActivityCreateView from '@/features/activities/views/ActivityCreateView.vue'
import { makeActivity, NO_PRIVACY } from './fixtures/activity'
import type { ActivityStream } from '@/features/activities/types'

const source = ref(makeActivity({ activityType: 'ride', distance: 1000, elevationGain: 1200 }))
const query: LocationQuery = { fromM: '0', toM: '500' }
const gps: ActivityStream = {
  streamType: 'map',
  id: 'gps',
  hrZones: null,
  waypoints: Array.from({ length: 11 }, (_, i) => ({
    lat: 31 + i * 0.001,
    lon: 121,
    time: 1714546800 + i * 10,
  })),
}
const elevation: ActivityStream = {
  id: 'alt',
  streamType: 'elevation',
  hrZones: null,
  waypoints: gps.waypoints.map(({ time }, i) => ({
    time,
    ele: [100, 90, 100, 130, 175, 190, 210, 226, 220, 185, 183][i],
  })),
}
const back = vi.fn<() => void>()
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: source.value.id }, query }),
  useRouter: () => ({ back, resolve: (to: string) => ({ href: '#' + to }) }),
  RouterLink: RouterLinkStub,
}))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: ref({ id: source.value.userId }) }),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useActivityQuery: () => ({ data: source, isLoading: ref(false), isError: ref(false) }),
  useActivityStreamsQuery: () => ({
    data: ref([gps, elevation]),
    isLoading: ref(false),
    isError: ref(false),
  }),
  useDisplayUnits: () => ref('metric'),
}))
const view = () =>
  mount(ActivityCreateView, { global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub } } })
afterEach(() => {
  source.value.privacy = { ...NO_PRIVACY }
  query.fromM = '0'
  query.toM = '500'
})
it('keeps selection when opening the film, carousel and poster, without jumping to a full comparison', () => {
  const editor = view()
  expect(editor.get('.ride-print').text()).toContain('0.00–0.50 km')
  const links = editor.findAllComponents(RouterLinkStub).map((link) => link.props('to'))
  for (const name of ['activity-film', 'activity-poster', 'activity-share-set']) {
    expect(links).toContainEqual(
      expect.objectContaining({ name, query: expect.objectContaining({ fromM: '0', toM: '500' }) }),
    )
  }
  expect(editor.find('svg path[data-track]').exists()).toBe(true)
  expect(links).not.toContainEqual(expect.objectContaining({ name: 'activity-compare' }))
})
it('does not offer a misleading link on a broken selection', () => {
  query.toM = '20000'
  const editor = view()
  expect(editor.find('[role=alert]').exists()).toBe(true)
  expect(editor.find('[data-creation]').exists()).toBe(false)
})
it('keeps photo and data templates accessible for GPS-less rides without route actions', () => {
  delete query.fromM
  delete query.toM
  source.value.privacy.hideMap = true
  const editor = view()
  expect(editor.get('[data-creation=set]').text()).not.toContain('route')
  expect(editor.find('[data-creation=magazine]').exists()).toBe(true)
  expect(editor.find('[data-creation=film]').exists()).toBe(false)
  expect(editor.find('[data-creation=route]').exists()).toBe(false)
})

it('suggests a real climb inside the ride and withdraws it if elevation is hidden', async () => {
  delete query.fromM
  delete query.toM
  const wrapper = view()
  const link = wrapper
    .findAllComponents(RouterLinkStub)
    .find((l) => l.attributes('data-pick-climb') !== undefined)
  expect(link).toBeDefined()
  const to = link!.props('to') as { name: string; query: LocationQuery }
  expect(to.name).toBe('activity-create')
  expect(Number(to.query.fromM)).toBeCloseTo(100)
  expect(Number(to.query.toM)).toBeCloseTo(700)
  await wrapper.get('[data-hide=hideElevation] input').setValue(true)
  expect(wrapper.find('[data-pick-climb]').exists()).toBe(false)
  expect(wrapper.find('[data-creation=climb]').exists()).toBe(false)
  expect(wrapper.find('[data-creation=compare]').exists()).toBe(false)
  sessionStorage.clear()
})

it('can start a climb immediately after a pause at the same mileage', () => {
  delete query.fromM
  delete query.toM
  const old = gps.waypoints[1]!.lat
  try {
    gps.waypoints[1]!.lat = gps.waypoints[0]!.lat
    const wrapper = view()
    const link = wrapper
      .findAllComponents(RouterLinkStub)
      .find((l) => l.attributes('data-pick-climb') !== undefined)
    expect(link?.props('to')).toMatchObject({ query: { fromM: '0', fromIndex: '1' } })
    wrapper.unmount()
  } finally {
    gps.waypoints[1]!.lat = old
  }
})

it('returns from a home shortcut without adding an activity detour', () => {
  const state = history.state
  try {
    delete query.fromM
    delete query.toM
    history.replaceState({ back: '/' }, '')
    const wrapper = view()
    const link = wrapper.findComponent(RouterLinkStub)
    expect(link.props('to')).toEqual({ name: 'home' })
    expect(link.attributes('replace')).toBeDefined()
  } finally {
    history.replaceState(state, '')
  }
})

it('pops the matching activity history entry and respects new-tab clicks', async () => {
  const state = history.state
  const path = '/activity/' + source.value.id + '?fromM=0&toM=500'
  try {
    history.replaceState({ back: path }, '')
    const wrapper = view()
    const link = wrapper.get('header a')
    link.element.setAttribute('href', '#' + path)
    await link.trigger('click', { metaKey: true })
    expect(back).not.toHaveBeenCalled()
    await link.trigger('click')
    expect(back).toHaveBeenCalledOnce()
    history.replaceState({ back: '/' }, '')
    await link.trigger('click')
    expect(back).toHaveBeenCalledOnce()
  } finally {
    history.replaceState(state, '')
  }
})

it('previews the selected ride in the template picker and removes sensitive visuals when masked', async () => {
  const wrapper = view()
  expect(wrapper.get('[data-creation=magazine] [data-design]').text()).toContain('0.50')
  expect(wrapper.get('[data-creation=route] [data-design] path').attributes('d')).toContain('M')
  expect(wrapper.get('[data-creation=climb] [data-design]').text()).toContain('100')
  expect(wrapper.get('[data-creation=film] [data-design]').text()).toContain('15')
  await wrapper.get('[data-hide=hideElevation] input').setValue(true)
  expect(wrapper.find('[data-creation=climb]').exists()).toBe(false)
  expect(wrapper.find('[data-creation=summit]').exists()).toBe(false)
  sessionStorage.clear()
})
