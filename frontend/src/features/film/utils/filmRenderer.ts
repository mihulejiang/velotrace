import type { Map as MapLibreMap } from 'maplibre-gl'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import {
  buildMapLibreStyle,
  coordinateBounds,
  loadMapLibre,
  type BasemapId,
} from '@/features/activities/utils/map3d'

import type { FilmCamera } from './filmCamera'
import { progressGradient, type ColorStop } from './filmLayers'

/** The map is drawn at this many device pixels per CSS pixel, whatever the screen. */
export const FILM_PIXEL_RATIO = 2
/** How long export waits for tiles on one frame before using what has loaded. */
const TILE_TIMEOUT_MS = 15_000

export interface FilmMapOptions {
  /** Frame size in export pixels. */
  width: number
  height: number
  basemap: BasemapId
  exaggeration: number
  tileUrl?: string
  /** Colour stops of the route, for the ridden part. */
  colorStops: readonly ColorStop[]
}

export interface FilmBaseMapOptions {
  width: number
  height: number
  basemap: BasemapId
  exaggeration: number
  tileUrl?: string
  bounds: [[number, number], [number, number]] | null
}

/**
 * Creates a film map: 3D terrain on the chosen basemap, a drawing buffer exactly the export frame
 * (container sized at half in CSS pixels, drawn at {@link FILM_PIXEL_RATIO}), no tile fade-in, no
 * interaction, and a preserved buffer so frames can be copied. Resolves once the style has loaded.
 */
export async function createFilmBaseMap(
  container: HTMLElement,
  options: FilmBaseMapOptions,
): Promise<{ map: MapLibreMap; lib: typeof import('maplibre-gl') }> {
  const lib = await loadMapLibre()
  const { width, height, basemap, exaggeration, tileUrl, bounds } = options
  container.style.width = `${width / FILM_PIXEL_RATIO}px`
  container.style.height = `${height / FILM_PIXEL_RATIO}px`
  const style = buildMapLibreStyle(basemap, true, exaggeration, tileUrl)
  // Tiles must appear at full opacity in the frame they load in, not fade in over later frames.
  for (const layer of style.layers) {
    if (layer.type === 'raster') layer.paint = { ...layer.paint, 'raster-fade-duration': 0 }
  }
  const map = new lib.Map({
    container,
    style,
    bounds: bounds ?? undefined,
    interactive: false,
    attributionControl: false,
    pixelRatio: FILM_PIXEL_RATIO,
    fadeDuration: 0,
    maxPitch: 80,
    canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true },
  })
  await new Promise<void>((resolve, reject) => {
    map.once('load', () => resolve())
    map.once('error', (e) => (map.loaded() ? undefined : reject(e.error)))
  })
  return { map, lib }
}

/**
 * Renders the map's current frame now and waits until every tile it needs has loaded and been
 * drawn.
 *
 * @returns `false` when tiles were still missing after the timeout.
 */
export async function waitForMapTiles(map: MapLibreMap): Promise<boolean> {
  map.redraw()
  if (map.loaded()) return true
  return new Promise<boolean>((resolve) => {
    const onIdle = () => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      map.off('idle', onIdle)
      resolve(false)
    }, TILE_TIMEOUT_MS)
    map.once('idle', onIdle)
  })
}

/**
 * The film's map: a MapLibre map whose drawing buffer is exactly the export frame, so the preview
 * shows what the export encodes. The container is sized in CSS pixels at half the frame and drawn
 * at {@link FILM_PIXEL_RATIO}; the view scales the container to fit the screen.
 *
 * Per frame only the camera and the ridden part's gradient change (both synchronous); the rider and
 * photo pins are drawn by the HUD at projected positions, so no GeoJSON is re-tiled during playback.
 */
export class FilmMap {
  map: MapLibreMap | null = null
  private options: FilmMapOptions
  private totalM = 0
  private lib: typeof import('maplibre-gl') | null = null

  constructor(
    private container: HTMLElement,
    options: FilmMapOptions,
  ) {
    this.options = options
  }

