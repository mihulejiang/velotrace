import { describe, expect, it } from 'vitest'

import { resolveHeatmapRange } from '@/features/heatmap/utils/dateRange'

const TODAY = '2026-03-02'

describe('resolveHeatmapRange', () => {
  it('leaves the range open for all time', () => {
    expect(resolveHeatmapRange('all', '', '', TODAY)).toEqual({ startDate: null, endDate: null })
  })

  it('starts the year preset on January 1st of the local year', () => {
    expect(resolveHeatmapRange('year', '', '', TODAY)).toEqual({
      startDate: '2026-01-01',
      endDate: TODAY,
    })
  })

  it('counts rolling presets back from the local date across month ends', () => {
    expect(resolveHeatmapRange('30d', '', '', TODAY)).toEqual({
      startDate: '2026-02-01',
      endDate: TODAY,
    })
    expect(resolveHeatmapRange('90d', '', '', TODAY)).toEqual({
      startDate: '2025-12-03',
      endDate: TODAY,
    })
  })

  it('includes the leap day exactly once across a rolling window', () => {
    expect(resolveHeatmapRange('30d', '', '', '2024-03-01').startDate).toBe('2024-02-01')
  })

  it('passes custom dates through and treats blanks as open', () => {
    expect(resolveHeatmapRange('custom', '2026-01-05', '', TODAY)).toEqual({
      startDate: '2026-01-05',
      endDate: null,
    })
  })
})
