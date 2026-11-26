import type { StreamMetric } from '../types'
import type { AlignedTrackPoint } from './trackTelemetry'
import { gradeColor } from './trackTelemetry'

/** Summary of one stretch of an aligned track (e.g. a range selected on the elevation profile). */
export interface SegmentStats {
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
  /** Mean of the speed samples in km/h, or `null`. */
  avgSpeedKmh: number | null
  /** Mean of the heart-rate samples in bpm, or `null`. */
  avgHr: number | null
  /** Mean of the power samples in watts, or `null`. */
  avgPower: number | null
}

function mean(values: readonly (number | null)[]): number | null {
  let sum = 0
  let count = 0
  for (const v of values) {
    if (v !== null) {
      sum += v
      count += 1
    }
  }
  return count > 0 ? sum / count : null
}

/**
 * Computes distance, climbing and average metrics between two track indices
 * (inclusive, in either order).
 *
 * @param points - Aligned track points.
 * @param from - One end index.
 * @param to - The other end index.
 * @returns Stats for the stretch, or `null` when it holds fewer than two points.
 */
export function computeSegmentStats(
  points: readonly AlignedTrackPoint[],
  from: number,
  to: number,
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
    avgGradePct: hasEle && distanceM > 0 ? ((lastEle! - firstEle!) / distanceM) * 100 : null,
    maxGradePct: maxGrade,
    avgSpeedKmh: mean(slice.map((p) => p.speedKmh)),
    avgHr: mean(slice.map((p) => p.hr)),
    avgPower: mean(slice.map((p) => p.power)),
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
  projected: readonly { x: number; y: number }[],
  x: number,
  y: number,
  maxDistancePx: number,
): number | null {
  let best: number | null = null
  let bestDist = maxDistancePx * maxDistancePx
  for (let i = 0; i < projected.length; i += 1) {
    const p = projected[i]!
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
