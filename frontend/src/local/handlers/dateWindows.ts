import { addDaysIsoDate, problemResponse } from './httpHelpers'

const MAX_TRAINING_LOAD_DAYS = 2 * 366

export function validWindowDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    return false
  }
  // Date.parse can silently carry invalid days (such as February 30) into the next month.
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

/** Resolves the inclusive training chart window before reading or computing any loads. */
export function trainingLoadWindow(
  search: URLSearchParams,
  today: string,
): { startDate: string; endDate: string } | Response {
  const endDate = search.get('end_date') ?? today
  const requestedStart = search.get('start_date')
  if (!validWindowDate(endDate) || (requestedStart !== null && !validWindowDate(requestedStart))) {
    return problemResponse(422, 'validation-failed', 'Invalid date')
  }
  const startDate = requestedStart ?? addDaysIsoDate(endDate, -89)
  const days = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1
  if (days < 1)
    return problemResponse(400, 'invalid-input', 'start_date must not be after end_date')
  if (days > MAX_TRAINING_LOAD_DAYS) {
    return problemResponse(
      400,
      'invalid-input',
      `The window may span at most ${MAX_TRAINING_LOAD_DAYS} days`,
    )
  }
  return { startDate, endDate }
}

/** First local day included by the requested health history interval. */
export function healthIntervalCutoff(interval: string | null, today: string): string | null {
  switch (interval) {
    case 'last_7_days':
      return addDaysIsoDate(today, -6)
    case 'last_30_days':
      return addDaysIsoDate(today, -29)
    case 'last_90_days':
      return addDaysIsoDate(today, -89)
    case 'last_year':
      return addDaysIsoDate(today, -364)
    case 'all_time':
    default:
      return null
  }
}
