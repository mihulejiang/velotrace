import { MercatorCoordinate, type CustomRenderMethodInput } from 'maplibre-gl'
import { heatLevel } from './heatColor'

/**
 * @property lng - Longitude in degrees.
 * @property lat - Latitude in degrees.
 * @property value - Distinct ride count for heat, elevation in metres otherwise.
 * @property distanceM - Cumulative GPS distance in metres.
 * @property sourceIndex - Index in the aligned ride before splitting at sensor gaps.
 * @property trackId - Owning ride for picking and highlighting on a multi-ride map.
 */
export interface TracePoint {
  sourceIndex?: number
  trackId?: string
  lng: number
  lat: number
  value: number
  distanceM: number
}

/**
 * @property paths - Continuous drawable segments in ride order.
 * @property distanceM - Cumulative distance at the final plotted point.
 * @property min - Minimum plotted value.
 * @property max - Maximum plotted value.
 * @property heatGridLevel - Whole map zoom at which the heat runs were sampled.
 */
export interface SampleData {
  paths: TracePoint[][]
  distanceM: number
  min: number
  max: number
  heatGridLevel?: number
}

interface Origin {
  x: number
  y: number
  scale: number
}

export interface Vertex extends TracePoint {
  x: number
  y: number
  ground: number
  top: number
  level: number
}

export interface Scene {
  origin: Origin
  paths: Vertex[][]
  center: [number, number]
  span: number
}

function samePosition(a: TracePoint, b: TracePoint) {
  return a.trackId === b.trackId && a.lng === b.lng && a.lat === b.lat
}

// Apply the two halves of a smooth step to a change in count. Adjacent ramps
// can overlap on short runs: add their contributions rather than erasing the first.
function blendJoin(left: Vertex[], right: Vertex[], radiusM: number) {
  const end = left[left.length - 1]!
  const start = right[0]!
  const shorter = Math.min(
    end.distanceM - left[0]!.distanceM,
    right[right.length - 1]!.distanceM - start.distanceM,
  )
  // Preserve long gradients. Stop at the next join so every raw endpoint remains
  // available to its own transition, including the closing seam of a loop.
  const halfWidth = Math.min(shorter, Math.max(0.45 * shorter, radiusM))
  const delta = start.level - end.level
  if (halfWidth <= 0 || delta === 0) return
  for (const path of [left, right]) {
    const step = path === left ? -1 : 1
    const edge = path === left ? end : start
    for (let i = path === left ? path.length - 1 : 0; i >= 0 && i < path.length; i += step) {
      const point = path[i]!
      const distance = Math.abs(point.distanceM - edge.distanceM)
      if (distance >= halfWidth) break
      const t = (1 - distance / halfWidth) * 0.5
      point.level -= step * delta * t * t * (3 - 2 * t)
    }
  }
}

function joinHeatRuns(runs: Vertex[][], radiusM: number) {
  const paths: Vertex[][] = []
  let first = 0
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!
    const end = run[run.length - 1]!
    const next = runs[i + 1]?.[0]
    if (next && samePosition(end, next) && end.distanceM === next.distanceM) {
      blendJoin(run, runs[i + 1]!, radiusM)
      continue
    }
    if (i > first && samePosition(end, runs[first]![0]!)) blendJoin(run, runs[first]!, radiusM)
    // Adjacent runs share a vertex. Keep one copy for a continuous GPU strip and tangent.
    paths.push(
      runs.slice(first, i + 1).flatMap((part, j) => (j === i - first ? part : part.slice(0, -1))),
    )
    first = i + 1
  }
  return paths
}

/** Build independent paths in local metres. Only the base of a heat ribbon follows terrain. */
export function makeScene(
  data: SampleData,
  sample: 'heat' | 'elevation',
  groundAt: (p: TracePoint) => number = () => 0,
  factor = 1,
): Scene {
  const source = data.paths.filter((path) => path.length > 1)
  if (!source.length) throw new Error('Empty trace')
  let west = Infinity,
    east = -Infinity,
    south = Infinity,
    north = -Infinity
  for (const path of source) {
    for (const p of path) {
      west = Math.min(west, p.lng)
      east = Math.max(east, p.lng)
      south = Math.min(south, p.lat)
      north = Math.max(north, p.lat)
    }
  }
  const center: [number, number] = [(west + east) / 2, (south + north) / 2]
  const origin = MercatorCoordinate.fromLngLat(center)
  const scale = origin.meterInMercatorCoordinateUnits()
  let span = 0
  let datum = -Infinity
  const runs = source.map((path) =>
    path.map((p) => {
      const xy = MercatorCoordinate.fromLngLat([p.lng, p.lat])
      const x = (xy.x - origin.x) / scale
      const y = (xy.y - origin.y) / scale
      const ground = groundAt(p)
      span = Math.max(span, Math.abs(x) * 2, Math.abs(y) * 2)
      if (sample === 'elevation') datum = Math.max(datum, ground - (p.value - data.min) * factor)
      return {
        ...p,
        x,
        y,
        ground,
        top: 0,
        level:
          sample === 'heat'
            ? heatLevel(p.value, data.max)
            : (p.value - data.min) / Math.max(1, data.max - data.min),
      }
    }),
  )
  // Three six-pixel heat cells at the sampled grid zoom. No resampling on pan or fractional zoom.
  const radiusM =
    data.heatGridLevel === undefined ? 0 : 18 / (512 * 2 ** data.heatGridLevel * scale)
  const paths = sample === 'heat' ? joinHeatRuns(runs, radiusM) : runs
  if (!(span > 0)) throw new Error('Invalid trace extent')
  // Keep a constant vertical datum for the entire ride. Adding terrain at every vertex
  // here would count the climb twice and distort the measured height differences.
  const clearance = span * 0.006
  for (const path of paths) {
    for (const p of path) {
      if (sample === 'heat') {
        p.top = p.ground + clearance + span * 0.148 * p.level * factor
      } else {
        p.top = clearance + datum + (p.value - data.min) * factor
      }
    }
  }
  return { origin: { x: origin.x, y: origin.y, scale }, paths, center, span }
}

