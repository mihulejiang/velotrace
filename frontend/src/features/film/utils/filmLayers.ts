import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl'

import type { AlignedTrackPoint, TrackColorMode } from '@/features/activities/utils/trackTelemetry'
import { buildColoredTrackGeoJson, trackGeoJson } from '@/features/activities/utils/trackTelemetry'

import { routeLength } from './filmTrack'

/** Where each colour run starts along the route, as a share of its length. */
export interface ColorStop {
  p: number
  color: string
}

/** Runs shorter than this share of the route are merged into the run before them. */
const MIN_RUN_SHARE = 1 / 600
const CLEAR = 'rgba(0,0,0,0)'
const CASING_COLOR = 'rgba(6,10,18,0.72)'
const EPS = 1e-6
/** Soft transition half-width between adjacent colour stops, as a share of the route. */
const COLOR_BLEND = 0.0045
/** Leading bright tail behind the rider, as a share of the segment length. */
const COMET_TIP_SHARE = 0.035

/** Refined film-grade palette mapping raw telemetry bucket colours to cohesive cinema tones. */
const FILM_COLOR_MAP: Record<string, string> = {
  '#0ea5e9': '#38bdf8', // descent: crisp glacier sky
  '#22c55e': '#2dd4a7', // flat: brand emerald-teal
  '#84cc16': '#7ee081', // gentle rise: soft alpine mint-lime
  '#eab308': '#fbbf24', // moderate climb: warm amber gold
  '#f97316': '#fb923c', // steep climb: vibrant sunset coral
  '#ef4444': '#f43f5e', // very steep: luminous crimson rose
  '#a855f7': '#c084fc', // extreme climb: refined orchid violet
  '#06b6d4': '#22d3ee', // low ramp: clean cyan
  '#f59e0b': '#fbbf24', // mid-high ramp: gold
}

function polishFilmColor(color: string): string {
  return FILM_COLOR_MAP[color.toLowerCase()] ?? color
}

/**
 * Colour stops of the route coloured by a metric, reusing the detail map's colouring with a
 * refined cinema palette. Within each segment, each run of `buildColoredTrackGeoJson` shares its
 * first point with the end of the previous one, which gives the track index where every run
 * starts. Very short runs are merged so the gradient stays small.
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
    // Consecutive runs share a point only within a continuous segment.
    while (points[start + 1]?.breakBefore) start += 1
    const p = total > 0 ? (points[start]?.distanceM ?? 0) / total : 0
    const color = polishFilmColor(feature.properties.color)
    const last = stops[stops.length - 1]
    if (!last) stops.push({ p: 0, color })
    else if (color !== last.color && p - last.p >= MIN_RUN_SHARE) stops.push({ p, color })
    start += feature.geometry.coordinates.length - 1
  }
  return stops.length > 0 ? stops : [{ p: 0, color: solidColor }]
}

/**
 * A `line-gradient` that paints the route in its colours up to `progress` and leaves the rest
 * clear, with smooth transitions between adjacent metric bands and an optional luminous tip at
 * the rider's current position.
 *
 * @param stops - Colour stops from {@link routeColorStops}.
 * @param progress - Share of the route ridden so far (0–1).
 * @param options - Optional comet-tip highlight at the leading edge.
 * @returns The gradient expression.
 */
