import { describe, expect, it } from 'vitest'

import type { SummaryDailyRow } from '@/features/summary/types'

import {
  accumulateValues,
  buildYearCalendarGrid,
  buildYearCumulativeSeries,
} from '@/features/summary/utils/yearCalendar'

function row(date: string, overrides: Partial<SummaryDailyRow> = {}): SummaryDailyRow {
  return {
    date,
    totalDistance: 10000,
    totalDuration: 1800,
    totalElevationGain: 100,
    totalCalories: 300,
    activityCount: 1,
    ...overrides,
  }
}

describe('buildYearCalendarGrid', () => {
  it('covers 366 days in a leap year and 365 days in a common year', () => {
    const leap = buildYearCalendarGrid(2024, [], 'distance', 'monday')
    const common = buildYearCalendarGrid(2025, [], 'distance', 'monday')

    const leapDays = leap.weeks.flat().filter((c) => c.inYear)
    const commonDays = common.weeks.flat().filter((c) => c.inYear)

    expect(leapDays).toHaveLength(366)
    expect(commonDays).toHaveLength(365)
    expect(leap.monthLabels).toHaveLength(12)
  })

  it('aligns weekday indices and first-week padding to Monday or Sunday start', () => {
    // 2026-01-01 is a Thursday.
    const mon = buildYearCalendarGrid(2026, [], 'distance', 'monday')
    expect(mon.weekdayIndices).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(mon.weeks[0]!.slice(0, 3).every((c) => !c.inYear)).toBe(true)
    expect(mon.weeks[0]![3]!.iso).toBe('2026-01-01')

    const sun = buildYearCalendarGrid(2026, [], 'distance', 'sunday')
    expect(sun.weekdayIndices).toEqual([6, 0, 1, 2, 3, 4, 5])
    expect(sun.weeks[0]!.slice(0, 4).every((c) => !c.inYear)).toBe(true)
    expect(sun.weeks[0]![4]!.iso).toBe('2026-01-01')
  })

  it('computes active days and longest consecutive streak across month boundaries', () => {
    const grid = buildYearCalendarGrid(
      2026,
      [
        row('2026-01-30'),
        row('2026-01-31'),
        row('2026-02-01'),
        row('2026-02-02'),
        row('2026-02-05'),
        row('2026-02-06'),
      ],
      'distance',
      'monday',
    )

    expect(grid.activeDays).toBe(6)
    expect(grid.longestStreak).toBe(4)
  })

  it('quantizes intensity by quartiles and keeps 0-distance active days at level 1', () => {
    const grid = buildYearCalendarGrid(
      2026,
      [
        row('2026-03-01', { totalDistance: 0, activityCount: 1 }),
        row('2026-03-02', { totalDistance: 10000 }),
        row('2026-03-03', { totalDistance: 20000 }),
        row('2026-03-04', { totalDistance: 30000 }),
        row('2026-03-05', { totalDistance: 400000 }), // large outlier should not crush 20k/30k to level 1
      ],
      'distance',
      'monday',
    )

    const cells = new Map(grid.weeks.flat().map((c) => [c.iso, c]))
    expect(cells.get('2026-03-01')?.level).toBe(1)
    expect(cells.get('2026-03-02')?.level).toBe(1)
    expect(cells.get('2026-03-03')?.level).toBe(2)
    expect(cells.get('2026-03-04')?.level).toBe(3)
    expect(cells.get('2026-03-05')?.level).toBe(4)
    expect(cells.get('2026-03-06')?.level).toBe(0)
  })

  it('assigns level 4 when all active positive days have the same metric value', () => {
    const grid = buildYearCalendarGrid(
      2026,
      [row('2026-04-01'), row('2026-04-02')],
      'count',
      'monday',
    )
    const cells = new Map(grid.weeks.flat().map((c) => [c.iso, c]))
    expect(cells.get('2026-04-01')?.level).toBe(4)
    expect(cells.get('2026-04-02')?.level).toBe(4)
  })
})

describe('buildYearCumulativeSeries', () => {
  it('cuts off at todayIso during an in-progress year and sums raw SI before conversion', () => {
    const series = buildYearCumulativeSeries(
      2026,
      [row('2026-01-02', { totalDistance: 10540 }), row('2026-01-04', { totalDistance: 10540 })],
      'distance',
      'metric',
      '2026-01-05',
    )

    expect(series).toEqual([
      { date: '2026-01-01', value: 0 },
      { date: '2026-01-02', value: 10.5 },
      { date: '2026-01-03', value: 10.5 },
      { date: '2026-01-04', value: 21.1 },
      { date: '2026-01-05', value: 21.1 },
    ])
  })

  it('covers the full year for past years and supports imperial units', () => {
    const series = buildYearCumulativeSeries(
      2025,
      [row('2025-12-31', { totalDistance: 16093.4, totalElevationGain: 100 })],
      'elevation',
      'imperial',
      '2026-06-01',
    )

    expect(series).toHaveLength(365)
    expect(series[0]).toEqual({ date: '2025-01-01', value: 0 })
    expect(series[series.length - 1]).toEqual({ date: '2025-12-31', value: 328 })
  })

  it('returns an empty array when the year has not started yet', () => {
    expect(buildYearCumulativeSeries(2027, [], 'distance', 'metric', '2026-11-25')).toEqual([])
  })
})

describe('accumulateValues', () => {
  it('computes running totals without floating-point noise', () => {
    expect(accumulateValues([0.1, 0.2, 0, 1.5])).toEqual([0.1, 0.3, 0.3, 1.8])
  })
})
