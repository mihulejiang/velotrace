import { describe, expect, it, vi } from 'vitest'

import { mount } from '@vue/test-utils'

import type { ActivitySummary } from '@/features/activities/types'
import type { MetricTile } from '@/features/activities/utils/metrics'

import i18n from '@/i18n'
import ActivityMetricsGrid from '@/features/activities/components/ActivityMetricsGrid.vue'

const tiles = vi.hoisted(() => ({ value: [] as MetricTile[] }))

vi.mock('@/features/activities/utils/metrics', () => ({
  buildActivityMetrics: () => tiles.value,
}))

function tile(key: string): MetricTile {
  return { key, labelKey: 'activities.metrics.time', value: '1', unit: null, accent: 'ink' }
}

function mountGrid(metrics: MetricTile[]) {
  tiles.value = metrics
  return mount(ActivityMetricsGrid, {
    props: {
      activity: {} as ActivitySummary,
      units: 'metric',
      visibility: {
        pace: true,
        speed: true,
        hr: true,
        power: true,
        cadence: true,
        elevation: true,
      },
    },
    global: { plugins: [i18n] },
  })
}

function gridClasses(keys: string[]): string[] {
  return mountGrid(keys.map(tile)).get('div').classes()
}

describe('ActivityMetricsGrid', () => {
  it('gives speed the spare phone column and lets the whole unit wrap in a narrow sidebar', () => {
    const grid = mountGrid([
      ...['distance', 'time', 'elevationGain', 'avgPower'].map(tile),
      { ...tile('avgSpeed'), value: '28.85', unit: 'kmh' },
      { ...tile('calories'), value: '570', unit: 'kcal' },
    ])
    const speed = grid.findAll('[data-slot="metric-pill"]')[4]!
    expect(speed.classes()).toContain('max-sm:col-span-2')
    expect(speed.classes()).toContain('[&>p:last-child]:flex-wrap')
    expect(speed.get('p:last-child').text()).toContain('28.85')
    expect(speed.get('span').text()).not.toBe('')
  })

  it('sets the four figures under the hero distance two by two on phones, leaving none alone on a row', () => {
    expect(gridClasses(['distance', 'time', 'elevation', 'power', 'speed'])).toContain(
      'max-sm:grid-cols-2',
    )
  })

  it('keeps three to a row on phones when three figures follow the hero distance', () => {
    expect(gridClasses(['distance', 'time', 'elevation', 'speed'])).not.toContain(
      'max-sm:grid-cols-2',
    )
  })
})
