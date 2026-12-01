import { computeBearing } from './map3d'

/**
 * A smoothed camera path along a route, for animations that follow a rider.
 *
 * The route is resampled at an even spacing and smoothed, so GPS noise and sparse samples do not
 * shake the frame. The heading looks along a long stretch of the smoothed road and ignores small
 * bends: it only turns once the road has swung past a dead band, and drifts back onto the road's
 * direction slowly, so short corners and zigzags leave the view still.
 */
export interface CameraPath {
  /** Spacing of the resampled path, in metres. */
  stepM: number
  lng: Float64Array
  lat: Float64Array
  /** Unwrapped heading in degrees at each path sample (consecutive values never jump by 180°). */
  heading: Float64Array
  /** Distance along the path of each input point, in metres. */
  pointM: Float64Array
  /**
   * Smoothed ground elevation in metres at each path sample, or `null` when some points have none.
   * Following it instead of the terrain under the centre keeps a 3D camera from bobbing over bumps.
   */
  ground: Float64Array | null
}

export interface CameraPathOptions {
  /** Gaussian sigma of the position smoothing, in metres. */
  centerSigmaM: number
  /** How far ahead the heading looks along the smoothed road, in metres. */
  headingWindowM: number
  /** Bends that swing the road by less than this leave the heading where it is, in degrees. */
  deadbandDeg: number
  /** Distance over which the heading drifts most of the way back onto the road, in metres. */
  recenterM: number
  /** Gaussian sigma of the final heading smoothing, in metres. */
  headingSigmaM: number
}

/** Most path samples kept; longer routes get a wider spacing. */
const MAX_SAMPLES = 40_000
const MIN_STEP_M = 5
/** Gaussian sigma of the ground elevation smoothing, in metres. */
const GROUND_SIGMA_M = 250

/** Shortest signed difference `b - a` between two bearings, in (-180, 180]. */
export function bearingDelta(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180
}

/** Unwraps bearings so consecutive values never jump by more than 180°. */
export function unwrapBearings(values: readonly number[]): number[] {
  const out: number[] = []
  for (const v of values) {
    const prev = out[out.length - 1]
    out.push(prev === undefined ? v : prev + bearingDelta(prev, v))
  }
  return out
}

/** Gaussian smoothing with edge clamping. */
export function gaussianSmooth(values: ArrayLike<number>, sigma: number): number[] {
  const n = values.length
  if (sigma <= 0 || n === 0) return Array.from(values)
  const radius = Math.ceil(sigma * 3)
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, k) =>
    Math.exp(-((k - radius) ** 2) / (2 * sigma * sigma)),
  )
  const out: number[] = Array.from({ length: n }, () => 0)
  for (let i = 0; i < n; i += 1) {
    let sum = 0
    let wsum = 0
    for (let k = -radius; k <= radius; k += 1) {
      const w = kernel[k + radius]!
      sum += values[Math.min(n - 1, Math.max(0, i + k))]! * w
      wsum += w
    }
    out[i] = sum / wsum
  }
  return out
}

/**
 * Follows a heading sequence lazily: differences inside `deadbandDeg` are only closed at
 * `recenterRate` per step, larger ones are followed at once down to the edge of the band.
 *
 * @param targets - Unwrapped headings, one per step.
 * @param deadbandDeg - Half-width of the band, in degrees.
 * @param recenterRate - Share of the remaining difference closed per step (0–1).
 * @returns The followed headings, unwrapped.
 */
export function steadyHeadings(
  targets: readonly number[],
  deadbandDeg: number,
  recenterRate: number,
): number[] {
  const out: number[] = []
  let cam = targets[0] ?? 0
  for (const target of targets) {
    const diff = target - cam
    const excess = Math.sign(diff) * Math.max(0, Math.abs(diff) - deadbandDeg)
    cam += excess + (diff - excess) * recenterRate
    out.push(cam)
  }
  return out
}

/** Metres per degree of longitude and latitude around `lat`. */
function metresPerDegree(lat: number): [number, number] {
  return [111_320 * Math.cos((lat * Math.PI) / 180), 110_540]
}

/**
 * Builds the camera path for a route.
 *
 * @param points - Route points in riding order (at least one).
 * @param options - Smoothing and heading settings.
 * @returns The path; a single point yields a one-sample path heading north.
 */
