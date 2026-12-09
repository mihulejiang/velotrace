import { describe, expect, it } from 'vitest'

import { bucketRideTimes, indexAtBucket } from '../timelineBuckets'

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 9).getTime()

describe('bucketRideTimes', () => {
  it('returns no buckets without rides', () => {
    expect(bucketRideTimes([]).list).toEqual([])
  })

  it('buckets long ranges by month, keeping empty months', () => {
    const times = [at(2026, 1, 5), at(2026, 1, 20), at(2026, 4, 2), at(2026, 6, 30)]
    const { unit, list } = bucketRideTimes(times)
    expect(unit).toBe('month')
    expect(list.map((b) => b.count)).toEqual([2, 0, 0, 1, 0, 1])
    expect(new Date(list[0]!.start).getDate()).toBe(1)
  })

  it('buckets short ranges by Monday-based week', () => {
    // 2026-12-02 is a Wednesday; 2026-12-08 the next Tuesday.
    const times = [at(2026, 12, 2), at(2026, 12, 6), at(2026, 12, 8)]
    const { unit, list } = bucketRideTimes(times)
    expect(unit).toBe('week')
    expect(list.map((b) => b.count)).toEqual([2, 1])
    expect(new Date(list[0]!.start).getDay()).toBe(1)
  })
})

describe('indexAtBucket', () => {
  const times = [at(2026, 1, 5), at(2026, 1, 20), at(2026, 4, 2), at(2026, 6, 30)]
  const { list } = bucketRideTimes(times)

  it('shows rides up to the end of the scrubbed bucket', () => {
    expect(indexAtBucket(times, list, 0)).toBe(1)
    expect(indexAtBucket(times, list, 2)).toBe(1)
    expect(indexAtBucket(times, list, 3)).toBe(2)
  })

  it('shows every ride at the last bucket', () => {
    expect(indexAtBucket(times, list, list.length - 1)).toBeNull()
  })
})