/** Translate before narrowing the map's high-precision matrix to GPU floats. */
export function localMatrix(m: ArrayLike<number>, o: Origin): Float32Array {
  const out = new Float32Array(16)
  for (let row = 0; row < 4; row++) {
    out[row + 12] = m[row + 12]! + m[row]! * o.x + m[row + 4]! * o.y
    for (let col = 0; col < 12; col += 4) out[row + col] = m[row + col]! * o.scale
  }
  return out
}

export interface GlobeProjection {
  origin: Origin
  data: CustomRenderMethodInput['defaultProjectionData']
}

/** Project the top edge with the same transform as the GPU for pointer picking. */
export function project(
  m: Float32Array,
  p: Pick<Vertex, 'x' | 'y' | 'top'>,
  width: number,
  height: number,
  globe?: GlobeProjection,
) {
  const flat = (i: number) => m[i]! * p.x + m[i + 4]! * p.y + m[i + 8]! * p.top + m[i + 12]!
  let dot = flat
  if (globe) {
    // Match the unit-sphere coordinates, horizon and projection blend in the ribbon shader.
    const { origin, data } = globe
    const lon = 2 * Math.PI * (origin.x + p.x * origin.scale - 0.5)
    const lat = 2 * Math.PI * (0.5 - origin.y - p.y * origin.scale)
    const radius = 1 + p.top / 6371008.8
    const x = (radius * Math.sin(lon)) / Math.cosh(lat)
    const y = radius * Math.tanh(lat)
    const z = (radius * Math.cos(lon)) / Math.cosh(lat)
    const plane = data.clippingPlane
    if (plane[0]! * x + plane[1]! * y + plane[2]! * z + plane[3]! < 0) return null
    const g = data.mainMatrix
    dot = (i) => {
      const sphere = g[i]! * x + g[i + 4]! * y + g[i + 8]! * z + g[i + 12]!
      return flat(i) * (1 - data.projectionTransition) + sphere * data.projectionTransition
    }
  }
  const w = dot(3)
  if (w <= 0) return null
  return { x: ((1 + dot(0) / w) * width) / 2, y: ((1 - dot(1) / w) * height) / 2, depth: w }
}

/** Bound the projected 3D endpoints at MapLibre's default vertical FOV, leaving room for controls. */
export function fitZoom(
  scene: Scene,
  width: number,
  height: number,
  bearing: number | null,
  pitch: number,
) {
  const yaw = ((bearing ?? 0) * Math.PI) / 180
  const tilt = (pitch * Math.PI) / 180
  const horizontal = width * (width < 680 ? 0.417 : 0.375)
  const vertical = Math.max(height * 0.23, height * 0.5 - 90)
  const camera = height * 1.5
  let metresPerPixel = scene.span / (height * 1.35)
  for (const path of scene.paths) {
    for (const p of path) {
      const x = p.x * Math.cos(yaw) + p.y * Math.sin(yaw)
      const y = p.y * Math.cos(yaw) - p.x * Math.sin(yaw)
      for (const z of [p.ground, p.top]) {
        // A full orbit must fit even when this point is nearest to the camera.
        if (bearing === null) {
          const radius = Math.hypot(x, y)
          const sin = Math.sin(tilt)
          const cos = Math.cos(tilt)
          metresPerPixel = Math.max(
            metresPerPixel,
            radius * Math.hypot(1 / horizontal, sin / camera) + (z * cos) / camera,
            radius * (cos / vertical + sin / camera) + z * (cos / camera - sin / vertical),
            radius * Math.abs(cos / vertical - sin / camera) + z * (cos / camera + sin / vertical),
          )
          continue
        }
        const dy = y * Math.cos(tilt) - z * Math.sin(tilt)
        const dz = y * Math.sin(tilt) + z * Math.cos(tilt)
        metresPerPixel = Math.max(
          metresPerPixel,
          Math.max(Math.abs(x) / horizontal, Math.abs(dy) / vertical) + dz / camera,
        )
      }
    }
  }
  return Math.log2(1 / (metresPerPixel * scene.origin.scale * 512))
}
