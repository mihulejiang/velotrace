import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import type { Rect } from './posterLayout'

/** A route sample: longitude, latitude, elevation in metres, and a segment start flag. */
export type RouteSample = readonly [number, number, number | null, breakBefore?: boolean]

/** Thin each line while keeping its endpoints even if the step would skip them. */
export function routeSamples(
  points: readonly Pick<AlignedTrackPoint, 'lng' | 'lat' | 'elevationM' | 'breakBefore'>[],
  max = 600,
): RouteSample[] {
  const step = Math.max(1, Math.ceil(points.length / max))
  return points
    .filter(
      (p, i) =>
        p.breakBefore || points[i + 1]?.breakBefore || i % step === 0 || i === points.length - 1,
    )
    .map((p) => [p.lng, p.lat, p.elevationM, !!p.breakBefore])
}

export interface RouteView {
  /** Flat outline, or an oblique 3D view with an elevation curtain. */
  mode: '2d' | '3d'
  /** Rotation of the route around its centre, in degrees (clockwise). */
  bearing: number
  /** Camera tilt for 3D, in degrees (0 = straight down). */
  pitch: number
  /** Elevation exaggeration multiplier on top of the automatic scale. */
  exaggeration: number
}

export interface Point {
  x: number
  y: number
}

/** The projected route, in the target box's pixels. */
export interface ProjectedRoute {
  /** The route line (raised by elevation in 3D). */
  top: Point[]
  /** The route's footprint on the ground; `null` in 2D. */
  ground: Point[] | null
  /** Segment indices ordered far-to-near, for painting the 3D curtain. */
  segmentOrder: number[]
}

const METERS_PER_DEG_LAT = 110_540
const METERS_PER_DEG_LON_EQUATOR = 111_320
/** Elevation range at 1× exaggeration, as a share of the route's horizontal extent. */
const AUTO_RELIEF = 0.14

function bounds(points: readonly Point[]) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity
  for (const { x, y } of points) {
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
  }
  return { minX, maxX, minY, maxY }
}

/**
 * Projects a route into `box`, keeping its shape and centring it. In 3D the
 * ground plane is tilted by `pitch` and each point is raised by its (scaled)
 * elevation, so a climb reads as a wall rising out of the route's footprint.
 *
 * @param samples - Route samples in track order.
 * @param view - 2D/3D mode, rotation, tilt and exaggeration.
 * @param box - Target box in pixels.
 * @returns The projected route, or `null` for fewer than two samples.
 */
export function projectRoute(
  samples: readonly RouteSample[],
  view: RouteView,
  box: Rect,
): ProjectedRoute | null {
  if (samples.length < 2 || box.width <= 0 || box.height <= 0) return null
  const lng0 = samples.reduce((s, [lng]) => s + lng, 0) / samples.length
  const lat0 = samples.reduce((s, [, lat]) => s + lat, 0) / samples.length
  const kx = Math.cos((lat0 * Math.PI) / 180) * METERS_PER_DEG_LON_EQUATOR
  const b = (view.bearing * Math.PI) / 180
  const cos = Math.cos(b)
  const sin = Math.sin(b)

  // Local metres (x east, y north), rotated clockwise by the bearing.
  const flat = samples.map(([lng, lat]) => {
    const x = (lng - lng0) * kx
    const y = (lat - lat0) * METERS_PER_DEG_LAT
    return { x: x * cos + y * sin, y: -x * sin + y * cos }
  })

  const is3d = view.mode === '3d'
  const elevations = samples.map(([, , e]) => e)
  let minEle = Infinity,
    maxEle = -Infinity
  for (const e of elevations) {
    if (e !== null && Number.isFinite(e)) {
      minEle = Math.min(minEle, e)
      maxEle = Math.max(maxEle, e)
    }
  }
  const eleRange = maxEle - minEle
  const flatBounds = bounds(flat)
  const extent = Math.max(flatBounds.maxX - flatBounds.minX, flatBounds.maxY - flatBounds.minY, 1)
  const relief = eleRange > 0 ? (AUTO_RELIEF * extent * view.exaggeration) / eleRange : 0
  const phi = ((is3d ? view.pitch : 0) * Math.PI) / 180

  // Screen y grows downwards; north (+y) goes up, foreshortened by the tilt.
  const ground = flat.map((p) => ({ x: p.x, y: -p.y * Math.cos(phi) }))
  const top = is3d
    ? flat.map((p, i) => {
        const e = elevations[i] ?? null
        const lift = e === null || !Number.isFinite(e) ? 0 : (e - minEle) * relief
        return { x: p.x, y: -p.y * Math.cos(phi) - lift * Math.sin(phi) }
      })
    : ground

  const { minX, maxX, minY, maxY } = bounds(is3d ? [...ground, ...top] : top)
  const spanX = maxX - minX || 1e-9
  const spanY = maxY - minY || 1e-9
  const scale = Math.min(box.width / spanX, box.height / spanY)
  const offX = box.x + (box.width - spanX * scale) / 2
  const offY = box.y + (box.height - spanY * scale) / 2
  const toBox = (p: Point): Point => ({
    x: offX + (p.x - minX) * scale,
    y: offY + (p.y - minY) * scale,
  })

  // Farther segments (larger north after rotation) are painted first.
  const segmentOrder = !is3d
    ? []
    : flat
        .slice(0, -1)
        .map((p, i) => ({ i, depth: (p.y + flat[i + 1]!.y) / 2 }))
        .filter(({ i }) => !samples[i + 1]![3])
        .sort((a, c) => c.depth - a.depth)
        .map((s) => s.i)

  return {
    top: top.map(toBox),
    ground: is3d ? ground.map(toBox) : null,
    segmentOrder,
  }
}
