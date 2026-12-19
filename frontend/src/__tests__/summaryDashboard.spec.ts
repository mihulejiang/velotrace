import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'

import i18n, { loadLocaleMessages } from '@/i18n'
import SummaryAnalyticsCharts from '@/features/summary/components/SummaryAnalyticsCharts.vue'
import SummaryFocusPanel from '@/features/summary/components/SummaryFocusPanel.vue'
import { rideBests } from '@/features/summary/utils/dashboard'
import SummaryHero from '@/features/summary/components/SummaryHero.vue'
import SummaryPeriodStats from '@/features/summary/components/SummaryPeriodStats.vue'
import SummaryRideHighlights from '@/features/summary/components/SummaryRideHighlights.vue'
import SummaryTrendPanel from '@/features/summary/components/SummaryTrendPanel.vue'
import { localStartMinute, rideStamp } from '@/features/summary/utils/dashboard'
import { activityUuid, makeActivitySummary } from './fixtures/activity'

const { chartCreated } = vi.hoisted(() => ({ chartCreated: vi.fn<(config: unknown) => void>() }))

vi.mock('chart.js', () => ({
  Chart: class {
    static register = vi.fn<() => void>()
    destroy = vi.fn<() => void>()
    constructor(_canvas: HTMLCanvasElement, config: unknown) {
      chartCreated(config)
    }
  },
  registerables: [],
}))
vi.mock('@/lib/chartTheme', () => ({
  DEFAULT_CHART_PALETTE: ['teal', 'blue'],
  installChartTheme: vi.fn<() => void>(),
}))

const global = { plugins: [i18n], stubs: { RouterLink: RouterLinkStub } }
const totals = {
  totalDistance: 12500,
  totalDuration: 3600,
  totalElevationGain: 125,
  totalCalories: 300,
  activityCount: 1,
}
const first = { ...totals, bucket: 0 }
const second = { ...totals, totalDistance: 22500, bucket: 1 }
const empty = {
  bucket: 1,
  activityCount: 0,
  totalDistance: 0,
  totalDuration: 0,
  totalElevationGain: 0,
  totalCalories: 0,
}

