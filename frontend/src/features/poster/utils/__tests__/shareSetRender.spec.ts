import { describe, expect, it } from 'vitest'

import {
  downsample,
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
