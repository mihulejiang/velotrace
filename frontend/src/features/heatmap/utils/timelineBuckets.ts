/** One step of the heatmap timeline: a calendar month, or a week for short ranges. */
export interface TimelineBucket {
  /** Bucket start, epoch ms (local time). */
  start: number
  /** Next bucket's start, epoch ms. */
  end: number
  /** Rides that started inside the bucket. */
  count: number
}

/** Ranges shorter than this are bucketed by week; longer ones by month. */
const WEEKLY_SPAN_MS = 120 * 86_400_000
const WEEK_MS = 7 * 86_400_000

/**
 * Groups ride start times (oldest first) into contiguous buckets from the first ride to the
 * last, empty ones included, so the bars read as a calendar.
 */
export function bucketRideTimes(times: readonly number[]): {
  unit: 'week' | 'month'
  list: TimelineBucket[]
} {
  if (times.length === 0) return { unit: 'month', list: [] }
  const first = times[0]!
  const last = times[times.length - 1]!
  const unit = last - first < WEEKLY_SPAN_MS ? 'week' : 'month'

  const list: TimelineBucket[] = []
  if (unit === 'week') {
    const day = new Date(first)
    day.setHours(0, 0, 0, 0)
    // Weeks start on Monday.
    day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
    for (let start = day.getTime(); start <= last; start += WEEK_MS) {
      list.push({ start, end: start + WEEK_MS, count: 0 })
    }
  } else {
    const cursor = new Date(first)
    cursor.setHours(0, 0, 0, 0)
    cursor.setDate(1)
    while (cursor.getTime() <= last) {
      const start = cursor.getTime()
      cursor.setMonth(cursor.getMonth() + 1)
      list.push({ start, end: cursor.getTime(), count: 0 })
    }
  }

  let b = 0
  for (const time of times) {
    while (b < list.length - 1 && time >= list[b]!.end) b++
    list[b]!.count++
  }
  return { unit, list }
}

/**
 * Replay index for a scrub onto bucket `bucket`: the last ride started before the bucket ends,
 * or `null` (every ride) at the final bucket.
 */
export function indexAtBucket(
  times: readonly number[],
  list: readonly TimelineBucket[],
  bucket: number,
): number | null {
  if (bucket >= list.length - 1) return null
  const end = list[bucket]!.end
  let index = -1
  for (let i = 0; i < times.length; i++) {
    if (times[i]! < end) index = i
    else break
  }
  return Math.max(0, index)
}