export function buildCameraPath(
  points: readonly { lng: number; lat: number; elevationM?: number | null }[],
  options: CameraPathOptions,
): CameraPath {
  const n = points.length
  const [mx, my] = metresPerDegree(points[0]?.lat ?? 0)
  const pointM = new Float64Array(n)
  for (let i = 1; i < n; i += 1) {
    const a = points[i - 1]!
    const b = points[i]!
    pointM[i] = pointM[i - 1]! + Math.hypot((b.lng - a.lng) * mx, (b.lat - a.lat) * my)
  }
  const totalM = n > 0 ? pointM[n - 1]! : 0
  const stepM = Math.max(MIN_STEP_M, totalM / (MAX_SAMPLES - 1))
  const count = Math.max(1, Math.floor(totalM / stepM) + 1)

  // Resample evenly along the route.
  const rawLng = new Float64Array(count)
  const rawLat = new Float64Array(count)
  const hasGround = n > 0 && points.every((p) => typeof p.elevationM === 'number')
  const rawGround = new Float64Array(count)
  let j = 0
  for (let k = 0; k < count; k += 1) {
    const d = Math.min(totalM, k * stepM)
    while (j < n - 2 && pointM[j + 1]! <= d) j += 1
    const a = points[j]
    const b = points[Math.min(n - 1, j + 1)]
    if (!a || !b) continue
    const span = pointM[Math.min(n - 1, j + 1)]! - pointM[j]!
    const f = span > 0 ? Math.min(1, Math.max(0, (d - pointM[j]!) / span)) : 0
    rawLng[k] = a.lng + (b.lng - a.lng) * f
    rawLat[k] = a.lat + (b.lat - a.lat) * f
    if (hasGround) rawGround[k] = a.elevationM! + (b.elevationM! - a.elevationM!) * f
  }

  const lng = Float64Array.from(gaussianSmooth(rawLng, options.centerSigmaM / stepM))
  const lat = Float64Array.from(gaussianSmooth(rawLat, options.centerSigmaM / stepM))

  // Heading from a little behind to well ahead on the smoothed road.
  const ahead = Math.max(1, Math.round(options.headingWindowM / stepM))
  const behind = Math.max(1, Math.round(ahead / 4))
  const targets: number[] = []
  let last = 0
  for (let k = 0; k < count; k += 1) {
    const a = Math.max(0, k - behind)
    const b = Math.min(count - 1, k + ahead)
    if (b > a && (lng[a] !== lng[b] || lat[a] !== lat[b])) {
      last = computeBearing(lng[a]!, lat[a]!, lng[b]!, lat[b]!)
    }
    targets.push(last)
  }
  const recenterRate = Math.min(1, stepM / Math.max(stepM, options.recenterM))
  const steady = steadyHeadings(unwrapBearings(targets), options.deadbandDeg, recenterRate)
  const heading = Float64Array.from(gaussianSmooth(steady, options.headingSigmaM / stepM))

  const ground = hasGround
    ? Float64Array.from(gaussianSmooth(rawGround, GROUND_SIGMA_M / stepM))
    : null

  return { stepM, lng, lat, heading, pointM, ground }
}

/** Camera position, heading (0–360) and smoothed ground elevation at a distance along the path. */
export function cameraAtDistance(
  path: CameraPath,
  distanceM: number,
): { lng: number; lat: number; bearing: number; groundM: number | null } {
  const last = path.lng.length - 1
  const x = Math.min(last, Math.max(0, distanceM / path.stepM))
  const k = Math.min(Math.max(0, last - 1), Math.floor(x))
  const f = last > 0 ? x - k : 0
  const k1 = Math.min(last, k + 1)
  const heading = path.heading[k]! + (path.heading[k1]! - path.heading[k]!) * f
  return {
    lng: path.lng[k]! + (path.lng[k1]! - path.lng[k]!) * f,
    lat: path.lat[k]! + (path.lat[k1]! - path.lat[k]!) * f,
    bearing: ((heading % 360) + 360) % 360,
    groundM: path.ground ? path.ground[k]! + (path.ground[k1]! - path.ground[k]!) * f : null,
  }
}

/** Distance along the path at a fractional input-point index. */
export function pathDistanceAtIndex(path: CameraPath, index: number): number {
  const last = path.pointM.length - 1
  if (last <= 0) return 0
  const x = Math.min(last, Math.max(0, index))
  const k = Math.min(last - 1, Math.floor(x))
  return path.pointM[k]! + (path.pointM[k + 1]! - path.pointM[k]!) * (x - k)
}
