import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import type uPlot from 'uplot'

import { nextTick } from 'vue'
import i18n, { loadLocaleMessages } from '@/i18n'
import HeatmapProfile from '@/features/heatmap/components/HeatmapProfile.vue'
import ActivityElevationProfile from '@/features/activities/components/ActivityElevationProfile.vue'
import ActivitySegmentStrip from '@/features/activities/components/ActivitySegmentStrip.vue'
import {
  useTrackChart,
  type TrackChartOptions,
} from '@/features/activities/composables/useTrackChart'
import { computeSegmentStats } from '@/features/activities/utils/trackSegment'
import { buildAlignedTrack } from '@/features/activities/utils/trackTelemetry'
import { elevationRamp } from '@/utils/rideRibbon/heatColor'

vi.mock('@/features/activities/composables/useTrackChart', () => ({
  useTrackChart: vi.fn<(opts: TrackChartOptions) => void>(),
}))
const telemetry = buildAlignedTrack([
  {
    id: 'm',
    streamType: 'map',
    hrZones: null,
    waypoints: [0, 1, 2, 3].map((i) => ({ lat: 40, lon: 116 + i * 0.001 })),
  },
  {
    id: 'e',
    streamType: 'elevation',
    hrZones: null,
    waypoints: [10, 10, 25, 16].map((ele) => ({ ele })),
  },
])
it('uses a continuous elevation gradient in overview and keeps measured grades in analysis', async () => {
  const wrapper = mount(ActivityElevationProfile, {
    props: { telemetry, units: 'metric', selection: null, activeIndex: null, byGrade: false },
  })
  const hooks = vi.mocked(useTrackChart).mock.calls[0]![0]
  const addColorStop = vi.fn<(offset: number, color: string) => void>()
  const gradient = vi.fn<(...positions: number[]) => { addColorStop: typeof addColorStop }>(() => ({
    addColorStop,
  }))
  const plot = {
    bbox: { left: 10, width: 400, height: 100, top: 0 },
    valToPos: (v: number) => 100 - v,
    ctx: { createLinearGradient: gradient },
  } as unknown as uPlot
  const draw = () => {
    const { fill } = hooks.series()
    if (typeof fill !== 'function') throw new Error('expected profile fill')
    fill(plot, 1)
  }
  draw()
  expect(gradient).toHaveBeenCalledWith(0, 90, 0, 75)
  expect(addColorStop.mock.calls.map(([at, color]) => [at, color.slice(0, 7)])).toEqual(
    elevationRamp.map((color, i) => [i / (elevationRamp.length - 1), color]),
  )
  await wrapper.setProps({ byGrade: true })
  draw()
  expect(gradient).toHaveBeenLastCalledWith(10, 0, 410, 0)
  expect(hooks.data()[1]).toEqual([10, 10, 25, 16])
  wrapper.unmount()
})
it('keeps the distance axis and short selections in the same units without rounding to zero', async () => {
  const points = telemetry.map((p, i) => ({ ...p, distanceM: [0, 4, 6, 1609.344][i]! }))
  const wrapper = mount(ActivityElevationProfile, {
    props: {
      telemetry: points,
      units: 'imperial',
      selection: null,
      activeIndex: null,
      byGrade: true,
    },
  })
  const hooks = vi.mocked(useTrackChart).mock.lastCall![0]
  const strip = mount(ActivitySegmentStrip, {
    props: { stats: computeSegmentStats(points, 0, 1), units: 'metric' },
    global: { plugins: [i18n] },
  })
  expect(strip.text()).toContain('0.004 km')
  expect(strip.text()).not.toContain('-0 m')
  await strip.setProps({ units: 'imperial' })
  expect(strip.text()).toContain('0.002 mi')
  expect(hooks.data()[0].at(-1)).toBeCloseTo(1, 8)
  strip.unmount()
  wrapper.unmount()
})

