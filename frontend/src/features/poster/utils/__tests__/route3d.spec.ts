import { describe, expect, it } from 'vitest'

import { projectRoute, type RouteSample, type RouteView } from '@/features/poster/utils/route3d'

// A climb heading north-east: west end low, east end high.
const CLIMB: RouteSample[] = [
  [116.0, 40.0, 100],
  [116.01, 40.005, 300],
  [116.02, 40.01, 600],
]
const BOX = { x: 0, y: 0, width: 400, height: 300 }
const FLAT: RouteView = { mode: '2d', bearing: 0, pitch: 55, exaggeration: 1 }

function bounds(points: { x: number; y: number }[]) {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  }
}

describe('projectRoute', () => {
  it('returns null without a drawable route', () => {
    expect(projectRoute([[116, 40, 1]], FLAT, BOX)).toBeNull()
  })

  it('draws 2D north-up inside the box with no ground line', () => {
    const r = projectRoute(CLIMB, FLAT, BOX)!
    expect(r.ground).toBeNull()
    const b = bounds(r.top)
    expect(b.minX).toBeGreaterThanOrEqual(-1e-6)
    expect(b.maxX).toBeLessThanOrEqual(400 + 1e-6)
    expect(b.minY).toBeGreaterThanOrEqual(-1e-6)
    expect(b.maxY).toBeLessThanOrEqual(300 + 1e-6)
    // North-east: the last point is right of and above the first.
    expect(r.top[2]!.x).toBeGreaterThan(r.top[0]!.x)
    expect(r.top[2]!.y).toBeLessThan(r.top[0]!.y)
  })

  it('raises higher points above their footprint in 3D', () => {
    const r = projectRoute(CLIMB, { ...FLAT, mode: '3d' }, BOX)!
    expect(r.ground).not.toBeNull()
    const lift = (i: number) => r.ground![i]!.y - r.top[i]!.y
    expect(lift(0)).toBeCloseTo(0)
    expect(lift(2)).toBeGreaterThan(lift(1))
    expect(lift(1)).toBeGreaterThan(0)
  })

  it('lifts nothing at zero exaggeration', () => {
    const r = projectRoute(CLIMB, { ...FLAT, mode: '3d', exaggeration: 0 }, BOX)!
    r.top.forEach((p, i) => expect(p.y).toBeCloseTo(r.ground![i]!.y))
  })

  it('rotates the route with the bearing', () => {
    const r = projectRoute(CLIMB, { ...FLAT, bearing: 180 }, BOX)!
    expect(r.top[2]!.x).toBeLessThan(r.top[0]!.x)
    expect(r.top[2]!.y).toBeGreaterThan(r.top[0]!.y)
  })

  it('orders segments far (north) to near', () => {
    const r = projectRoute(CLIMB, { ...FLAT, mode: '3d' }, BOX)!
    expect(r.segmentOrder).toEqual([1, 0])
  })
})
