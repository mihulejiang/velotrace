import { describe, expect, it } from 'vitest'

import {
  downsample,
  distanceSeries,
  sampleSeries,
  seriesRuns,
  smooth,
  wrapText,
  SHARE_SET_HEIGHT,
  shareSetPages,
  SHARE_SET_WIDTH,
} from '../shareSetRender'

describe('share set', () => {
  const data = { label: 'Distance', value: '15', unit: 'km' }
  const series = { label: 'HR', unit: 'bpm', average: '145', color: 'red', values: [140, 150] }
  it('includes all four 3:4 pages when their data is available', () => {
    expect(
      shareSetPages({
        samples: [
          [1, 1, null],
          [2, 2, null],
        ],
        metrics: [data],
        series: [series],
      }),
    ).toEqual(['cover', 'route', 'data', 'charts'])
    expect(SHARE_SET_WIDTH / SHARE_SET_HEIGHT).toBe(3 / 4)
  })
  it('omits disconnected or stationary map samples and keeps the other pages', () => {
    expect(
      shareSetPages({
        samples: [
          [1, 1, null],
          [1, 1, null],
          [2, 2, null, true],
        ],
        metrics: [data],
        series: [series],
      }),
    ).toEqual(['cover', 'data', 'charts'])
    expect(
      shareSetPages({
        samples: [
          [1, 1, null],
          [2, 2, null],
        ],
        metrics: [],
        series: [],
      }),
    ).toEqual(['cover', 'route'])
  })
})

describe('downsample', () => {
  it('keeps recording gaps visible through smoothing and decimation', () => {
    const values = [1, 1, 1, 1, 5, 5, 5, 5]
    expect(sampleSeries(values, 4, [4], 3)).toEqual([1, 1, null, 5, 5])
  })

  it('keeps short series whole and the ends of long ones', () => {
    expect(downsample([1, 2, 3], 5)).toEqual([1, 2, 3])
    const picked = downsample(
      Array.from({ length: 101 }, (_, i) => i),
      5,
    )
    expect(picked).toEqual([0, 25, 50, 75, 100])
  })
})

describe('seriesRuns', () => {
  const box = { x: 0, y: 0, width: 300, height: 100 }

  it('scales a series from its minimum to its maximum', () => {
    const [run] = seriesRuns([10, 20, 30, 40], box)
    expect(run!.map((p) => p.x)).toEqual([0, 100, 200, 300])
    const ys = run!.map((p) => p.y)
    ;[100, 200 / 3, 100 / 3, 0].forEach((y, i) => expect(ys[i]).toBeCloseTo(y))
  })

  it('breaks the line at gaps and draws nothing without values', () => {
    const runs = seriesRuns([1, null, 2, 3], box)
    expect(runs.map((run) => run.length)).toEqual([1, 2])
    expect(seriesRuns([null, null], box)).toEqual([])
  })
})

describe('smooth', () => {
  it('averages neighbours and keeps gaps', () => {
    expect(smooth([0, 3, 0, null, 6], 3)).toEqual([1.5, 1, 1.5, null, 6])
    expect(smooth([2, 4], 1)).toEqual([2, 4])
  })
})

describe('wrapText', () => {
  const measure = (s: string) => s.length * 10

  it('fits one line when it can', () => {
    expect(wrapText('ride', 100, 2, measure)).toEqual(['ride'])
  })

  it('breaks onto a second line and ends with an ellipsis when it still does not fit', () => {
    expect(wrapText('abcdefghij', 50, 2, measure)).toEqual(['abcde', 'fghij'])
    expect(wrapText('abcdefghijkl', 50, 2, measure)).toEqual(['abcde', 'fghi…'])
  })
})

describe('ride distance axis', () => {
  const box = { x: 0, y: 0, width: 100, height: 100 }
  it('places points by travelled distance and keeps unmeasured ends empty', () => {
    const result = distanceSeries([0, 10, 30, 85, 100], [null, 1, 2, 3, null], 100)
    const runs = seriesRuns(result.values, box, result.fractions)
    expect(runs[0]!.map((p) => p.x)).toEqual([10, 30, 85])
  })
  it('keeps sensor gaps and recording breaks after smoothing and downsampling', () => {
    const result = distanceSeries(
      [0, 5, 10, 11, 20, 25, 60, 60, 70, 100],
      [0, 0, 0, null, 40, 40, 40, 90, 90, 90],
      4,
      [7],
      7,
    )
    const runs = seriesRuns(result.values, box, result.fractions)
    expect(runs.map((run) => run.map((p) => p.x))).toEqual([
      [0, 10],
      [20, 60],
      [60, 100],
    ])
    expect(result.values).toEqual([0, 0, null, 40, 40, null, 90, 90])
  })
  it('does not draw a distance chart with zero range', () => {
    expect(distanceSeries([0, 0], [2, 3], 4).values).toEqual([])
  })
})

it('keeps the peak on a long sparse stretch when short dense stretches dominate sample count', () => {
  const result = distanceSeries([0, 1, 2, 3, 50, 100], [100, 100, 100, 100, 280, 100], 3)
  expect(result.values).toEqual([100, 280, 100])
  expect(result.fractions).toEqual([0, 0.5, 1])
})
it('wraps mixed-script titles without cutting a cycling emoji in half', () => {
  expect(wrapText('山🚴山🚴🚴', 3, 2, (s) => s.length)).toEqual(['山🚴', '山…'])
})

it('budgets each broken run by visible distance and ignores disconnected singleton outliers', () => {
  const result = distanceSeries(
    [0, 1, 2, 3, 4, 5, 6, 7, 7, 55, 100],
    [1, 1, 1, 1, 1, 1, 1, 1, 2, 99, 2],
    5,
    [8],
  )
  expect(result.values).toContain(99)
  const runs = seriesRuns([0, 3, null, 999], { x: 0, y: 0, width: 100, height: 100 })
  expect(runs[0]![1]!.y).toBe(0)
})