it('shows selection metrics together with a clear action', async () => {
  const stats = computeSegmentStats(telemetry, 0, 3)
  const wrapper = mount(ActivitySegmentStrip, {
    props: { stats, units: 'metric' },
    global: { plugins: [i18n] },
  })
  expect(wrapper.get('dl').text()).toContain('+15 m')
  expect(wrapper.get('dl').text()).toContain('-9 m')
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('clear')).toHaveLength(1)
  wrapper.unmount()
})

it('reveals newly expanded results above mobile navigation without jumping back from later charts', async () => {
  const wrapper = mount(ActivitySegmentStrip, {
    props: { stats: null, units: 'metric' },
    global: { plugins: [i18n] },
  })
  const reveal = vi.fn<() => void>()
  const element = wrapper.element as HTMLElement
  element.scrollIntoView = reveal
  const position = vi.spyOn(element, 'getBoundingClientRect')
  position.mockReturnValue(new DOMRect(10, window.innerHeight - 60, 300, 120))
  await wrapper.setProps({ stats: computeSegmentStats(telemetry, 0, 3) })
  await wrapper.setProps({ stats: null })
  position.mockReturnValue(new DOMRect(10, -140, 300, 120))
  await wrapper.setProps({ stats: computeSegmentStats(telemetry, 1, 3) })
  expect(reveal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ block: 'nearest' }))
  wrapper.unmount()
})

it('switches profile and segment units in place without changing the measurements', async () => {
  await loadLocaleMessages('zh-Hans')
  const stats = { ...computeSegmentStats(telemetry, 0, 3)!, avgHr: 128, avgSpeedKmh: 22.2 }
  const strip = mount(ActivitySegmentStrip, {
    props: { stats, units: 'metric' },
    global: { plugins: [i18n] },
  })
  const profile = mount(HeatmapProfile, {
    props: { hint: '', reading: '', paths: [], distanceM: 1500, heat: false, position: null },
    global: { plugins: [i18n] },
  })
  try {
    expect(strip.text()).toContain('22.2 km/h')
    expect(profile.text()).toContain('1.5 km')
    i18n.global.locale.value = 'zh-Hans'
    await nextTick()
    expect(strip.text()).toContain('22.2 公里/小时')
    expect(strip.text()).toContain('128 次/分')
    expect(profile.text()).toContain('1.5 公里')
    await strip.setProps({ stats: null, units: 'imperial', cursor: telemetry[0]! })
    expect(strip.text()).toContain('0.00 英里')
  } finally {
    i18n.global.locale.value = 'en'
    strip.unmount()
    profile.unmount()
  }
})

it('pairs every cursor value with a label without horizontal scrolling on phones', () => {
  const cursor = { ...telemetry[0]!, distanceM: 125000, elevationM: 1270, gradePct: -3.5 }
  const strip = mount(ActivitySegmentStrip, {
    props: { stats: null, cursor, units: 'metric' },
    global: { plugins: [i18n] },
  })
  expect(strip.findAll('dt').map((n) => n.text())).toEqual([
    i18n.global.t('activities.metrics.distance'),
    i18n.global.t('activities.streams.elevation'),
    i18n.global.t('activities.map3d.color.grade'),
  ])
  expect(strip.findAll('dd').map((n) => n.text())).toEqual(['125.00 km', '1,270 m', '-3.5%'])
  expect(strip.get('dl').classes()).toContain('flex-wrap')
  strip.unmount()
})

it('does not label a nearly flat segment as negative zero', async () => {
  const stats = { ...computeSegmentStats(telemetry, 0, 3)!, avgGradePct: -0.028 }
  const wrapper = mount(ActivitySegmentStrip, {
    props: { stats, units: 'metric' },
    global: { plugins: [i18n] },
  })
  expect(wrapper.get('dl').text()).toContain('0.0%')
  expect(wrapper.get('dl').text()).not.toContain('-0.0%')
  await wrapper.setProps({ stats: null, cursor: { ...telemetry[0]!, gradePct: 0.002 } })
  expect(wrapper.text()).not.toContain('+0.0%')
  wrapper.unmount()
})
