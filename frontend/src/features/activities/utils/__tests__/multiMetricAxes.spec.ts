import { describe, expect, it } from 'vitest'

import { metricAxes } from '@/features/activities/utils/multiMetricAxes'

describe('metricAxes', () => {
  it('gives every selected metric its own scale', () => {
    const axes = metricAxes(['elevation', 'grade', 'power', 'hr'])
    const ids = Object.values(axes).map((a) => a?.id)
    expect(new Set(ids).size).toBe(4)
    expect(axes.grade?.id).not.toBe(axes.power?.id)
  })

  it('shows the right axis ticks only for a single non-elevation metric', () => {
    expect(metricAxes(['elevation', 'speed']).speed?.display).toBe(true)
    const crowded = metricAxes(['elevation', 'speed', 'hr'])
    expect(crowded.speed?.display).toBe(false)
    expect(crowded.hr?.display).toBe(false)
  })

  it('keeps elevation on the left with the grid', () => {
    expect(metricAxes(['elevation', 'hr']).elevation).toEqual({
      id: 'y-elevation',
      position: 'left',
      display: true,
      drawGrid: true,
    })
  })

  it('draws the grid from the first metric when elevation is off', () => {
    const axes = metricAxes(['speed', 'power'])
    expect(axes.speed?.drawGrid).toBe(true)
    expect(axes.power?.drawGrid).toBe(false)
  })
})
