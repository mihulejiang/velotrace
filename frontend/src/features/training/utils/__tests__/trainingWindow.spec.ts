import { describe, expect, it } from 'vitest'

import { rideDateWindow, windowStart } from '@/features/training/utils/trainingWindow'

describe('windowStart', () => {
  it('counts today as the window’s last day', () => {
    expect(windowStart(1, '2026-11-30')).toBe('2026-11-30')
    expect(windowStart(90, '2026-11-30')).toBe('2026-09-02')
    expect(windowStart(365, '2026-03-01')).toBe('2025-03-02')
  })
})

describe('rideDateWindow', () => {
  it('spans the day either side of the date the start is written in', () => {
    // 07:07 in Beijing is 23:07 the previous day in UTC; the window still holds the local date.
    expect(rideDateWindow('2026-11-22T23:07:00')).toEqual({
      startDate: '2026-11-21',
      endDate: '2026-11-23',
    })
    expect(rideDateWindow('2026-01-01T00:30:00+00:00')).toEqual({
      startDate: '2025-12-31',
      endDate: '2026-01-02',
    })
  })
})