afterEach(() => {
  i18n.global.locale.value = 'en'
  chartCreated.mockClear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('summary dashboard', () => {
  it('shows fixed-offset ride stamps and the start dial across New Year', () => {
    const east = makeActivitySummary({ startTime: '2026-12-31T19:00:00Z', timezone: 'UTC+05:30' })
    const west = makeActivitySummary({
      id: activityUuid(2),
      startTime: '2027-01-01T02:00:00Z',
      timezone: 'UTC-03:30',
    })
    expect(localStartMinute(east.startTime, east.timezone)).toBe(30)
    expect(localStartMinute(west.startTime, west.timezone)).toBe(22 * 60 + 30)
    expect(rideStamp(east.startTime, east.timezone)).toBe('01/01 00:30')
    expect(rideStamp(west.startTime, west.timezone)).toBe('12/31 22:30')
    const highlights = mount(SummaryRideHighlights, {
      props: {
        activities: [east, west],
        leaders: [east, west],
        records: rideBests([east, west]),
        units: 'metric',
      },
      global,
    })
    expect(highlights.text()).toContain('01/01 00:30')
    expect(highlights.text()).toContain(i18n.global.t('summary.dash.clock.title'))
  })

  it('distinguishes missing duration from zero speed in the selected bucket', async () => {
    const view = mount(SummaryFocusPanel, {
      global,
      props: {
        rows: [empty],
        year: 2026,
        units: 'metric',
        focus: 0,
        viewType: 'month',
        totalDistance: 0,
      },
    })
    const speed = () => view.get('dl > div:last-child dd').text()
    expect(speed()).toBe('—')
    await view.setProps({ rows: [{ ...first, totalDistance: 0 }] })
    expect(speed()).toContain('0.0')
  })

  it('shows just the localized headings and the current totals immediately on a period change', async () => {
    await loadLocaleMessages('zh-Hans')
    i18n.global.locale.value = 'zh-Hans'
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    )
    const wrapper = mount(SummaryHero, {
      props: {
        totals: { ...totals, activityCount: 2 },
        viewType: 'week',
        previous: null,
        fastestSpeed: 8,
        units: 'metric',
        elapsedDays: 7,
      },
      global,
    })
    expect(wrapper.text()).not.toContain('Distance')
    expect(wrapper.text()).toContain('12.50')
    expect(wrapper.text()).not.toContain('全马')
    expect(wrapper.get('dl > div:last-child dd:last-child').text()).toContain('28.8 公里/小时')
    expect(wrapper.get('dl > div:last-child dd:last-child').classes()).toContain('break-keep')
    await wrapper.setProps({ totals: { ...totals, activityCount: 1 } })
    expect(wrapper.text()).not.toContain('单次平均')
    await wrapper.setProps({ totals: second, previous: totals })
    expect(wrapper.text()).toContain('22.50')
    expect(wrapper.text()).toContain('+80%')
    expect(wrapper.text()).toContain(i18n.global.t('summary.kpi.vs.week'))
  })

  it('keeps a one-ride week useful and groups rides by their recording day across month boundaries', async () => {
    await loadLocaleMessages('zh-Hans')
    i18n.global.locale.value = 'zh-Hans'
    const ride = makeActivitySummary({
      activityType: 'ride',
      timezone: 'Asia/Shanghai',
      startTime: '2026-11-30T18:00:00Z',
      distance: 20000,
      elevationGain: 300,
      averagePower: 140,
      maxPower: 610,
    })
    const wrapper = mount(SummaryPeriodStats, {
      props: { activities: [ride], start: '2026-11-30', end: '2026-12-06', units: 'metric' },
      global,
    })
    expect(wrapper.text()).toContain('骑行 1 天')
    expect(wrapper.text()).toContain('平均踏频')
    expect(wrapper.text()).toContain('峰值 610 W')
    expect(wrapper.text()).toContain('15.0')
    expect(wrapper.text()).toContain('米/公里')
    const dates = () => wrapper.get('input[type="range"]')
    expect(dates().attributes('max')).toBe('6')
    expect(dates().attributes('aria-valuetext')).toContain('12月1日')
    expect(dates().attributes('aria-valuetext')).toContain('20.00 公里')
    vi.spyOn(dates().element, 'getBoundingClientRect').mockReturnValue(new DOMRect(60, 0, 280, 48))
    await dates().trigger('pointermove', { pointerType: 'mouse', clientX: 339 })
    expect(dates().attributes('aria-valuetext')).toContain('12月6日')
    expect(wrapper.emitted('pick')).toBeUndefined()
    await dates().trigger('click')
    expect(wrapper.emitted('pick')).toEqual([['2026-12-06']])
    await dates().setValue('1')
    await dates().trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('pick')).toEqual([['2026-12-06'], ['2026-12-01']])
    await dates().setValue('0')
    expect(dates().attributes('aria-valuetext')).toContain('11月30日')
    expect(dates().attributes('aria-valuetext')).toContain('无活动记录')
    // Chromium on touch screens sends pointerup without a click for a native slider.
    await dates().trigger('pointerup', { pointerType: 'touch', button: 0 })
    await dates().trigger('click', { detail: 1 })
    expect(wrapper.emitted('pick')).toEqual([['2026-12-06'], ['2026-12-01'], ['2026-11-30']])
    await wrapper.setProps({
      start: '2026-12-01',
      end: '2026-12-31',
      units: 'imperial',
      activities: [ride, { ...ride, id: activityUuid(2), startTime: '2026-12-01T09:00:00Z' }],
    })
    expect(wrapper.text()).toContain('骑行 1 天')
    expect(dates().attributes('max')).toBe('30')
    expect(dates().attributes('aria-valuetext')).toContain('24.85 英里')
    await wrapper.setProps({ selection: { startDate: '2026-12-01', endDate: '2026-12-06' } })
    expect(wrapper.text()).toContain('12/1')
    expect(wrapper.text()).toContain('12/6')
    expect(wrapper.text()).toContain('24.85 英里')
    expect(wrapper.text()).toContain('79.2')
    expect(wrapper.text()).toContain('英尺/英里')
  })

  it.each([
    { timezone: null, startTime: '2026-12-01T01:00:00Z' },
    { timezone: 'UTC+05:30', startTime: '2026-11-30T19:00:00Z' },
  ])('uses the summary day for timezone $timezone across the month boundary', (ride) => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    const wrapper = mount(SummaryPeriodStats, {
      props: {
        activities: [makeActivitySummary({ ...ride, distance: 15000 })],
        start: '2026-12-01',
        end: '2026-12-31',
        units: 'metric',
      },
      global,
    })
    expect(wrapper.get('input[type="range"]').attributes('aria-valuetext')).toBe('Dec 1 · 15.00 km')
  })

  it('weights sensor averages by recorded time, discloses partial data and skips absent metrics', async () => {
    const first = makeActivitySummary({
      activityType: 'ride',
      totalTimerTime: 600,
      averageHr: 120,
      averagePower: 186,
      averageCadence: null,
      elevationGain: null,
    })
    const second = {
      ...first,
      id: activityUuid(2),
      averageHr: 160,
      totalTimerTime: 1800,
      averagePower: null,
    }
    const wrapper = mount(SummaryPeriodStats, {
      props: {
        activities: [first, second],
        start: '2024-05-01',
        end: '2024-05-31',
        units: 'metric',
      },
      global,
    })
    expect(wrapper.text()).toContain('150')
    expect(wrapper.text()).toContain('186')
    expect(wrapper.text()).toContain('1/2 rides')
    expect(wrapper.text()).not.toContain('Avg cadence')
    expect(wrapper.text()).not.toContain('Climb density')
    await wrapper.setProps({ activities: [{ ...first, startTime: null, totalTimerTime: 0 }] })
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Avg power')
    expect(wrapper.text()).not.toContain('Avg heart rate')
    await wrapper.setProps({ activities: [] })
    expect(wrapper.text()).toBe('')
  })

  it('omits empty and single-bucket trends but keeps the metric selector for a type comparison', async () => {
    const wrapper = mount(SummaryAnalyticsCharts, {
      props: { viewType: 'week', rows: [empty], typeRows: [], units: 'metric' },
      global,
    })
    expect(wrapper.find('canvas').exists()).toBe(false)
    await wrapper.setProps({ rows: [first, empty] })
    expect(wrapper.find('canvas').exists()).toBe(false)
    await wrapper.setProps({
      typeRows: [
        { ...totals, activityType: 'run' },
        { ...totals, activityType: 'ride' },
      ],
    })
    expect(wrapper.findAll('canvas')).toHaveLength(1)
    expect(wrapper.text()).toContain(i18n.global.t('summary.charts.byTypeTitle'))
    const duration = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('summary.metrics.duration'))!
    await duration.trigger('click')
    expect(duration.attributes('aria-pressed')).toBe('true')
    await wrapper.setProps({ rows: [first, second] })
    expect(wrapper.findAll('canvas')).toHaveLength(2)
  })

  it('draws each trend once when mounted and updates the chart when its display mode changes', async () => {
    const wrapper = mount(SummaryAnalyticsCharts, {
      props: { viewType: 'week', rows: [first, second], typeRows: [], units: 'metric' },
      global,
    })
    await flushPromises()
    expect(chartCreated).toHaveBeenCalledTimes(1)
    expect(chartCreated).toHaveBeenCalledWith(expect.objectContaining({ type: 'bar' }))
    expect(wrapper.get('button[aria-pressed="true"]').text()).toBe(
      i18n.global.t('summary.metrics.duration'),
    )
    const distance = wrapper
      .findAll('button')
      .find((b) => b.text() === i18n.global.t('summary.metrics.distance'))!
    await distance.trigger('click')
    expect(distance.attributes('aria-pressed')).toBe('true')
    await wrapper.get('button[aria-label]').trigger('click')
    expect(chartCreated).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'line' }))
  })

  it('preserves a daily cumulative chart even when both active days are in a single month', async () => {
    const wrapper = mount(SummaryAnalyticsCharts, {
      props: {
        viewType: 'year',
        year: 2024,
        rows: [{ ...first, bucket: 1 }],
        typeRows: [],
        units: 'metric',
        daily: [{ ...totals, date: '2024-01-01' }],
      },
      global,
    })
    expect(wrapper.find('canvas').exists()).toBe(false)
    await wrapper.setProps({
      daily: [
        { ...totals, date: '2024-01-01' },
        { ...totals, date: '2024-01-12' },
      ],
    })
    expect(wrapper.findAll('canvas')).toHaveLength(1)
    expect(wrapper.text()).toContain(i18n.global.t('summary.charts.cumulativeTitle'))
  })

  it('requires comparable rides for performance and a second timed start for the dial', async () => {
    const ride = makeActivitySummary()
    const another = makeActivitySummary({ id: activityUuid(2), averageHr: null })
    const charts = mount(SummaryAnalyticsCharts, {
      props: {
        viewType: 'week',
        rows: [first, empty],
        typeRows: [],
        units: 'metric',
        activities: [ride, another],
      },
      global,
    })
    expect(charts.text()).not.toContain(i18n.global.t('summary.charts.performanceTitle'))
    await charts.setProps({ activities: [ride, { ...another, averageHr: 158 }] })
    expect(charts.text()).toContain(i18n.global.t('summary.charts.performanceTitle'))
    const highlights = mount(SummaryRideHighlights, {
      props: {
        activities: [ride, { ...another, startTime: null }],
        leaders: [ride, another],
        records: rideBests([ride, another]),
        units: 'metric',
      },
      global,
    })
    expect(highlights.text()).not.toContain(i18n.global.t('summary.dash.clock.title'))
    expect(highlights.text()).not.toContain('Best of period')
    await highlights.setProps({ activities: [ride, another] })
    expect(highlights.text()).toContain(i18n.global.t('summary.dash.clock.title'))
  })

  it('keeps the period buttons interactive with localized labels', async () => {
    const wrapper = mount(SummaryTrendPanel, {
      props: { viewType: 'week', rows: [first, second], units: 'metric', focus: 1 },
      global,
    })
    await wrapper.setProps({
      rows: [
        { ...empty, bucket: 0 },
        ...Array.from({ length: 6 }, (_, i) => ({ ...second, bucket: i + 1 })),
      ],
    })
    expect(wrapper.findAll('button[aria-label]')).toHaveLength(7)
    await wrapper.setProps({ rows: [first, second] })
    const monday = wrapper.get('button[aria-label="Monday 12.5 km"]')
    await monday.trigger('click')
    expect(wrapper.emitted('update:focus')).toEqual([[0]])
    await wrapper.get('button[aria-pressed=true]').trigger('click')
    expect(wrapper.emitted('update:focus')).toEqual([[0], [1]])
  })
})