export function progressGradient(
  stops: readonly ColorStop[],
  progress: number,
  options: { tipColor?: string } = {},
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
      const nextStop = stops[i + 1]
      const end = Math.min(nextStop?.p ?? 1, p)
      const hasNext = Boolean(nextStop && nextStop.p < p)
      const prevSpan = i > 0 ? s.p - stops[i - 1]!.p : 0
      const segSpan = end - s.p
      const leadIn = i > 0 ? Math.min(COLOR_BLEND, prevSpan * 0.35, segSpan * 0.35) : 0
      const leadOut = hasNext
        ? Math.min(COLOR_BLEND, segSpan * 0.35, ((stops[i + 2]?.p ?? 1) - nextStop!.p) * 0.35)
        : 0
      push(s.p + leadIn, s.color)
      // Keep the ramp inside the last colour band and shrink it to zero as the run finishes.
      const tipWidth = Math.min(COMET_TIP_SHARE, segSpan - leadIn, 1 - p)
      if (!hasNext && options.tipColor && tipWidth > EPS) {
        if (p - tipWidth > s.p + leadIn + EPS) push(p - tipWidth, s.color)
        push(p - EPS, options.tipColor)
      } else if (end - leadOut - EPS > s.p + leadIn) {
        push(end - leadOut - EPS, s.color)
      }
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

function solidProgressGradient(color: string, progress: number): ExpressionSpecification {
  return progressGradient([{ p: 0, color }], progress)
}

export type RoutePainter = (progress: number, stops?: readonly ColorStop[]) => void

/** MapLibre restarts line-progress at every line. Give each run its own distance window. */
export function addFilmRoute(
  map: MapLibreMap,
  id: string,
  points: readonly AlignedTrackPoint[],
  stops: readonly ColorStop[],
  options: { width: number; ghost: boolean; compare?: boolean },
): RoutePainter {
  const data = trackGeoJson(points)
  const total = routeLength(points) || 1
  const layout = { 'line-join': 'round', 'line-cap': 'round' } as const
  map.addSource(id, { type: 'geojson', data, lineMetrics: true })
  if (options.ghost) {
    map.addLayer({
      id: `${id}-ghost-shadow`,
      type: 'line',
      source: id,
      layout,
      paint: { 'line-color': '#060a12', 'line-width': 4.8, 'line-blur': 1.6, 'line-opacity': 0.36 },
    })
    map.addLayer({
      id: `${id}-ghost`,
      type: 'line',
      source: id,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': '#f1f5f9',
        'line-width': 2.6,
        'line-dasharray': [2.2, 2.2],
        'line-opacity': 0.54,
      },
    })
  }
  const useCasing = !options.compare
  const runs = data.features.map(({ properties: { start, end } }) => {
    const from = points[start]!.distanceM / total
    const to = points[end - 1]!.distanceM / total
    const prefix = `${id}-${start}`
    const gradient = progressGradient(stops, 0)
    const base = {
      type: 'line',
      source: id,
      layout,
      filter: ['==', ['get', 'start'], start] as ExpressionSpecification,
    } as const
    if (useCasing) {
      map.addLayer({
        ...base,
        id: `${prefix}-casing`,
        paint: {
          'line-gradient': solidProgressGradient(CASING_COLOR, 0),
          'line-width': options.width + 4.5,
          'line-blur': 1.2,
          'line-opacity': 0.85,
        },
      })
    }
    map.addLayer({
      ...base,
      id: `${prefix}-glow`,
      paint: {
        'line-gradient': gradient,
        'line-width': options.compare ? 11 : 15,
        'line-blur': options.compare ? 6 : 9,
        'line-opacity': options.compare ? 0.48 : 0.45,
      },
    })
    map.addLayer({
      ...base,
      id: `${prefix}-line`,
      paint: { 'line-gradient': gradient, 'line-width': options.width },
    })
    return { prefix, from, to, progress: 0 }
  })
  return (progress, colors = stops) => {
    for (const run of runs) {
      const span = run.to - run.from
      if (span <= 0) continue
      const p = Math.max(0, Math.min(1, (progress - run.from) / span))
      if (p === run.progress && colors === stops) continue
      const local: ColorStop[] = []
      for (const stop of colors) {
        if (stop.p >= run.to) break
        if (stop.p <= run.from) local[0] = { p: 0, color: stop.color }
        else local.push({ p: (stop.p - run.from) / span, color: stop.color })
      }
      const lineGrad = progressGradient(local, p, useCasing ? { tipColor: '#ffffff' } : {})
      const glowGrad = progressGradient(local, p)
      if (useCasing) {
        map.setPaintProperty(
          `${run.prefix}-casing`,
          'line-gradient',
          solidProgressGradient(CASING_COLOR, p),
        )
      }
      map.setPaintProperty(`${run.prefix}-line`, 'line-gradient', lineGrad)
      map.setPaintProperty(`${run.prefix}-glow`, 'line-gradient', glowGrad)
      run.progress = p
    }
    stops = colors
  }
}
