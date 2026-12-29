import type { ActivityStream, StreamMetric } from '../types'
import type { AlignedTrackPoint, TrackMetricSummary } from './trackTelemetry'
import { gradeColor, summarizeTrackMetrics } from './trackTelemetry'

/** Summary of one stretch of an aligned track (e.g. a range selected on the elevation profile). */
export interface SegmentStats extends TrackMetricSummary {
  /** Distance covered between the two ends, in metres. */
  distanceM: number
  /** Total ascent in metres, or `null` without elevation data. */
  gainM: number | null
  /** Total descent in metres (positive), or `null` without elevation data. */
  lossM: number | null
  /** Net elevation change over distance, in percent, or `null`. */
  avgGradePct: number | null
  /** Steepest smoothed grade in the stretch, or `null`. */
  maxGradePct: number | null
}

/**
 * Pass the original metre range and disambiguate samples that share a distance.
 * @param points - Analysis chart samples before any trimming or masking.
 * @param lo - Inclusive start index.
 * @param hi - Inclusive end index.
 * @returns Query fields that segmentBounds can resolve on the same chart.
 */
export function chartRangeQuery(points: readonly AlignedTrackPoint[], lo: number, hi: number) {
  const repeated = (i: number) =>
    points[i - 1]?.distanceM === points[i]!.distanceM ||
    points[i + 1]?.distanceM === points[i]!.distanceM
  return {
    fromM: String(points[lo]!.distanceM),
    toM: String(points[hi]!.distanceM),
    ...(repeated(lo) ? { fromIndex: String(lo) } : {}),
    ...(repeated(hi) ? { toIndex: String(hi) } : {}),
  }
}

/**
 * Resolves a shared distance range on the original chart, before privacy masking.
 *
 * @param points - Chart samples in non-decreasing distance order.
 * @param from - Start in cumulative metres.
 * @param to - End in cumulative metres.
 * @param fromIndex - Optional start sample to distinguish a pause or GPS break.
 * @param toIndex - Optional end sample at a repeated distance.
 * @returns Inclusive chart indices, or null for an invalid or stale range.
 */
export function segmentBounds(
  points: readonly AlignedTrackPoint[],
  from: number,
  to: number,
  fromIndex?: number,
  toIndex?: number,
): [number, number] | null {
  const epsilon = 0.001
  if (points.length < 2 || !(from >= 0 && to > from && to <= points.at(-1)!.distanceM + epsilon))
    return null
  const matches = (index: number, metres: number) => {
    const point = points[index]
    return Number.isInteger(index) && !!point && Math.abs(point.distanceM - metres) <= epsilon
  }
  if (fromIndex !== undefined && !matches(fromIndex, from)) return null
  if (toIndex !== undefined && !matches(toIndex, to)) return null
  const lo = fromIndex ?? points.findIndex((p) => p.distanceM >= from - epsilon)
  let hi = toIndex ?? points.length - 1
  while (hi > lo && points[hi]!.distanceM > to + epsilon) hi--
  if (lo < 0 || hi <= lo || points[hi]!.distanceM <= points[lo]!.distanceM) return null
  return [lo, hi]
}

/**
 * Computes distance, climbing and average metrics between two track indices
 * (inclusive, in either order).
 *
 * @param points - Aligned track points.
 * @param from - One end index.
 * @param to - The other end index.
 * @param streams - Original streams used to average measurements within the selection.
 * @returns Stats for the stretch, or `null` when it holds fewer than two points.
 */
