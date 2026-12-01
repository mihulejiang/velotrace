import { describe, expect, it } from 'vitest'

import {
  bearingDelta,
  buildCameraPath,
  cameraAtDistance,
  pathDistanceAtIndex,
  steadyHeadings,
  type CameraPathOptions,
} from '@/features/activities/utils/cameraPath'

const LAT0 = 23
const MX = 111_320 * Math.cos((LAT0 * Math.PI) / 180)
const MY = 110_540

/** Converts local metres (x east, y north) to coordinates near `LAT0`. */
function at(x: number, y: number): { lng: number; lat: number } {
  return { lng: 113 + x / MX, lat: LAT0 + y / MY }
}

/** Points every `stepM` metres along a polyline of legs `[headingDeg, lengthM]`. */
function route(legs: readonly (readonly [number, number])[], stepM = 10, noiseM = 0) {
  const pts = [at(0, 0)]
  let x = 0
  let y = 0
  let n = 0
  for (const [heading, length] of legs) {
    const rad = (heading * Math.PI) / 180
    for (let d = stepM; d <= length; d += stepM) {
      x += Math.sin(rad) * stepM
      y += Math.cos(rad) * stepM
      // Deterministic sideways wobble, alternating left and right like GPS noise.
      n += 1
      const side = noiseM * (n % 2 === 0 ? 1 : -1)
      pts.push(at(x + Math.cos(rad) * side, y - Math.sin(rad) * side))
    }
  }
  return pts
}

const OPTIONS: CameraPathOptions = {
  centerSigmaM: 25,
  headingWindowM: 300,
  deadbandDeg: 15,
  recenterM: 800,
  headingSigmaM: 150,
}

function headings(path: ReturnType<typeof buildCameraPath>, fromM: number, toM: number): number[] {
  const out: number[] = []
  for (let d = fromM; d <= toM; d += 10) out.push(cameraAtDistance(path, d).bearing)
  return out
}

describe('steadyHeadings', () => {
  it('ignores a swing inside the dead band and follows the excess of a larger one', () => {
    const small = steadyHeadings([0, 10, 10, 0], 15, 0)
    expect(small).toEqual([0, 0, 0, 0])
    const large = steadyHeadings([0, 40, 40], 15, 0)
    expect(large[1]).toBeCloseTo(25, 9)
    expect(large[2]).toBeCloseTo(25, 9)
  })

  it('drifts back onto the target inside the band', () => {
    const out = steadyHeadings(
      Array.from({ length: 200 }, (_, i) => (i === 0 ? 0 : 10)),
      15,
      0.05,
    )
    expect(out[1]).toBeCloseTo(0.5, 9)
    expect(out[199]).toBeCloseTo(10, 3)
  })
})

describe('buildCameraPath', () => {
  it('keeps a straight road steady despite sideways GPS noise', () => {
    const path = buildCameraPath(route([[30, 3000]], 10, 6), OPTIONS)
    for (const h of headings(path, 300, 2700)) {
      expect(Math.abs(bearingDelta(30, h))).toBeLessThan(1)
    }
    // The centre stays close to the road's centre line (cross-track offset).
    const mid = cameraAtDistance(path, 1500)
    const x = (mid.lng - 113) * MX
    const y = (mid.lat - LAT0) * MY
    const off = Math.abs(x * Math.cos(Math.PI / 6) - y * Math.sin(Math.PI / 6))
    expect(off).toBeLessThan(2)
  })

  it('barely turns for a short kink in the road', () => {
    // A 25° jog for 60 m, then back onto the original line's heading.
    const path = buildCameraPath(
      route([
        [0, 2000],
        [25, 60],
        [0, 2000],
      ]),
      OPTIONS,
    )
    const swing = Math.max(...headings(path, 1500, 2600).map((h) => Math.abs(bearingDelta(0, h))))
    expect(swing).toBeLessThan(2)
  })

  it('follows a real turn smoothly, without overshoot', () => {
    const path = buildCameraPath(
      route([
        [0, 2000],
        [90, 3000],
      ]),
      OPTIONS,
    )
    const hs = headings(path, 1000, 4500)
    expect(Math.abs(bearingDelta(0, hs[0]!))).toBeLessThan(1)
    expect(Math.abs(bearingDelta(90, hs[hs.length - 1]!))).toBeLessThan(1)
    // Monotonic and gentle: never turns back, never more than 2° per 10 m.
    for (let i = 1; i < hs.length; i += 1) {
      const step = bearingDelta(hs[i - 1]!, hs[i]!)
      expect(step).toBeGreaterThan(-0.01)
      expect(step).toBeLessThan(2)
    }
  })

  it('interpolates continuously between path samples and maps point indices to distance', () => {
    const pts = route([[0, 1000]], 100)
    const path = buildCameraPath(pts, OPTIONS)
    expect(pathDistanceAtIndex(path, 2.5)).toBeCloseTo(250, 6)
    const a = cameraAtDistance(path, 500)
    const b = cameraAtDistance(path, 500.5)
    expect(Math.abs((b.lat - a.lat) * MY)).toBeLessThan(1)
  })

  it('handles a single point', () => {
    const path = buildCameraPath([at(0, 0)], OPTIONS)
    expect(cameraAtDistance(path, 100)).toEqual({ lng: 113, lat: LAT0, bearing: 0, groundM: null })
    expect(pathDistanceAtIndex(path, 3)).toBe(0)
  })

  it('smooths the ground elevation, and has none when a point lacks it', () => {
    // Elevation alternates 0 m and 20 m every 10 m: a noisy reading of flat 10 m ground.
    const bumpy = route([[0, 3000]]).map((p, i) => ({ ...p, elevationM: i % 2 === 0 ? 0 : 20 }))
    const path = buildCameraPath(bumpy, OPTIONS)
    // Away from the ends (which are clamped), within 0.5 m of the true height.
    for (let d = 1000; d <= 2000; d += 10) {
      expect(Math.abs(cameraAtDistance(path, d).groundM! - 10)).toBeLessThan(0.5)
    }
    const partial = bumpy.map((p, i) => (i === 5 ? { ...p, elevationM: null } : p))
    expect(cameraAtDistance(buildCameraPath(partial, OPTIONS), 100).groundM).toBeNull()
  })
})