  /** Creates the map with the route layers and resolves once the style and first tiles are in. */
  async init(points: readonly AlignedTrackPoint[]): Promise<void> {
    const { width, height, basemap, exaggeration, tileUrl } = this.options
    this.totalM = points[points.length - 1]?.distanceM ?? 0
    const coords = points.map((p) => [p.lng, p.lat] as [number, number])
    const { map, lib } = await createFilmBaseMap(this.container, {
      width,
      height,
      basemap,
      exaggeration,
      tileUrl,
      bounds: coordinateBounds(coords),
    })
    this.map = map
    this.lib = lib

    const line: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } },
      ],
    }
    map.addSource('film-route', { type: 'geojson', data: line, lineMetrics: true })
    map.addLayer({
      id: 'film-route-ghost',
      type: 'line',
      source: 'film-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 3, 'line-opacity': 0.35 },
    })
    map.addLayer({
      id: 'film-route-glow',
      type: 'line',
      source: 'film-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-gradient': progressGradient(this.options.colorStops, 0),
        'line-width': 12,
        'line-blur': 6,
        'line-opacity': 0.55,
      },
    })
    map.addLayer({
      id: 'film-route-done',
      type: 'line',
      source: 'film-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-gradient': progressGradient(this.options.colorStops, 0), 'line-width': 5 },
    })
    await this.waitForTiles()
  }

  /** Camera framing the whole route at a tilt, for the intro and outro. */
  overviewCamera(points: readonly AlignedTrackPoint[]): FilmCamera {
    const map = this.map!
    const bounds = coordinateBounds(points.map((p) => [p.lng, p.lat] as const))!
    const cssH = this.options.height / FILM_PIXEL_RATIO
    const cssW = this.options.width / FILM_PIXEL_RATIO
    const cam = map.cameraForBounds(bounds, {
      padding: { top: cssH * 0.18, bottom: cssH * 0.22, left: cssW * 0.1, right: cssW * 0.1 },
      pitch: 45,
      bearing: -15,
    })
    const ll = cam?.center ? this.lib!.LngLat.convert(cam.center) : map.getCenter()
    return {
      center: [ll.lng, ll.lat],
      zoom: Math.min(15, cam?.zoom ?? map.getZoom()),
      bearing: -15,
      pitch: 45,
    }
  }

  /** Applies a frame's camera and the ridden share of the route. */
  setFrame(camera: FilmCamera, distanceM: number): void {
    const map = this.map
    if (!map) return
    // Hold the camera at the smoothed route height rather than the terrain under the centre, which
    // would lift and drop the whole view over every bump in the elevation model.
    map.setCenterClampedToGround(camera.groundM === undefined)
    map.jumpTo({
      center: camera.center,
      zoom: camera.zoom,
      bearing: camera.bearing,
      pitch: camera.pitch,
      ...(camera.groundM === undefined
        ? {}
        : { elevation: camera.groundM * this.options.exaggeration }),
    })
    const gradient = progressGradient(
      this.options.colorStops,
      this.totalM > 0 ? distanceM / this.totalM : 0,
    )
    map.setPaintProperty('film-route-done', 'line-gradient', gradient)
    map.setPaintProperty('film-route-glow', 'line-gradient', gradient)
  }

  /** Recolours the ridden part (on the next {@link setFrame}). */
  setColorStops(stops: readonly ColorStop[]): void {
    this.options = { ...this.options, colorStops: stops }
  }

  /** Screen position of a coordinate in export pixels (terrain-aware), or `null` off screen. */
  project(lng: number, lat: number): { x: number; y: number } | null {
    const map = this.map
    if (!map) return null
    const pt = map.project([lng, lat])
    const x = pt.x * FILM_PIXEL_RATIO
    const y = pt.y * FILM_PIXEL_RATIO
    const { width, height } = this.options
    return x >= -50 && y >= -50 && x <= width + 50 && y <= height + 50 ? { x, y } : null
  }

  /**
   * Renders the current frame now and waits until every tile it needs has loaded and been drawn.
   *
   * @returns `false` when tiles were still missing after the timeout.
   */
  async waitForTiles(): Promise<boolean> {
    return this.map ? waitForMapTiles(this.map) : false
  }

  get canvas(): HTMLCanvasElement | null {
    return this.map?.getCanvas() ?? null
  }

  destroy(): void {
    this.map?.remove()
    this.map = null
  }
}
