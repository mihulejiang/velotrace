import { describe, expect, it } from 'vitest'

import { buildStaticMap, type LonLat } from '@/features/activities/utils/staticMap'

const ROUTE: LonLat[] = [
  [116.07, 40.0],
  [116.1, 40.02],
  [116.13, 40.01],
]
const TEMPLATE = 'https://tiles.example/{z}/{y}/{x}'

describe('buildStaticMap', () => {
  const options = {
    width: 400,
    height: 200,
    fit: { left: 160, top: 10, right: 390, bottom: 190 },
    tileTemplate: TEMPLATE,
  }

  it('returns null without a drawable route or viewport', () => {
    expect(buildStaticMap([[116, 40]], options)).toBeNull()
    expect(buildStaticMap(ROUTE, { ...options, width: 0 })).toBeNull()
  })

  it('fits the route inside the fit box, centred in it', () => {
    const layout = buildStaticMap(ROUTE, options)!
    const xs = layout.path.map(([x]) => x)
    const ys = layout.path.map(([, y]) => y)
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(160)
    expect(Math.max(...xs)).toBeLessThanOrEqual(390)
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(10)
    expect(Math.max(...ys)).toBeLessThanOrEqual(190)
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(275, 5)
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(100, 5)
  })

  it('picks the tightest zoom: one level more would overflow the box', () => {
    const layout = buildStaticMap(ROUTE, options)!
    const zoom = Number(layout.tiles[0]!.key.split('/')[0])
    const tighter = buildStaticMap(ROUTE, { ...options, minZoom: zoom + 1, maxZoom: zoom + 1 })!
    const xs = tighter.path.map(([x]) => x)
    const ys = tighter.path.map(([, y]) => y)
    expect(Math.max(...xs) - Math.min(...xs) > 230 || Math.max(...ys) - Math.min(...ys) > 180).toBe(
      true,
    )
  })

  it('covers the whole viewport with tiles built from the template', () => {
    const layout = buildStaticMap(ROUTE, options)!
    const lefts = layout.tiles.map((t) => t.left)
    const tops = layout.tiles.map((t) => t.top)
    expect(Math.min(...lefts)).toBeLessThanOrEqual(0)
    expect(Math.max(...lefts) + layout.tileSize).toBeGreaterThanOrEqual(400)
    expect(Math.min(...tops)).toBeLessThanOrEqual(0)
    expect(Math.max(...tops) + layout.tileSize).toBeGreaterThanOrEqual(200)
    expect(layout.tiles[0]!.url).toMatch(/^https:\/\/tiles\.example\/\d+\/\d+\/\d+$/)
  })
})
