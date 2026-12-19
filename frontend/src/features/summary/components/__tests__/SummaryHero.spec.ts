import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import i18n, { loadLocaleMessages } from '@/i18n'
import type { SummaryBreakdownRow } from '@/features/summary/types'
import SummaryHero from '../SummaryHero.vue'

function ride(bucket: number, totalDistance = 20000, totalDuration = 3600): SummaryBreakdownRow {
  return {
    bucket,
    totalDistance,
    totalDuration,
    totalElevationGain: 150,
    totalCalories: 400,
    activityCount: 1,
  }
}

const props = {
  totals: ride(0),
  previous: ride(0),
  fastestSpeed: null,
  units: 'metric' as const,
  viewType: 'week' as const,
  periodStart: '2026-11-29',
  firstDayOfWeek: 'sunday' as const,
  elapsedDays: 3,
  rows: [ride(0)],
  previousRows: [ride(1)],
}
const global = { plugins: [i18n] }

afterEach(() => {
  i18n.global.locale.value = 'en'
})

describe('summary metric trends', () => {
  it('reserves trend space without showing invented data while the previous period loads', async () => {
    const card = mount(SummaryHero, {
      props: { ...props, previous: null, loadingComparison: true },
      global,
    })
    expect(card.findAll('[data-slot=skeleton]')).toHaveLength(5)
    expect(card.find('svg').exists()).toBe(false)
    await card.setProps({ loadingComparison: false })
    expect(card.find('[data-slot=skeleton]').exists()).toBe(false)
    card.unmount()
  })

  it('uses a shared scale, including rest days, and stops this week at today', () => {
    const card = mount(SummaryHero, { props, global })
    const graph = card.get('svg')
    expect(graph.attributes('viewBox')).toBe('0 0 7 20')
    const [previous, current] = graph.findAll('polyline')
    expect(previous!.attributes('points')).toBe('0,19 2,19 3,1 7,1')
    expect(current!.attributes('points')).toBe('0,19 1,19 2,1 3,1')
    expect(card.get('dl > div:last-child svg polyline:last-child').attributes('points')).toBe(
      '2,1 3,1',
    )
    expect(graph.attributes('aria-label')).toContain('Distance')
  })

  it('respects clipped calendar weeks and gaps in a sparse monthly breakdown', async () => {
    await loadLocaleMessages('zh-Hans')
    i18n.global.locale.value = 'zh-Hans'
    const card = mount(SummaryHero, {
      props: {
        ...props,
        viewType: 'month',
        periodStart: '2026-12-01',
        elapsedDays: 17,
        firstDayOfWeek: 'monday',
        rows: [ride(1), ride(3)],
        previousRows: [ride(1)],
      },
      global,
    })
    const graph = card.get('svg')
    expect(graph.attributes('aria-label')).toContain('总里程')
    expect(graph.attributes('viewBox')).toBe('0 0 30 20')
    const [previous, current] = graph.findAll('polyline')
    expect(previous!.attributes('points')).toBe('0,19 1,10 30,10')
    expect(current!.attributes('points')).toBe('0,19 6,10 13,10 17,1')
  })

  it('accounts for leap days and computes running speed from total time rather than mean ride speeds', () => {
    const card = mount(SummaryHero, {
      props: {
        ...props,
        periodStart: '2025-01-01',
        viewType: 'year',
        elapsedDays: 59,
        totals: { ...ride(0, 40_000, 14_400), activityCount: 2 },
        rows: [ride(1), ride(2, 20_000, 10_800)],
        previousRows: [ride(1), ride(2)],
      },
      global,
    })
    const graph = card.get('dl > div:last-child svg')
    expect(graph.attributes('viewBox')).toBe('0 0 366 20')
    const [previous, current] = graph.findAll('polyline')
    expect(previous!.attributes('points')).toBe('31,1 60,1 366,1')
    expect(current!.attributes('points')).toBe('31,1 59,10')
  })

  it('distinguishes an unknown speed from a measured zero and omits unavailable comparisons', async () => {
    const card = mount(SummaryHero, {
      props: { ...props, totals: ride(0, 0, 0), previous: null },
      global,
    })
    const speed = () => card.get('dl > div:last-child dd').text()
    expect(speed()).toBe('—')
    expect(card.find('svg').exists()).toBe(false)
    await card.setProps({ totals: ride(0, 0) })
    expect(speed()).toContain('0.0')
  })
})
