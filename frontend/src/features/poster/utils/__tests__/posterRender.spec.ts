import { describe, expect, it } from 'vitest'

import {
  drawPosterOverlay,
  posterBlocks,
  routeOverlayBox,
  type PosterContent,
} from '@/features/poster/utils/posterRender'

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
    layout: 'grid',
    elevations: [100, 200, 150],
    route: null,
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

  it('leaves clear space for the route edition divider below the track', () => {
    const b = posterBlocks(1080, 1440, content({ edition: 'route' }))
    const divider = b.title.y - 24 * b.unit
    expect(divider - b.route.y - b.route.height).toBeGreaterThanOrEqual(48)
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

  it('gives the hero layout a tall first row plus one row for the rest', () => {
    const b = posterBlocks(1080, 1350, content({ layout: 'hero' }))
    expect(b.metricColumns).toBe(3)
    expect(b.metrics.height).toBeCloseTo(196 + 118)
  })

  it('keeps the strip layout to a single short row', () => {
    const b = posterBlocks(1080, 1350, content({ layout: 'strip' }))
    expect(b.metricColumns).toBe(4)
    expect(b.metrics.height).toBeCloseTo(96)
  })

  it('leaves the most room for the route with the strip layout', () => {
    const strip = posterBlocks(1080, 1350, content({ layout: 'strip' }))
    const grid = posterBlocks(1080, 1350, content({ layout: 'grid' }))
    expect(strip.route.height).toBeGreaterThan(grid.route.height)
  })
})

describe('routeOverlayBox', () => {
  const free = { x: 64, y: 64, width: 952, height: 600 }

  it('fills the free area at scale 1 without offset', () => {
    expect(routeOverlayBox(free, { scale: 1, offsetX: 0, offsetY: 0 }, 1080, 1350)).toEqual(free)
  })

  it('shrinks around the centre and moves by a share of the poster size', () => {
    const box = routeOverlayBox(free, { scale: 0.5, offsetX: 0.1, offsetY: -0.1 }, 1080, 1350)
    expect(box.width).toBeCloseTo(476)
    expect(box.height).toBeCloseTo(300)
    expect(box.x).toBeCloseTo(64 + 238 + 108)
    expect(box.y).toBeCloseTo(64 + 150 - 135)
  })
})

it('reclaims the title and profile area when a cleared sticker has no continuous elevations', () => {
  const b = posterBlocks(
    1080,
    1440,
    content({ edition: 'sticker', title: '', subtitle: '', elevations: [null, 100, null, 300] }),
  )
  expect(b.profile).toBeNull()
  expect(b.title.height).toBe(0)
})

it('keeps labels and units legible on 3:4 strip posters', () => {
  const fonts = new Map<string, string>()
  const ctx = {
    font: '',
    save() {},
    restore() {},
    measureText: (text: string) => ({ width: text.length * 12 }),
    fillText(text: string) {
      fonts.set(text, this.font)
    },
  }
  drawPosterOverlay(
    ctx as unknown as CanvasRenderingContext2D,
    1080,
    1440,
    content({ layout: 'strip', elevations: null }),
    { text: 'light', scrim: 0, fontFamily: 'sans-serif' },
  )
  for (const text of ['Distance', 'km']) expect(fonts.get(text)).toContain('28px')
})
