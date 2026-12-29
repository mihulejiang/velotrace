import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import i18n from '@/i18n'
import ActivityMetricTrack from '@/features/activities/components/ActivityMetricTrack.vue'
import ActivityTrackAnalysis from '@/features/activities/components/ActivityTrackAnalysis.vue'
import type { ActivityStream } from '@/features/activities/types'
import {
  buildAlignedTrack,
  buildChartTrack,
  summarizeTrackMetrics,
} from '@/features/activities/utils/trackTelemetry'

vi.mock('@/features/activities/composables/useTrackChart', () => ({
  useTrackChart: vi.fn<() => void>(),
}))

describe('linked metric tracks', () => {
  it('distinguishes the recorded maximum from the raw speed trace and exposes a distance axis without elevation', async () => {
    const streams: ActivityStream[] = [
      {
        id: 'm',
        streamType: 'map',
        hrZones: null,
        waypoints: [0, 1, 2].map((time) => ({ lat: 0, lon: 10 + time / 111195, time })),
      },
      {
        id: 's',
        streamType: 'speed',
        hrZones: null,
        waypoints: [6, 12, 7].map((vel, time) => ({ time, vel })),
      },
    ]
    const telemetry = buildAlignedTrack(streams)
    const recorded = {
      maxSpeed: 10,
      averagePower: null,
      averageSpeed: 8,
      averageCadence: null,
      averageHr: null,
    }
    const wrapper = mount(ActivityTrackAnalysis, {
      props: {
        summary: summarizeTrackMetrics(telemetry, streams, null, recorded),
        telemetry,
        units: 'metric',
        activeIndex: null,
        selection: null,
      },
      global: { plugins: [i18n] },
    })
    expect(wrapper.getComponent(ActivityMetricTrack).props('showXAxis')).toBe(true)
    expect(wrapper.text()).toContain(i18n.global.t('activities.track.recordedMax'))
    expect(wrapper.text()).toContain('36.0')
    expect(wrapper.text()).toContain('43.2')
    const selection = [0, 1] as const
    await wrapper.setProps({
      selection,
      summary: summarizeTrackMetrics(telemetry, streams, selection, recorded),
    })
    expect(wrapper.text()).not.toContain(i18n.global.t('activities.track.recordedMax'))
    expect(wrapper.text()).not.toContain('36.0')
    expect(wrapper.text()).toContain('43.2')
    await wrapper.setProps({
      units: 'imperial',
      telemetry: telemetry.map((p, index) => ({ ...p, distanceM: index * 1609.344 })),
    })
    const track = wrapper.getComponent(ActivityMetricTrack)
    expect(track.props('distance')[1]).toBeCloseTo(1, 8)
    expect(track.props('maximum')).toBeCloseTo(43.2 / 1.609344, 8)
    wrapper.unmount()
  })

  it('renders the measured trace, whole and selected peaks, and a cursor between GPS fixes', async () => {
    const streams: ActivityStream[] = [
      {
        id: 'm',
        streamType: 'map',
        hrZones: null,
        waypoints: [0, 40, 80, 120].map((time) => ({ lat: 0, lon: 10 + time / 111195, time })),
      },
      {
        id: 'p',
        streamType: 'power',
        hrZones: null,
        waypoints: [
          { time: 15, power: 100 },
          { time: 16, power: 400 },
          { time: 20, power: 0 },
        ],
      },
    ]
    const { points, gpsIndices } = buildChartTrack(buildAlignedTrack(streams), streams)
    const power = mount(ActivityTrackAnalysis, {
      props: {
        summary: summarizeTrackMetrics(points, streams, null),
        telemetry: points,
        units: 'metric',
        activeIndex: null,
        selection: null,
      },
      global: { plugins: [i18n] },
    })
    const metric = power.getComponent(ActivityMetricTrack)
    expect(metric.text()).toContain('400 W')
    const peak = points.findIndex((p) => p.timeS === 16)
    expect(metric.props('values')[peak]).toBe(400)
    expect(metric.props('distance')[peak]).toBeCloseTo(0.016, 5)
    const from = points.findIndex((p) => p.timeS === 20)
    const readings = metric.props('values')
    const selected = [from, gpsIndices[1]!] as const
    await power.setProps({
      selection: selected,
      summary: summarizeTrackMetrics(points, streams, selected),
    })
    expect(metric.props('values')).toBe(readings)
    expect(metric.text()).toContain('0 W')
    expect(metric.text()).not.toContain('400')
    await power.setProps({ activeIndex: peak })
    expect(metric.text()).toContain('400 W')
    expect(metric.text()).toContain(i18n.global.t('activities.track.max'))
    expect(metric.text()).toContain('0 W')
    await power.setProps({ telemetry: buildAlignedTrack([streams[0]!]), activeIndex: null })
    expect(power.findComponent(ActivityMetricTrack).exists()).toBe(false)
  })
})