export function computeSegmentStats(
  points: readonly AlignedTrackPoint[],
  from: number,
  to: number,
  streams: readonly ActivityStream[] = [],
): SegmentStats | null {
  const start = Math.max(0, Math.min(from, to))
  const end = Math.min(points.length - 1, Math.max(from, to))
  if (end - start < 1) return null
  const slice = points.slice(start, end + 1)
  const first = slice[0]!
  const last = slice[slice.length - 1]!
  const distanceM = last.distanceM - first.distanceM

  let gain = 0
  let loss = 0
  let prevEle: number | null = null
  let firstEle: number | null = null
  let lastEle: number | null = null
  let maxGrade: number | null = null
  for (const p of slice) {
    if (p.breakBefore) prevEle = null
    if (p.elevationM !== null) {
      if (prevEle !== null) {
        const delta = p.elevationM - prevEle
        if (delta > 0) gain += delta
        else loss -= delta
      }
      prevEle = p.elevationM
      firstEle ??= p.elevationM
      lastEle = p.elevationM
    }
    if (p.gradePct !== null && (maxGrade === null || p.gradePct > maxGrade)) {
      maxGrade = p.gradePct
    }
  }
  const hasEle = firstEle !== null && lastEle !== null

  return {
    distanceM,
    gainM: hasEle ? gain : null,
    lossM: hasEle ? loss : null,
    avgGradePct: hasEle && distanceM > 0 ? ((gain - loss) / distanceM) * 100 : null,
    maxGradePct: maxGrade,
    ...summarizeTrackMetrics(points, streams, [start, end]),
  }
}

/** One colour band of the elevation profile, as a fraction of the total distance. */
export interface GradeStop {
  from: number
  to: number
  color: string
}

/**
 * Splits the track into consecutive runs of the same grade colour, so the
 * elevation profile can be filled with the same climb colours as the map.
 *
 * @param points - Aligned track points.
 * @returns Colour bands covering 0–1 of the total distance; empty without grade data.
 */
export function gradeStops(points: readonly AlignedTrackPoint[]): GradeStop[] {
  const total = points[points.length - 1]?.distanceM ?? 0
  if (total <= 0) return []
  const stops: GradeStop[] = []
  for (let i = 1; i < points.length; i += 1) {
    const grade = points[i]!.gradePct
    if (grade === null) continue
    const color = gradeColor(grade)
    const from = points[i - 1]!.distanceM / total
    const to = points[i]!.distanceM / total
    const prev = stops[stops.length - 1]
    if (prev && prev.color === color && Math.abs(prev.to - from) < 1e-9) {
      prev.to = to
    } else {
      stops.push({ from, to, color })
    }
  }
  return stops
}

/**
 * Finds the track point closest to a screen position, for hovering the map.
 *
 * @param projected - Screen positions of the track points, in track order.
 * @param x - Pointer x in the same pixel space.
 * @param y - Pointer y in the same pixel space.
 * @param maxDistancePx - Farthest a point may be from the pointer to count.
 * @returns The nearest point's index, or `null` when none is close enough.
 */
export function nearestProjectedIndex(
  projected: readonly ({ x: number; y: number } | null)[],
  x: number,
  y: number,
  maxDistancePx: number,
): number | null {
  let best: number | null = null
  let bestDist = maxDistancePx * maxDistancePx
  for (let i = 0; i < projected.length; i += 1) {
    const p = projected[i]
    if (!p) continue
    const d = (p.x - x) ** 2 + (p.y - y) ** 2
    if (d <= bestDist) {
      bestDist = d
      best = i
    }
  }
  return best
}

/**
 * Blanks the telemetry a viewer may not see, so every consumer of the aligned
 * track (map colouring, HUD, profile, metric charts) honours the activity's
 * privacy flags.
 *
 * @param points - Aligned track points.
 * @param canView - Whether a stream metric is visible to the viewer.
 * @returns The track with hidden metrics set to `null`.
 */
export function withVisibleMetrics(
  points: readonly AlignedTrackPoint[],
  canView: (metric: StreamMetric) => boolean,
): AlignedTrackPoint[] {
  const ele = canView('elevation')
  const speed = canView('velocity')
  const hr = canView('hr')
  const power = canView('power')
  const cadence = canView('cadence')
  if (ele && speed && hr && power && cadence) return [...points]
  return points.map((p) => ({
    ...p,
    elevationM: ele ? p.elevationM : null,
    gradePct: ele ? p.gradePct : null,
    speedKmh: speed ? p.speedKmh : null,
    hr: hr ? p.hr : null,
    power: power ? p.power : null,
    cadence: cadence ? p.cadence : null,
  }))
}
