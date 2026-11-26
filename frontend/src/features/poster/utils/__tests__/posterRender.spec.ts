import { describe, expect, it } from 'vitest'

import { posterBlocks, type PosterContent } from '@/features/poster/utils/posterRender'

function content(overrides: Partial<PosterContent> = {}): PosterContent {
  return {
    title: 'Ride',
    subtitle: '2026-11-23',
    metrics: [
      { label: 'Distance', value: '14.7', unit: 'km' },
      { label: 'Elevation', value: '799', unit: 'm' },
      { label: 'Time', value: '1:04:45', unit: '' },
      { label: 'Power', value: '208', unit: 'W' },
    ],
    elevations: [100, 200, 150],
    route: [
      [116, 40],
      [116.1, 40.1],
    ],
    routeColor: '#f00',
    brand: 'VeloTrace',
    attribution: null,
    ...overrides,
  }
}

describe('posterBlocks', () => {
  it('stacks title, profile and metrics from the bottom without overlapping the route', () => {
    const b = posterBlocks(1080, 1350, content())
    expect(b.route.y + b.route.height).toBeLessThanOrEqual(b.title.y)
    expect(b.title.y + b.title.height).toBeLessThanOrEqual(b.profile!.y)
    expect(b.profile!.y + b.profile!.height).toBeLessThanOrEqual(b.metrics.y)
    expect(b.metrics.y + b.metrics.height).toBeLessThanOrEqual(1350 - b.padding)
  })

  it('wraps four metrics into two rows of three on portrait posters', () => {
    const b = posterBlocks(1080, 1350, content())
    expect(b.metricColumns).toBe(3)
    expect(b.metrics.height).toBeCloseTo(2 * 118)
  })

  it('uses one row of four on landscape posters and scales with the short side', () => {
    const b = posterBlocks(1920, 1080, content())
    expect(b.metricColumns).toBe(4)
    expect(b.unit).toBe(1)
  })

  it('omits the profile block without elevation data', () => {
    expect(posterBlocks(1080, 1080, content({ elevations: [null, null] })).profile).toBeNull()
  })
})
