import { describe, expect, it } from 'vitest'

import { coverCrop, fitRouteToBox, POSTER_SIZES } from '@/features/poster/utils/posterLayout'

describe('coverCrop', () => {
  it('crops the sides of a wide image for a square target', () => {
    const crop = coverCrop(2000, 1000, 1080, 1080)
    expect(crop.x).toBeCloseTo(500)
    expect(crop.y).toBeCloseTo(0)
    expect(crop.width).toBeCloseTo(1000)
    expect(crop.height).toBeCloseTo(1000)
  })

  it('crops top and bottom of a tall image for a landscape target', () => {
    const crop = coverCrop(1000, 2000, 1920, 1080)
    expect(crop.width).toBeCloseTo(1000)
    expect(crop.height).toBeCloseTo(562.5)
    expect(crop.y).toBeCloseTo(718.75)
  })
})

describe('fitRouteToBox', () => {
  const box = { x: 100, y: 100, width: 400, height: 200 }

  it('keeps every point inside the box and touches two opposite edges', () => {
    const pts = fitRouteToBox(
      [
        [116.0, 40.0],
        [116.1, 40.05],
        [116.2, 40.0],
      ],
      box,
    )
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(box.x - 1e-6)
      expect(p.x).toBeLessThanOrEqual(box.x + box.width + 1e-6)
      expect(p.y).toBeGreaterThanOrEqual(box.y - 1e-6)
      expect(p.y).toBeLessThanOrEqual(box.y + box.height + 1e-6)
    }
    const xs = pts.map((p) => p.x)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(400)
  })

  it('puts north at the top', () => {
    const [south, north] = fitRouteToBox(
      [
        [116, 40],
        [116, 40.1],
      ],
      box,
    )
    expect(north!.y).toBeLessThan(south!.y)
  })

  it('needs at least two coordinates', () => {
    expect(fitRouteToBox([[116, 40]], box)).toEqual([])
  })
})

describe('POSTER_SIZES', () => {
  it('offers unique ids', () => {
    expect(new Set(POSTER_SIZES.map((s) => s.id)).size).toBe(POSTER_SIZES.length)
  })
})

it('supports 3:4 at the same size as a share set', () => {
  expect(POSTER_SIZES).toContainEqual(expect.objectContaining({ width: 1080, height: 1440 }))
})
