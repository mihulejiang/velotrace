export type FastingInterval = {
  fast_start_time: string
  fast_end_time: string | null
  status: string
}

function endTime(fast: FastingInterval): number {
  if (fast.fast_end_time !== null) return Date.parse(fast.fast_end_time)
  // A cancelled session without an end time has no extent.
  return fast.status === 'in_progress' ? Infinity : -Infinity
}

/** Fasts may touch at an endpoint, including when one is still in progress. */
export function fastingOverlaps(a: FastingInterval, b: FastingInterval): boolean {
  return (
    Math.max(Date.parse(a.fast_start_time), Date.parse(b.fast_start_time)) <
    Math.min(endTime(a), endTime(b))
  )
}

/** Checks the merged interval before calculating the whole seconds stored by the server. */
export function fastingDuration(fast: FastingInterval): number | string | null {
  if (fast.fast_end_time === null) {
    if (fast.status === 'completed' || fast.status === 'broken') {
      return 'A completed or broken fasting session needs an end time'
    }
    return null
  }
  if (fast.status === 'in_progress') return 'A fasting session in progress cannot have an end time'
  const elapsed = Date.parse(fast.fast_end_time) - Date.parse(fast.fast_start_time)
  if (elapsed < 0) return 'Fasting session cannot end before it started'
  const seconds = Math.floor(elapsed / 1000)
  if (seconds > 2_147_483_647) return 'Fasting session is too long'
  return seconds
}
