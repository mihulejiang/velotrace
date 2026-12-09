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

function gridClasses(keys: string[]): string[] {
  tiles.value = keys.map(tile)
  const wrapper = mount(ActivityMetricsGrid, {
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
  return wrapper.get('div').classes()
}

describe('ActivityMetricsGrid', () => {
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
