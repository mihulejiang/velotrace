import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { LocationQuery } from 'vue-router'
import type { ActivityStream } from '@/features/activities/types'
import { SHARE_RADIUS_KEY } from '@/features/activities/utils/sharePrivacy'
import { useShareRide } from '@/composables/useShareRide'
import { makeActivity, NO_PRIVACY } from './fixtures/activity'

const route: { query: LocationQuery } = { query: {} }
vi.mock('vue-router', () => ({ useRoute: () => route }))
const user = ref({ id: 'owner' })
vi.mock('@/features/auth/composables/useCurrentUser', () => ({
  useCurrentUser: () => ({ data: user }),
}))
beforeEach(() => {
  localStorage.removeItem(SHARE_RADIUS_KEY)
  sessionStorage.clear()
  user.value = { id: 'owner' }
})
const times = Array.from({ length: 11 }, (_, i) => 1714546800 + i * 10)
const streams: ActivityStream[] = [
  {
    id: 'g',
    streamType: 'map',
    hrZones: null,
    waypoints: times.map((time, i) => ({ lat: 31 + i * 0.001, lon: 121, time })),
  },
  {
    id: 'p',
    streamType: 'power',
    hrZones: null,
    waypoints: times.map((time, i) => ({ power: i === 0 ? 800 : 150, time })),
  },
  {
    id: 'v',
    streamType: 'speed',
    hrZones: null,
    waypoints: times.map((time) => ({ vel: 6, time })),
  },
  {
    id: 'e',
    streamType: 'elevation',
    hrZones: null,
    waypoints: times.map((time, i) => ({ ele: 10 * i, time })),
  },
]
function create(query: LocationQuery = {}, hidden = false) {
  route.query = query
  const ride = ref(
    makeActivity({ distance: 1000, maxPower: 800, privacy: { ...NO_PRIVACY, hidePower: hidden } }),
  )
  const data = useShareRide(ride, ref(streams), ref(ride.value.id))
  return { ...data, ride }
}
describe('shared activity snapshot', () => {
  it('keeps the original scope and redacts without changing source data', () => {
    const { privacy, track, activity, ride, scopeKey } = create()
    expect(scopeKey.value).toBe(ride.value.id)
    privacy.hidePower = true
    privacy.hideStartTime = true
    expect(track.value[0]?.power).toBeNull()
    expect(activity.value?.maxPower).toBeNull()
    expect(activity.value?.name).toBe('')
    expect(track.value.every((p) => p.timestampMs == null)).toBe(true)
    expect(ride.value.maxPower).toBe(800)
    expect(scopeKey.value).not.toBe(ride.value.id)
  })
  it('uses the actual segment clock even when the recording started before GPS lock', () => {
    const { ride, activity, privacy } = create({ fromM: '200', toM: '700' })
    ride.value.startTime = new Date((times[0]! - 90) * 1000).toISOString()
    expect(activity.value?.startTime).toBe(new Date(times[2]! * 1000).toISOString())
    privacy.hideStartTime = true
    expect(activity.value?.startTime).toBeNull()
  })

  it('keeps the strictest location mask visible when device preferences cannot be read', () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Disabled', 'SecurityError')
    })
    try {
      const { privacy, activity, track } = create()
      expect(privacy.minimum.radius).toBe(1000)
      expect(privacy.minimum.radiusUnavailable).toBe(true)
      expect(activity.value?.privacy.hideLocation).toBe(true)
      expect(track.value).toEqual([])
    } finally {
      read.mockRestore()
    }
  })

  it('keeps masking across editors if the tab cannot write to storage', async () => {
    const selection = { fromM: '100', toM: '900' }
    const editor = create(selection)
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    try {
      editor.privacy.hidePower = true
      await nextTick()
      const poster = create(selection)
      expect(poster.privacy.hidePower).toBe(true)
      expect(poster.activity.value?.maxPower).toBeNull()
      expect(create().privacy.hidePower).toBe(false)
    } finally {
      save.mockRestore()
    }
    editor.privacy.hidePower = false
    await nextTick()
    expect(create(selection).privacy.hidePower).toBe(false)
  })

  it('computes selected samples with their own clocks and stats', () => {
    const { activity, track, isSegment, invalidRange } = create({ fromM: '200', toM: '700' })
    expect(isSegment.value).toBe(true)
    expect(invalidRange.value).toBe(false)
    expect(activity.value?.distance).toBeCloseTo(500)
    expect(activity.value?.elevationGain).toBe(50)
    expect(activity.value?.totalTimerTime).toBeNull()
    expect(activity.value?.totalElapsedTime).toBe(50)
    expect(activity.value?.maxPower).toBe(150)
    expect(activity.value?.calories).toBeNull()
    expect(track.value[0]?.timeS).toBe(0)
    expect(track.value.at(-1)?.timeS).toBe(50)
    expect(track.value[0]?.distanceM).toBe(0)
  })
  it.each<LocationQuery>([
    { fromM: '1' },
    { fromM: '1', toM: '9000' },
    { fromM: 'x', toM: '8' },
    { fromM: '500', toM: '100' },
    { fromM: '1', toM: '2' },
  ])('never silently substitutes a whole ride for %o', (query) => {
    const { invalidRange, track, activity } = create(query)
    expect(invalidRange.value).toBe(true)
    expect(track.value).toEqual([])
    expect(activity.value?.distance).toBe(0)
  })
  it('protects original endpoints and prevents revealing hidden fields by selecting a range', () => {
    localStorage.setItem(SHARE_RADIUS_KEY, '200')
    const { activity, track, privacy } = create({ fromM: '0', toM: '700' }, true)
    expect(privacy.minimum.radius).toBe(200)
    privacy.radius = 0
    privacy.hidePower = false
    expect(activity.value?.city).toBeNull()
    expect(activity.value?.maxPower).toBeNull()
    expect(track.value[0]!.lat).toBeGreaterThan(31.001)
    expect(track.value[0]).toMatchObject({ index: 0, originalIndex: 2 })
    expect(track.value.at(-1)?.originalIndex).toBe(7)
    expect(track.value.every((p) => p.power === null)).toBe(true)
    localStorage.removeItem(SHARE_RADIUS_KEY)
  })
})

