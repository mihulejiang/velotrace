import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl'

import { splitTrackLines } from '@/features/activities/utils/trackTelemetry'
import { replayCursor } from '@/features/heatmap/utils/mapSelection'
import { haversineMeters, type BasemapId } from '@/features/activities/utils/map3d'

import type { FilmCamera } from './filmCamera'
import { progressGradient } from './filmLayers'
import { createFilmBaseMap, FILM_PIXEL_RATIO, waitForMapTiles } from './filmRenderer'
import {
  homeRides,
  robustBounds,
  type RecapRide,
  type RecapScript,
  type RecapState,
} from './recapScript'

export interface RecapMapOptions {
  width: number
  height: number
  basemap: BasemapId
  tileUrl?: string
  accent: string
  /** Draw a dashed line where one ride ends far from where the next starts (a trip's transfers). */
  connectGaps?: boolean
}

/** One ride ending farther than this from where the next starts leaves a gap worth drawing. */
const GAP_M = 1000

/** Dashed links from the end of each ride to the start of the next, where they are far apart. */
export function gapLinks(
  rides: readonly RecapRide[],
): GeoJSON.Feature<GeoJSON.LineString, { order: number }>[] {
  const links: GeoJSON.Feature<GeoJSON.LineString, { order: number }>[] = []
  for (let i = 1; i < rides.length; i += 1) {
    const end = rides[i - 1]!.points[rides[i - 1]!.points.length - 1]
    const start = rides[i]!.points[0]
    if (!end || !start || haversineMeters(end[1], end[0], start[1], start[0]) <= GAP_M) continue
    links.push({
      type: 'Feature',
      properties: { order: i },
      geometry: { type: 'LineString', coordinates: [end, start] },
    })
  }
  return links
}

/** Completed GPS segments glow in the background. Only the active segment uses a gradient. */
export class RecapMap {
  map: MapLibreMap | null = null
  private lib: typeof import('maplibre-gl') | null = null
  private activeIndex = -1
  private activeSegment = -1
  private cursor: ReturnType<typeof replayCursor> = null
  private rides: readonly RecapRide[] = []

  constructor(
    private container: HTMLElement,
    private options: RecapMapOptions,
  ) {}

