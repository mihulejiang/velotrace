import { describe, expect, it } from 'vitest'

import {
  buildHeatTraces,
  heatGridLevel,
  heatLegendCounts,
  type HeatTraces,
} from '@/features/heatmap/utils/heatLines3d'

/** A straight ride east along a latitude, sampled every `stepDeg` degrees. */
function ride(fromLng: number, toLng: number, lat: number, stepDeg: number): [number, number][] {
  const points: [number, number][] = []
  for (let lng = fromLng; lng <= toLng + 1e-9; lng += stepDeg) points.push([lng, lat])
  return points
}

/** The count of the trace run that passes nearest the probe. */
function traceCountNear(traces: HeatTraces, lng: number, lat: number): number {
  let best = { d: Infinity, count: 0 }
  for (const f of traces.lines.features) {
    for (const [x, y] of f.geometry.coordinates) {
      const d = Math.hypot(x! - lng, y! - lat)
      if (d < best.d) best = { d, count: f.properties.count }
    }
  }
  return best.count
}

describe('heatGridLevel', () => {
  it('uses one grid per whole zoom step within the supported range', () => {
    expect(heatGridLevel(12.7)).toBe(12)
    expect(heatGridLevel(0.5)).toBe(3)
    expect(heatGridLevel(21)).toBe(13)
  })
})

describe('buildHeatTraces', () => {
  it('thins distant drawing samples only after counting and keeps full resolution up close', () => {
    const shared = ride(116.3, 116.42, 40, 0.00001)
    const longer = ride(116.3, 116.64, 40, 0.00001)
    const tracks = [shared, longer]
    const original = buildHeatTraces(tracks, 9)
    const far = buildHeatTraces(tracks, 9, true)
    const signature = (r: HeatTraces) =>
      r.lines.features.map(({ properties, geometry }) => [
        properties,
        geometry.coordinates[0],
        geometry.coordinates[geometry.coordinates.length - 1],
      ])
    expect(signature(far)).toEqual(signature(original))
    expect(far.lines.features[0]!.geometry.coordinates.length).toBeLessThan(shared.length / 10)
    expect(
      buildHeatTraces([shared], 13, true).lines.features[0]!.geometry.coordinates,
    ).toHaveLength(shared.length)
  })
  it('retains a short loop within a single pixel and does not join separate pieces', () => {
    const loop: [number, number][] = [
      [116, 40],
      [116.00001, 40],
      [116, 40],
    ]
    const { lines } = buildHeatTraces([[...loop, [119, 40], [119.0001, 40]]], 9, true)
    expect(lines.features).toHaveLength(2)
    expect(lines.features[0]!.geometry.coordinates).toEqual(loop)
  })

  it('does not collapse a repeated sub-pixel loop back into a stationary point', () => {
    const a: [number, number] = [116, 40],
      b: [number, number] = [116.00001, 40]
    const repeated = [a, b, a, b, a]
    const regular = buildHeatTraces([repeated], 9, true)
    const packed = buildHeatTraces([new Float64Array(repeated.flat())], 9, true)
    expect(regular.lines.features[0]?.geometry.coordinates).toContainEqual(b)
    expect(packed).toEqual(regular)
    const loops = Array.from({ length: 100 }, () => [a, b]).flat()
    loops.push(a)
    expect(
      buildHeatTraces([loops], 9, true).lines.features[0]?.geometry.coordinates,
    ).toContainEqual(b)
  })
  it('is empty without tracks', () => {
    const empty = buildHeatTraces([], 12)
    expect(empty.maxCount).toBe(0)
    expect(empty.lines.features).toEqual([])
  })

  it('counts each ride once per place, even riding it back and forth', () => {
    const there = ride(116.3, 116.32, 39.9, 0.00001)
    const traces = buildHeatTraces([[...there, ...[...there].reverse()]], 12)
    expect(traces.maxCount).toBe(1)
    expect(traces.lines.features.every((f) => f.properties.count === 1)).toBe(true)
  })

  it('colours the real track by how many rides took each stretch', () => {
    const shared = ride(116.3, 116.34, 39.9, 0.001)
    const once = ride(116.3, 116.34, 39.95, 0.001)
    const traces = buildHeatTraces([shared, shared, shared, once], 12)
    expect(traces.maxCount).toBe(3)
    expect(traceCountNear(traces, 116.32, 39.9)).toBe(3)
    expect(traceCountNear(traces, 116.32, 39.95)).toBe(1)
    // The trace keeps the ride's own latitude instead of snapping to grid cells.
    for (const f of traces.lines.features) {
      for (const [, lat] of f.geometry.coordinates) {
        expect([39.9, 39.95].some((l) => Math.abs(lat! - l) < 1e-9)).toBe(true)
      }
    }
    const levels = traces.lines.features.map((f) => f.properties.level)
    expect(Math.max(...levels)).toBe(1)
    expect(Math.min(...levels)).toBeCloseTo(Math.sqrt(1 / 3))
  })

  it('keeps one run per count along a continuous road, joined end to start', () => {
    const shared = ride(116.3, 116.32, 39.9, 0.001)
    const longer = ride(116.3, 116.36, 39.9, 0.001)
    const traces = buildHeatTraces([shared, longer], 12)
    // Features come ride by ride: the shared ride is one run, the longer one is two.
    expect(traces.lines.features.map((f) => f.properties.trackIndex)).toEqual([0, 1, 1])
    const ofLonger = traces.lines.features.slice(1)
    expect(traces.lines.features[0]!.properties.count).toBe(2)
    expect(ofLonger.map((f) => f.properties.count)).toEqual([2, 1])
    const firstRun = ofLonger[0]!.geometry.coordinates
    expect(firstRun[firstRun.length - 1]).toEqual(ofLonger[1]!.geometry.coordinates[0])
  })

  it('ignores a short wobble into a quieter cell', () => {
    const base = ride(116.3, 116.34, 39.9, 0.0005)
    const wobble = base.map(([lng, lat], i): [number, number] =>
      i === 40 ? [lng, lat + 0.0004] : [lng, lat],
    )
    const traces = buildHeatTraces([base, base, wobble], 12)
    expect(traces.lines.features.slice(-1).map((f) => f.properties.count)).toEqual([3])
  })

  it('connects sparse samples but breaks the trace across long gaps', () => {
    const sparse: [number, number][] = [
      [116.3, 39.9],
      [116.33, 39.9],
    ]
    const filled = buildHeatTraces([sparse], 12).lines.features
    expect(filled).toHaveLength(1)
    expect(filled[0]!.geometry.coordinates.length).toBeGreaterThan(10)

    const jump: [number, number][] = [
      [116.3, 39.9],
      [116.301, 39.9],
      [118.3, 39.9],
      [118.301, 39.9],
    ]
    const traces = buildHeatTraces([jump], 12)
    expect(traces.lines.features).toHaveLength(2)
    for (const f of traces.lines.features) {
      const lngs = f.geometry.coordinates.map((c) => c[0]!)
      expect(Math.max(...lngs) - Math.min(...lngs)).toBeLessThan(0.01)
    }
  })
})

describe('heatLegendCounts', () => {
  it('maps ramp positions back to distinct ride counts', () => {
    expect(heatLegendCounts(100, [0, 0.5, 1])).toEqual([1, 25, 100])
    expect(heatLegendCounts(3, [0, 0.5, 1])).toEqual([1, 3])
    expect(heatLegendCounts(1, [0, 1])).toEqual([1])
  })
})
