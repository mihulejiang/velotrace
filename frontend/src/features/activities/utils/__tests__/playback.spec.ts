import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { indexAtTime, trailGradient } from '@/features/activities/utils/playback'

function pt(index: number, timeS: number | null): AlignedTrackPoint {
  return {
    index,
    lat: 40,
    lng: 116,
    distanceM: index * 10,
    elevationM: null,
    gradePct: null,
    speedKmh: null,
    hr: null,
    power: null,
    cadence: null,
    bearing: 0,
    timeS,
  }
}

describe('indexAtTime', () => {
  const track = [pt(0, 0), pt(1, 2), pt(2, 10), pt(3, 12)]

  it('interpolates between the samples around the moment, so a stop plays for its real length', () => {
    expect(indexAtTime(track, 1)).toBeCloseTo(0.5)
    expect(indexAtTime(track, 6)).toBeCloseTo(1.5)
  })

  it('clamps to the ends', () => {
    expect(indexAtTime(track, -5)).toBe(0)
    expect(indexAtTime(track, 99)).toBe(3)
  })

  it('is null for a track without timestamps', () => {
    expect(indexAtTime([pt(0, null), pt(1, null)], 1)).toBeNull()
  })
})

describe('trailGradient', () => {
  function stops(expr: unknown[]): number[] {
    return expr.slice(3).filter((_, i) => i % 2 === 0) as number[]
  }

  it('keeps stops strictly increasing anywhere along the route', () => {
    for (const p of [0, 0.001, 0.1, 0.5, 0.999, 1]) {
      const s = stops(trailGradient(p, 20000, '56,189,248') as unknown[])
      for (let i = 1; i < s.length; i += 1) expect(s[i]!).toBeGreaterThan(s[i - 1]!)
      expect(s[0]).toBe(0)
      expect(s[s.length - 1]).toBe(1)
    }
  })

  it('is fully opaque at the position and clear well behind it', () => {
    const expr = trailGradient(0.5, 20000, '1,2,3') as unknown[]
    expect(expr).toContain('rgba(1,2,3,1)')
    // 3 km tail on a 20 km route starts at 0.35.
    expect(expr).toContain(0.35)
  })
})