  async init(rides: readonly RecapRide[]): Promise<void> {
    this.rides = rides
    const { width, height, basemap, tileUrl } = this.options
    const home = homeRides(rides)
    const { map, lib } = await createFilmBaseMap(this.container, {
      width,
      height,
      basemap,
      exaggeration: 1.2,
      tileUrl,
      bounds: robustBounds(rides.filter((_, i) => home.has(i))),
    })
    this.map = map
    this.lib = lib
    map.addSource('recap-rides', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: rides.flatMap((r, order) =>
          splitTrackLines(r.points, r.breaks).map((coordinates, segment) => ({
            type: 'Feature',
            properties: { order, segment },
            geometry: { type: 'LineString', coordinates },
          })),
        ),
      },
    })
    map.addLayer({
      id: 'recap-rides-glow',
      type: 'line',
      source: 'recap-rides',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': this.options.accent,
        'line-width': 6,
        'line-blur': 4,
        'line-opacity': 0,
      },
    })
    map.addLayer({
      id: 'recap-rides-line',
      type: 'line',
      source: 'recap-rides',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 1.6, 'line-opacity': 0 },
    })
    map.addSource('recap-gaps', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: this.options.connectGaps ? gapLinks(rides) : [],
      },
    })
    map.addLayer({
      id: 'recap-gaps-line',
      type: 'line',
      source: 'recap-gaps',
      layout: { 'line-cap': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': 2.5,
        'line-dasharray': [1.5, 2],
        'line-opacity': 0,
      },
    })
    map.addSource('recap-active', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      lineMetrics: true,
    })
    map.addLayer({
      id: 'recap-active-glow',
      type: 'line',
      source: 'recap-active',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-gradient': this.gradient(0),
        'line-width': 12,
        'line-blur': 6,
        'line-opacity': 0.7,
      },
    })
    map.addLayer({
      id: 'recap-active-line',
      type: 'line',
      source: 'recap-active',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-gradient': this.gradient(0), 'line-width': 4 },
    })
    await waitForMapTiles(map)
  }

  private gradient(progress: number): ExpressionSpecification {
    return progressGradient([{ p: 0, color: this.options.accent }], progress)
  }

  /** Camera framing the given rides (where most of their points are), tilted. */
  cameraFor(rides: readonly RecapRide[]): FilmCamera {
    const map = this.map!
    const bounds = robustBounds(rides)
    const cssW = this.options.width / FILM_PIXEL_RATIO
    const cssH = this.options.height / FILM_PIXEL_RATIO
    const cam = bounds
      ? map.cameraForBounds(bounds, {
          padding: { top: cssH * 0.16, bottom: cssH * 0.3, left: cssW * 0.08, right: cssW * 0.08 },
          pitch: 40,
          bearing: 0,
        })
      : undefined
    const ll = cam?.center ? this.lib!.LngLat.convert(cam.center) : map.getCenter()
    return {
      center: [ll.lng, ll.lat],
      zoom: Math.min(13, cam?.zoom ?? map.getZoom()),
      bearing: 0,
      pitch: 40,
    }
  }

  /** Advance the route and project its head through the same frame's camera. */
  setFrame(camera: FilmCamera, state: RecapState): { x: number; y: number } | null {
    const map = this.map
    if (!map) return null
    map.jumpTo({
      center: camera.center,
      zoom: camera.zoom,
      bearing: camera.bearing,
      pitch: camera.pitch,
    })
    const index = state.active?.index ?? -1
    const changed = index !== this.activeIndex
    if (changed) {
      this.activeIndex = index
      const ride = this.rides[index]
      this.cursor = ride ? replayCursor(ride.points, ride.breaks) : null
    }
    const frame = this.cursor?.(state.active?.progress ?? 0)
    const segment = frame?.segment ?? -1
    if (changed || segment !== this.activeSegment) {
      this.activeSegment = segment
      const source = map.getSource('recap-active') as GeoJSONSource
      source.setData({
        type: 'FeatureCollection',
        features: frame
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: frame.coordinates },
              },
            ]
          : [],
      })
    }
    const drawn: ExpressionSpecification = [
      'any',
      ['<', ['get', 'order'], state.done],
      ['all', ['==', ['get', 'order'], index], ['<', ['get', 'segment'], segment]],
    ]
    map.setPaintProperty('recap-rides-glow', 'line-opacity', ['case', drawn, 0.35, 0])
    map.setPaintProperty('recap-rides-line', 'line-opacity', ['case', drawn, 0.75, 0])
    // A gap shows once the ride it leads to has started drawing.
    const started = state.done + (state.active ? 1 : 0)
    map.setPaintProperty('recap-gaps-line', 'line-opacity', [
      'case',
      ['<', ['get', 'order'], started],
      0.8,
      0,
    ])
    const g = this.gradient(frame?.progress ?? 0)
    map.setPaintProperty('recap-active-line', 'line-gradient', g)
    map.setPaintProperty('recap-active-glow', 'line-gradient', g)
    if (!frame) return null
    const pt = map.project(frame.point)
    return { x: pt.x * FILM_PIXEL_RATIO, y: pt.y * FILM_PIXEL_RATIO }
  }

  waitForTiles(): Promise<boolean> {
    return this.map ? waitForMapTiles(this.map) : Promise.resolve(false)
  }

  get canvas(): HTMLCanvasElement | null {
    return this.map?.getCanvas() ?? null
  }

  destroy(): void {
    this.map?.remove()
    this.map = null
  }
}

function ease(x: number): number {
  const c = Math.min(1, Math.max(0, x))
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2
}

