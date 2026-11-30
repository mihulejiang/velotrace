import type { ExpressionSpecification } from 'maplibre-gl'

import type { AlignedTrackPoint, TrackColorMode } from '@/features/activities/utils/trackTelemetry'
import { buildColoredTrackGeoJson } from '@/features/activities/utils/trackTelemetry'

import { routeLength } from './filmTrack'

/** Where each colour run starts along the route, as a share of its length. */
export interface ColorStop {
  p: number
  color: string
}

/** Runs shorter than this share of the route are merged into the run before them. */
const MIN_RUN_SHARE = 1 / 600
const CLEAR = 'rgba(0,0,0,0)'
const EPS = 1e-6

/**
 * Colour stops of the route coloured by a metric, reusing the detail map's colouring. Each run of
 * `buildColoredTrackGeoJson` shares its first point with the end of the previous one, which gives
 * the track index where every run starts. Very short runs are merged so the gradient stays small.
 *
 * @param points - Prepared track.
 * @param mode - Colouring metric.
 * @param solidColor - Colour for `solid`.
 * @returns Stops with increasing `p`, the first at 0.
 */
export function routeColorStops(
  points: readonly AlignedTrackPoint[],
  mode: TrackColorMode,
  solidColor: string,
): ColorStop[] {
  const total = routeLength(points)
  const { geojson } = buildColoredTrackGeoJson(points, mode, solidColor)
  const stops: ColorStop[] = []
  let start = 0
  for (const feature of geojson.features) {
    const p = total > 0 ? (points[start]?.distanceM ?? 0) / total : 0
    const color = feature.properties.color
    const last = stops[stops.length - 1]
    if (!last) stops.push({ p: 0, color })
    else if (color !== last.color && p - last.p >= MIN_RUN_SHARE) stops.push({ p, color })
    start += feature.geometry.coordinates.length - 1
  }
  return stops.length > 0 ? stops : [{ p: 0, color: solidColor }]
}

/**
 * A `line-gradient` that paints the route in its colours up to `progress` and leaves the rest
 * clear, with hard edges between runs.
 *
 * @param stops - Colour stops from {@link routeColorStops}.
 * @param progress - Share of the route ridden so far (0–1).
 * @returns The gradient expression.
 */
export function progressGradient(
  stops: readonly ColorStop[],
  progress: number,
): ExpressionSpecification {
  const p = Math.min(1, Math.max(0, progress))
  const out: [number, string][] = []
  const push = (at: number, color: string) => {
    const last = out[out.length - 1]
    const pos = last && at <= last[0] ? last[0] + EPS : at
    if (pos > 1) return
    out.push([pos, color])
  }
  if (p > EPS) {
    for (let i = 0; i < stops.length; i += 1) {
      const s = stops[i]!
      if (s.p >= p) break
      const end = Math.min(stops[i + 1]?.p ?? 1, p)
      push(s.p, s.color)
      if (end - EPS > s.p) push(end - EPS, s.color)
    }
  }
  if (p < 1 - EPS) {
    push(p, CLEAR)
    push(1, CLEAR)
  }
  if (out.length === 0) out.push([0, CLEAR])
  if (out.length === 1) out.push([1, out[0]![1]])
  return ['interpolate', ['linear'], ['line-progress'], ...out.flat()] as ExpressionSpecification
}