it('keeps hidden GPS-derived speed out of the track and isolates hidden maps', () => {
  const { privacy, track, ride, scopeKey } = create()
  expect(track.value[0]?.speedKmh).toBeCloseTo(21.6)
  privacy.hideSpeed = true
  expect(track.value.every((p) => p.speedKmh === null)).toBe(true)
  const key = scopeKey.value
  ride.value.privacy.hideMap = true
  expect(scopeKey.value).not.toEqual(key)
  expect(track.value).toEqual([])
})

it('offers local controls without letting the original restrictions be relaxed', async () => {
  const { mount } = await import('@vue/test-utils')
  const { default: Controls } = await import('@/components/SharePrivacyControls.vue')
  const { default: i18n } = await import('@/i18n')
  const { privacy } = create({}, true)
  const editor = mount(Controls, {
    props: { privacy, isSegment: true, invalidRange: false },
    global: { plugins: [i18n] },
  })
  expect(editor.get('[data-hide=hidePower] input').attributes('disabled')).toBeDefined()
  await editor.get('[data-hide=hideHr] input').setValue(true)
  expect(privacy.hideHr).toBe(true)
  await editor.get('select').setValue('500')
  expect(privacy.radius).toBe(500)
  expect(editor.get('[data-hide=hideLocation] input').attributes('disabled')).toBeDefined()
  await editor.setProps({ invalidRange: true })
  expect(editor.find('[role=alert]').exists()).toBe(true)
})

it('keeps the exact chart bounds when a hidden sensor was sampled between fixes', () => {
  route.query = { fromM: '50', toM: '150' }
  const a = ref(makeActivity({ distance: 1000 }))
  const { privacy, track, activity } = useShareRide(
    a,
    ref([
      streams[0]!,
      {
        id: 'p',
        streamType: 'power',
        hrZones: null,
        waypoints: [
          { time: times[0]! + 5, power: 211 },
          { time: times[1]! + 5, power: 222 },
        ],
      },
    ]),
    ref(a.value.id),
  )
  expect(activity.value?.distance).toBeCloseTo(100)
  privacy.hidePower = true
  expect(activity.value?.distance).toBeCloseTo(100)
  expect(activity.value?.totalElapsedTime).toBeCloseTo(10)
  expect(activity.value?.maxPower).toBeNull()
  expect(track.value.every((p) => p.power === null)).toBe(true)
})

it('does not add stopped time at a duplicate distance', () => {
  route.query = { fromM: '100', toM: '200', fromIndex: '2' }
  const a = ref(makeActivity({ distance: 200 }))
  const gps: ActivityStream = {
    id: 'g',
    streamType: 'map',
    hrZones: null,
    waypoints: [0, 10, 300, 310].map((time, i) => ({
      time: times[0]! + time,
      lat: 31 + [0, 1, 1, 2][i]! * 0.001,
      lon: 121,
    })),
  }
  const { activity } = useShareRide(a, ref([gps]), ref(a.value.id))
  expect(activity.value?.totalElapsedTime).toBe(10)
})

it('does not borrow whole-ride timing without timestamps', () => {
  route.query = { fromM: '100', toM: '200' }
  const a = ref(makeActivity({ distance: 1000 }))
  const { activity } = useShareRide(
    a,
    ref([
      { ...streams[0]!, waypoints: streams[0]!.waypoints.map(({ lat, lon }) => ({ lat, lon })) },
    ]),
    ref(a.value.id),
  )
  expect(activity.value?.distance).toBeCloseTo(100)
  expect(activity.value?.startTime).toBeNull()
  expect(activity.value?.totalElapsedTime).toBeNull()
  expect(activity.value?.totalTimerTime).toBeNull()
})

it('shares temporary masking only within the same account, activity and range', async () => {
  const selection = { fromM: '200', toM: '700' }
  const editor = create(selection)
  editor.privacy.hideHr = true
  editor.privacy.radius = 200
  await import('vue').then((v) => v.nextTick())
  expect(create(selection).privacy.hideHr).toBe(true)
  expect(create(selection).privacy.radius).toBe(200)
  expect(create().privacy.hideHr).toBe(false)
  user.value = { id: 'other' }
  expect(create(selection).privacy.hideHr).toBe(false)
})
