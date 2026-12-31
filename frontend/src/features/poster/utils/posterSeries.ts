import type { Rect } from './posterLayout'

/**
 * Evenly picks at most `count` values, keeping the first and the last.
 *
 * @param values - The values.
 * @param count - The most to keep.
 * @returns The picked values, in order.
 */
export function downsample<T>(values: readonly T[], count: number): T[] {
  if (values.length <= count) return [...values]
  if (count <= 1) return values.slice(0, Math.max(0, count))
  const step = (values.length - 1) / (count - 1)
  return Array.from({ length: count }, (_, i) => values[Math.round(i * step)]!)
}

/**
 * Centred moving average over `window` samples; a gap (`null`) stays a gap and is left out of its neighbours'
 * averages.
 *
 * @param values - Values in order.
 * @param window - Samples averaged around each one (odd works best).
 * @returns The smoothed values.
 */
export function smooth(values: readonly (number | null)[], window: number): (number | null)[] {
  const half = Math.floor(Math.max(1, window) / 2)
  let lo = 0,
    hi = 0,
    sum = 0,
    count = 0
  return values.map((v, i) => {
    while (hi < Math.min(values.length, i + half + 1)) {
      const next = values[hi++]
      if (next != null && Number.isFinite(next)) {
        sum += next
        count++
      }
    }
    while (lo < i - half) {
      const prev = values[lo++]
      if (prev != null && Number.isFinite(prev)) {
        sum -= prev
        count--
      }
    }
    return v !== null && Number.isFinite(v) ? sum / count : null
  })
}

export interface DistanceSeries {
  values: (number | null)[]
  fractions: number[]
}

/** Thin by distance, retaining the most pronounced change in each occupied bin. */
function takeIndices(
  distances: readonly number[],
  start: number,
  values: readonly (number | null)[],
  count: number,
) {
  const last = values.length - 1
  const from = distances[start]!
  const span = distances[start + last]! - from
  if (values.length <= count) return values.map((_, i) => i)
  if (count === 2 || !span) return [0, last]
  const picked = [0]
  let previous = -1
  let largest = -1
  for (let i = 1; i < last; i++) {
    const fraction = (distances[start + i]! - from) / span
    const bin = Math.min(count - 3, Math.floor(fraction * (count - 2)))
    const baseline = values[0]! + fraction * (values[last]! - values[0]!)
    const change = Math.abs(values[i]! - baseline)
    if (bin !== previous) {
      previous = bin
      picked.push(i)
      largest = change
    } else if (change > largest) {
      picked[picked.length - 1] = i
      largest = change
    }
  }
  picked.push(last)
  return picked
}

/** Keep original distance positions across smoothing, thinning, pauses and missing readings. */
export function distanceSeries(
  distances: readonly number[],
  values: readonly (number | null)[],
  max: number,
  breaks: readonly number[] = [],
  window = 1,
): DistanceSeries {
  const result: DistanceSeries = { values: [], fractions: [] }
  const from = distances[0] ?? 0
  const span = (distances.at(-1) ?? 0) - from
  if (!(span > 0) || distances.length !== values.length) return result
  const starts = new Set(breaks)
  let start = 0
  const valid = (i: number) => Number.isFinite(values[i]) && Number.isFinite(distances[i])
  while (start < values.length) {
    if (!valid(start)) {
      start++
      continue
    }
    let end = start + 1
    while (end < values.length && valid(end) && !starts.has(end)) end++
    const samples = values.slice(start, end)
    const smoothed = window > 1 ? smooth(samples, window) : samples
    const width = distances[end - 1]! - distances[start]!
    const count = Math.max(2, Math.round((max * width) / span))
    if (result.values.length) {
      result.values.push(null)
      result.fractions.push(0)
    }
    for (const i of takeIndices(distances, start, smoothed, count)) {
      result.values.push(smoothed[i]!)
      result.fractions.push((distances[start + i]! - from) / span)
    }
    start = end
  }
  return result
}

/** Equally spaced series, including discontinuities. */
export function sampleSeries(
  values: readonly (number | null)[],
  max: number,
  breaks: readonly number[] = [],
  window = 1,
): (number | null)[] {
  if (values.length < 2) return [...values]
  return distanceSeries(
    values.map((_, i) => i),
    values,
    max,
    breaks,
    window,
  ).values
}

/**
 * Projects a series into a box: x across by distance, y from its minimum to maximum. Gaps (`null`) break the line.
 *
 * @param values - Values in order.
 * @param box - Target box.
 * @returns Line runs between gaps, each a list of points; empty when the series has no value.
 */
export function seriesRuns(
  values: readonly (number | null)[],
  box: Rect,
  fractions?: readonly number[],
): { x: number; y: number }[][] {
  // A solitary reading cannot form a line and must not flatten the visible runs.
  const present = values.filter(
    (v, i): v is number =>
      Number.isFinite(v) && (Number.isFinite(values[i - 1]) || Number.isFinite(values[i + 1])),
  )
  if (present.length === 0) return []
  const min = present.reduce((a, b) => Math.min(a, b), Infinity)
  const span = present.reduce((a, b) => Math.max(a, b), -Infinity) - min || 1
  const step = values.length > 1 ? box.width / (values.length - 1) : 0
  const runs: { x: number; y: number }[][] = []
  let run: { x: number; y: number }[] = []
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      if (run.length) runs.push(run)
      run = []
      return
    }
    run.push({
      x: box.x + (fractions ? fractions[i]! * box.width : i * step),
      y: box.y + box.height - ((v - min) / span) * box.height,
    })
  })
  if (run.length) runs.push(run)
  return runs
}