/** The home camera at film time `t`: a slow drift (bearing −20° → +20°, a slight push-in). */
function homeCamera(home: FilmCamera, t: number, durationS: number): FilmCamera {
  const f = Math.min(1, Math.max(0, t / durationS))
  return { ...home, zoom: home.zoom + 0.35 * f, bearing: (-20 + 40 * f + 360) % 360 }
}

/**
 * Flies from one camera to another: centre and zoom ease across, and the zoom dips out in the
 * middle by more the farther apart they are, so a long hop reads as rising, crossing and landing.
 */
export function flyBetween(a: FilmCamera, b: FilmCamera, f: number): FilmCamera {
  const e = ease(f)
  const toRad = Math.PI / 180
  const dLat = (b.center[1] - a.center[1]) * toRad
  const dLng = (b.center[0] - a.center[0]) * toRad
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.center[1] * toRad) * Math.cos(b.center[1] * toRad) * Math.sin(dLng / 2) ** 2
  const km = 2 * 6371 * Math.asin(Math.sqrt(h))
  const dip = Math.min(7, Math.log2(1 + km / 15))
  const turn = ((((b.bearing - a.bearing) % 360) + 540) % 360) - 180
  return {
    center: [
      a.center[0] + (b.center[0] - a.center[0]) * e,
      a.center[1] + (b.center[1] - a.center[1]) * e,
    ],
    zoom: a.zoom + (b.zoom - a.zoom) * e - dip * Math.sin(Math.PI * e),
    bearing: (a.bearing + turn * e + 360) % 360,
    pitch: a.pitch + (b.pitch - a.pitch) * e - 15 * Math.sin(Math.PI * e),
  }
}

/** Where the camera is aimed for each ride: home, or that ride's own shot when it is away. */
export interface RecapCameraPlan {
  home: FilmCamera
  /** Camera per slot index for rides drawn away from home. */
  away: ReadonlyMap<number, FilmCamera>
}

/**
 * The recap's camera at film time `t`. The intro rises from a low, close angle onto the home area;
 * the camera then drifts over home, flies to an away ride shortly before it draws and back after;
 * the end pulls back gently.
 */
export function recapCameraAt(plan: RecapCameraPlan, script: RecapScript, t: number): FilmCamera {
  const { durationS, introS, slots } = script
  const targetAt = (i: number, at: number) =>
    plan.away.get(i) ?? homeCamera(plan.home, at, durationS)
  // The shot each slot wants, held from just before it draws until the next shot takes over.
  let index = -1
  for (let i = 0; i < slots.length; i += 1) if (t >= slots[i]!.t0 - 0.2) index = i
  let cam = index < 0 ? homeCamera(plan.home, t, durationS) : targetAt(index, t)
  const next = slots[index + 1]
  if (next) {
    const gap = next.t0 - 0.2 - (index >= 0 ? slots[index]!.t1 : introS)
    const travel = Math.min(1.2, Math.max(0.3, gap * 0.8))
    const start = next.t0 - 0.2 - travel
    const from = cam
    const to = targetAt(index + 1, next.t0 - 0.2)
    const differ = plan.away.has(index) || plan.away.has(index + 1)
    if (differ && t >= start) cam = flyBetween(from, to, (t - start) / travel)
  }
  // Back home for the outro.
  const outroStart = durationS - script.outroS
  if (t >= outroStart && plan.away.has(slots.length - 1)) {
    cam = flyBetween(
      targetAt(slots.length - 1, t),
      homeCamera(plan.home, t, durationS),
      (t - outroStart) / 1.2,
    )
  }
  const intro = ease(t / introS)
  return {
    ...cam,
    zoom: cam.zoom - 0.8 * (1 - intro) - 0.3 * ease((t - (durationS - 3)) / 3),
    pitch: 20 + (cam.pitch - 20) * intro,
  }
}
