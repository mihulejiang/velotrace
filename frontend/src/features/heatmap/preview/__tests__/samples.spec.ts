import { describe, expect, it, vi } from 'vitest'

import * as telemetry from '@/features/activities/utils/trackTelemetry'
import { loadSample } from '../samples'

describe('3D preview samples', () => {
  it('draws the loop only once, with three long, joined runs counted per ride', async () => {
    const { paths, distanceM, min, max } = await loadSample('repeat')
    expect([min, max]).toEqual([1, 20])
    expect(paths.map((path) => [...new Set(path.map((point) => point.value))])).toEqual([
      [1],
      [5],
      [20],
    ])
    expect(distanceM).toBeCloseTo(16523, -1)
    for (const path of paths) {
      expect(path[path.length - 1]!.distanceM - path[0]!.distanceM).toBeGreaterThan(4500)
    }
    for (let i = 1; i < paths.length; i++) {
      const prev = paths[i - 1]!
      const { lng, lat, distanceM } = prev[prev.length - 1]!
      expect(paths[i]![0]).toMatchObject({ lng, lat, distanceM })
    }
  })

  it.each([
    ['climb', 2944, 48.7, 625.0875, 47455],
    ['flat', 1056, 27.3, 36.8636, 16519],
  ] as const)(
    'keeps GPS-aligned metres on the %s ride',
    async (sample, length, low, high, metres) => {
      const { paths, min, max, distanceM } = await loadSample(sample)
      expect(paths).toHaveLength(1)
      expect(paths[0]).toHaveLength(length)
      expect(min).toBeCloseTo(low)
      expect(max).toBeCloseTo(high)
      expect(distanceM).toBeCloseTo(metres, 0)
      const path = paths[0]!
      expect(path[0]!.distanceM).toBe(0)
      expect(path[path.length - 1]!.distanceM).toBe(distanceM)
      expect(path.every((p, i) => i === 0 || p.distanceM >= path[i - 1]!.distanceM)).toBe(true)
    },
  )

  it('rejects a ride with no drawable GPS data', async () => {
    const spy = vi.spyOn(telemetry, 'buildAlignedTrack').mockReturnValueOnce([])
    try {
      await expect(loadSample('flat')).rejects.toThrow('No drawable paths')
    } finally {
      spy.mockRestore()
    }
  })

  it('never bridges GPS breaks or missing elevations', async () => {
    const align = telemetry.buildAlignedTrack
    const spy = vi.spyOn(telemetry, 'buildAlignedTrack').mockImplementationOnce((streams) => {
      const points = align(streams).slice(0, 7)
      points[2]!.breakBefore = true
      points[4]!.elevationM = null
      return points
    })
    try {
      const { paths } = await loadSample('flat')
      expect(paths.map((path) => path.length)).toEqual([2, 2, 2])
    } finally {
      spy.mockRestore()
    }
  })
})
