import { describe, expect, it } from 'vitest'

import type { TrainingLoadDay } from '@/features/training/types'
import {
  curveGeometry,
  curveX,
  dayIndexAt,
  durationParts,
  formZone,
  loadGeometry,
  niceCeiling,
} from '@/features/training/utils/trainingCharts'

const day = (i: number, load: number, fitness = 0, fatigue = 0, form = 0): TrainingLoadDay => ({
  date: `2026-11-${String(i + 1).padStart(2, '0')}`,
  load,
  fitness,
  fatigue,
  form,
})

describe('power curve geometry', () => {
  it('places durations on a logarithmic axis from 1 s to an hour', () => {
    expect(curveX(1)).toBe(0)
    expect(curveX(3600)).toBe(1)
    expect(curveX(60)).toBeCloseTo(Math.log(60) / Math.log(3600))
    expect(curveX(7200)).toBe(1)
  })

  it('scales watts to a nice ceiling and draws every curve on it', () => {
    const g = curveGeometry(
      [
        [
          { durationSeconds: 1, watts: 900 },
          { durationSeconds: 3600, watts: 200 },
        ],
        [{ durationSeconds: 60, watts: 400 }],
      ],
      100,
      50,
    )
    expect(g.maxWatts).toBe(1000)
    expect(g.paths).toHaveLength(2)
    expect(g.paths[0]).toBe('M0.0,5.0 L100.0,40.0')
    expect(g.dots.map((d) => d.point.watts)).toEqual([900, 200])
  })
})

describe('niceCeiling', () => {
  it.each([
    [0, 1],
    [7, 10],
    [12, 20],
    [230, 250],
    [945, 1000],
  ])('%d → %d', (value, expected) => {
    expect(niceCeiling(value)).toBe(expected)
  })
})

describe('load geometry', () => {
  it('draws a bar only on days with load and lines across every day', () => {
    const g = loadGeometry([day(0, 0, 1, 2), day(1, 80, 3, 12), day(2, 0, 3, 10, -7)], 300, 100, 40)
    expect(g.maxLoad).toBe(100)
    expect(g.maxTrend).toBe(20)
    // Fitness 1 on a 0–20 axis 100 tall sits at y = 95.
    expect(g.fitness.startsWith('M50.0,95.0')).toBe(true)
    expect(g.bars).toHaveLength(1)
    expect(g.bars[0]).toMatchObject({ x: 115, y: 20, w: 70, h: 80 })
    expect(g.fitness.split(' ')).toHaveLength(3)
    expect(g.formZeroY).toBe(120)
    expect(g.formSpan).toBe(10)
  })

  it('handles an empty window', () => {
    const g = loadGeometry([], 300, 100, 40)
    expect(g.bars).toEqual([])
    expect(g.fitness).toBe('')
  })
})

describe('formZone', () => {
  it.each([
    [12, 'fresh'],
    [5, 'neutral'],
    [-10, 'neutral'],
    [-11, 'productive'],
    [-30, 'productive'],
    [-31, 'overreaching'],
  ] as const)('%d is %s', (form, zone) => {
    expect(formZone(form)).toBe(zone)
  })
})

describe('dayIndexAt', () => {
  it('maps a position to the day under it, clamped to the window', () => {
    expect(dayIndexAt(0, 300, 3)).toBe(0)
    expect(dayIndexAt(150, 300, 3)).toBe(1)
    expect(dayIndexAt(400, 300, 3)).toBe(2)
    expect(dayIndexAt(10, 300, 0)).toBe(-1)
  })
})

describe('durationParts', () => {
  it.each([
    [1, [1, 's']],
    [30, [30, 's']],
    [60, [1, 'min']],
    [1200, [20, 'min']],
    [3600, [1, 'h']],
    [90, [90, 's']],
  ] as const)('%d s', (seconds, parts) => {
    expect(durationParts(seconds)).toEqual(parts)
  })
})
