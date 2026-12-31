import type {
  HillshadeLayerSpecification,
  LayerSpecification,
  Map as MapLibreMap,
  RasterLayerSpecification,
  SkySpecification,
  StyleSpecification,
} from 'maplibre-gl'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import {
  buildMapLibreStyle,
  coordinateBounds,
  loadMapLibre,
  type BasemapId,
} from '@/features/activities/utils/map3d'

import type { FilmCamera } from './filmCamera'
import { addFilmRoute, type ColorStop, type RoutePainter } from './filmLayers'
import type { FilmAtmosphere } from './filmStyle'

/** The map is drawn at this many device pixels per CSS pixel, whatever the screen. */
export const FILM_PIXEL_RATIO = 2
/** How long export waits for tiles on one frame before using what has loaded. */
const TILE_TIMEOUT_MS = 15_000

/** Recommended 3D terrain exaggeration scaled to the route's elevation relief. */
export function recommendedExaggeration(points: readonly AlignedTrackPoint[]): number {
  let minE = Infinity
  let maxE = -Infinity
  for (const p of points) {
    if (p.elevationM === null) continue
    if (p.elevationM < minE) minE = p.elevationM
    if (p.elevationM > maxE) maxE = p.elevationM
  }
  if (!Number.isFinite(minE)) return 1.6
  const relief = maxE - minE
  if (relief < 100) return 2.2
  if (relief < 350) return 1.75
  if (relief < 900) return 1.45
  return 1.2
}

interface FilmLookPreset {
  sky: SkySpecification
  raster: RasterLayerSpecification['paint']
  hillshade: HillshadeLayerSpecification['paint']
}

/** Atmospheric sky, horizon fog, raster grading and terrain shading tuned for natural film colours. */
export function filmLookPreset(
  basemap: BasemapId,
  atmosphere: FilmAtmosphere = 'cinema',
): FilmLookPreset {
  if (basemap === 'dark') {
    return {
      sky: {
        'sky-color': '#050811',
        'horizon-color': '#132036',
        'fog-color': '#0c1526',
        'sky-horizon-blend': 0.5,
        'horizon-fog-blend': 0.9,
        'fog-ground-blend': 0.88,
        'atmosphere-blend': 0.45,
      },
      raster: {
        'raster-brightness-max': 0.72,
        'raster-contrast': 0.14,
        'raster-saturation': -0.6,
      },
      hillshade: {
        'hillshade-method': 'standard',
        'hillshade-exaggeration': 0.28,
        'hillshade-shadow-color': '#020617',
        'hillshade-highlight-color': 'rgba(255,255,255,0.08)',
      },
    }
  }
  if (basemap === 'osm') {
    return {
      sky: {
        'sky-color': '#5c93c7',
        'horizon-color': '#dce6f0',
        'fog-color': '#d2dfeb',
        'sky-horizon-blend': 0.5,
        'horizon-fog-blend': 0.9,
        'fog-ground-blend': 0.9,
        'atmosphere-blend': 0.45,
      },
      raster: {
        'raster-saturation': 0,
        'raster-contrast': 0.06,
        'raster-brightness-max': 0.98,
      },
      hillshade: {
        'hillshade-method': 'standard',
        'hillshade-exaggeration': 0.25,
        'hillshade-shadow-color': '#1e293b',
        'hillshade-highlight-color': 'rgba(255,255,255,0.1)',
      },
    }
  }
  // Satellite basemap: keep natural vivid terrain colours; use subtle shadow-only relief (no white
  // highlight bleaching) and confine atmospheric mist strictly to the far horizon.
  if (atmosphere === 'vivid') {
    return {
      sky: {
        'sky-color': '#255587',
        'horizon-color': '#8eb2d1',
        'fog-color': '#6e8ead',
        'sky-horizon-blend': 0.55,
        'horizon-fog-blend': 0.9,
        'fog-ground-blend': 0.88,
        'atmosphere-blend': 0.45,
      },
      raster: {
        'raster-saturation': 0.08,
        'raster-contrast': 0.12,
        'raster-brightness-min': 0,
        'raster-brightness-max': 1,
      },
      hillshade: {
        'hillshade-method': 'standard',
        'hillshade-exaggeration': 0.34,
        'hillshade-shadow-color': '#09101d',
        'hillshade-highlight-color': 'rgba(255,255,255,0.12)',
      },
    }
  }
  if (atmosphere === 'alpine') {
    return {
      sky: {
        'sky-color': '#26466b',
        'horizon-color': '#93a8bd',
        'fog-color': '#6e8296',
        'sky-horizon-blend': 0.55,
        'horizon-fog-blend': 0.9,
        'fog-ground-blend': 0.88,
        'atmosphere-blend': 0.45,
      },
      raster: {
        'raster-saturation': -0.02,
        'raster-contrast': 0.14,
        'raster-brightness-min': 0,
        'raster-brightness-max': 0.98,
      },
      hillshade: {
        'hillshade-method': 'standard',
        'hillshade-exaggeration': 0.4,
        'hillshade-shadow-color': '#070d1a',
        'hillshade-highlight-color': 'rgba(255,248,230,0.14)',
      },
    }
  }
  // Default 'cinema' (documentary): rich natural satellite terrain with subtle depth shadows.
  return {
    sky: {
      'sky-color': '#244a73',
      'horizon-color': '#8da8c2',
      'fog-color': '#6c859e',
      'sky-horizon-blend': 0.55,
      'horizon-fog-blend': 0.9,
      'fog-ground-blend': 0.88,
      'atmosphere-blend': 0.45,
    },
    raster: {
      'raster-saturation': 0,
      'raster-contrast': 0.1,
      'raster-brightness-min': 0,
      'raster-brightness-max': 0.98,
    },
    hillshade: {
      'hillshade-method': 'standard',
      'hillshade-exaggeration': 0.34,
      'hillshade-shadow-color': '#080f1c',
      'hillshade-highlight-color': 'rgba(255,255,255,0.12)',
    },
  }
}

/**
 * OpenStreetMap Shortbread vector tiles (same free, no-key, CSP-whitelisted source used by the
 * heatmap globe). Vector tiles render razor-sharp at every follow-camera zoom worldwide, avoiding
 * Esri World_Topo_Map's missing-data placeholders in China mountains.
 */
const FILM_STANDARD_VECTOR_TILES: readonly string[] = [
  'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt',
]
const FILM_STANDARD_ATTRIBUTION = '© OpenStreetMap contributors'

function usesFilmStandardVector(basemap: BasemapId, tileUrl?: string): boolean {
  return basemap === 'osm' && (!tileUrl || tileUrl.includes('tile.openstreetmap.org'))
}

/** Attribution line matching the tile source rendered by {@link buildFilmMapStyle}. */
export function filmBasemapAttribution(
  basemap: BasemapId,
  fallbackAttribution: string,
  tileUrl?: string,
): string {
  return usesFilmStandardVector(basemap, tileUrl)
    ? FILM_STANDARD_ATTRIBUTION
    : fallbackAttribution.replace(/&copy;/g, '©')
}

function buildStandardVectorLayers(): LayerSpecification[] {
  const roadLayer = (
    id: string,
    kinds: string[],
    minzoom: number,
    color: string,
    width12: number,
    width16: number,
    opacity = 0.9,
  ): LayerSpecification => ({
    id: `film-osm-${id}`,
    type: 'line',
    source: 'film-osm-vector',
    'source-layer': 'streets',
    minzoom,
    filter: ['in', ['get', 'kind'], ['literal', kinds]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': color,
      'line-width': [
        'interpolate',
        ['linear'],
        ['zoom'],
        minzoom,
        width12 * 0.6,
        12,
        width12,
        16,
        width16,
      ],
      'line-opacity': opacity,
    },
  })
  return [
    {
      id: 'film-osm-land',
      type: 'fill',
      source: 'film-osm-vector',
      'source-layer': 'land',
      minzoom: 8,
      filter: [
        'in',
        ['get', 'kind'],
        ['literal', ['forest', 'wood', 'park', 'grass', 'grassland']],
      ],
      paint: { 'fill-color': '#cde0c1', 'fill-opacity': 0.72 },
    },
    {
      id: 'film-osm-water',
      type: 'fill',
      source: 'film-osm-vector',
      'source-layer': 'water_polygons',
      minzoom: 5,
      paint: { 'fill-color': '#a7d2e8' },
    },
    {
      id: 'film-osm-ocean',
      type: 'fill',
      source: 'film-osm-vector',
      'source-layer': 'ocean',
      minzoom: 3,
      paint: { 'fill-color': '#a7d2e8' },
    },
    {
      id: 'film-osm-rivers',
      type: 'line',
      source: 'film-osm-vector',
      'source-layer': 'water_lines',
      minzoom: 9,
      filter: ['in', ['get', 'kind'], ['literal', ['river', 'canal']]],
      paint: {
        'line-color': '#96c7e0',
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 14, 2.5],
      },
    },
    roadLayer(
      'local',
      ['residential', 'living_street', 'unclassified', 'cycleway', 'path', 'track'],
      11,
      '#c5c9c2',
      0.9,
      2.4,
      0.78,
    ),
    roadLayer('secondary', ['secondary', 'tertiary'], 9, '#d9d0b8', 1.4, 3.8, 0.9),
    roadLayer('primary', ['primary'], 8, '#e3be85', 2, 5.2, 0.95),
    roadLayer('major', ['motorway', 'trunk'], 6, '#dc9c6b', 2.4, 6.2, 0.95),
  ]
}

/** Builds a film-tuned MapLibre 3D style with distant horizon sky, natural tiles and clean relief. */
export function buildFilmMapStyle(
  basemap: BasemapId,
  exaggeration: number,
  tileUrl?: string,
  atmosphere: FilmAtmosphere = 'cinema',
): StyleSpecification {
  const style = buildMapLibreStyle(basemap, true, exaggeration, tileUrl)
  const look = filmLookPreset(basemap, atmosphere)
  if (usesFilmStandardVector(basemap, tileUrl)) {
    delete style.sources.basemap
    style.sources['film-osm-vector'] = {
      type: 'vector',
      tiles: [...FILM_STANDARD_VECTOR_TILES],
      maxzoom: 13,
      attribution: FILM_STANDARD_ATTRIBUTION,
    }
    const baseIdx = style.layers.findIndex((l) => l.id === 'basemap-layer')
    if (baseIdx >= 0) {
      style.layers.splice(baseIdx, 1, ...buildStandardVectorLayers())
    }
    const bg = style.layers.find((l) => l.id === 'background')
    if (bg?.type === 'background') {
      bg.paint = { 'background-color': '#f2efe9' }
    }
  }
  for (const layer of style.layers) {
    if (layer.type === 'raster') {
      // Tiles must appear at full opacity in the frame they load in, not fade in over later frames.
      layer.paint = { ...layer.paint, ...look.raster, 'raster-fade-duration': 0 }
    } else if (layer.type === 'hillshade') {
      layer.paint = { ...layer.paint, ...look.hillshade }
    }
  }
  return { ...style, sky: look.sky }
}

export interface FilmMapOptions {
  /** Frame size in export pixels. */
  width: number
  height: number
  basemap: BasemapId
  exaggeration: number
  tileUrl?: string
  atmosphere?: FilmAtmosphere
  /** Colour stops of the route, for the ridden part. */
  colorStops: readonly ColorStop[]
}

export interface FilmBaseMapOptions {
  width: number
  height: number
  basemap: BasemapId
  exaggeration: number
  tileUrl?: string
  atmosphere?: FilmAtmosphere
  bounds: [[number, number], [number, number]] | null
}

/**
 * Creates a film map: 3D terrain on the chosen basemap with atmospheric sky/fog, a drawing buffer
 * exactly the export frame (container sized at half in CSS pixels, drawn at
 * {@link FILM_PIXEL_RATIO}), no tile fade-in, no interaction, and a preserved buffer so frames
 * can be copied. Resolves once the style has loaded.
 */
export async function createFilmBaseMap(
  container: HTMLElement,
  options: FilmBaseMapOptions,
): Promise<{ map: MapLibreMap; lib: typeof import('maplibre-gl') }> {
  const lib = await loadMapLibre()
  const { width, height, basemap, exaggeration, tileUrl, atmosphere, bounds } = options
  container.style.width = `${width / FILM_PIXEL_RATIO}px`
  container.style.height = `${height / FILM_PIXEL_RATIO}px`
  const style = buildFilmMapStyle(basemap, exaggeration, tileUrl, atmosphere)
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
  private paintRoute?: RoutePainter
  private lib: typeof import('maplibre-gl') | null = null

  constructor(
    private container: HTMLElement,
    options: FilmMapOptions,
  ) {
    this.options = options
  }

  /** Creates the map with the route layers and resolves once the style and first tiles are in. */
  async init(points: readonly AlignedTrackPoint[]): Promise<void> {
    const { width, height, basemap, exaggeration, tileUrl, atmosphere } = this.options
    this.totalM = points[points.length - 1]?.distanceM ?? 0
    const coords = points.map((p) => [p.lng, p.lat] as [number, number])
    const { map, lib } = await createFilmBaseMap(this.container, {
      width,
      height,
      basemap,
      exaggeration,
      tileUrl,
      atmosphere,
      bounds: coordinateBounds(coords),
    })
    this.map = map
    this.lib = lib
    // A template switch during tile loading updates the options before a map is available.
    if (this.options.atmosphere && this.options.atmosphere !== atmosphere) {
      this.setAtmosphere(this.options.atmosphere)
    }

    this.paintRoute = addFilmRoute(map, 'film-route', points, this.options.colorStops, {
      width: 5,
      ghost: true,
    })
    await this.waitForTiles()
  }

  /** Updates sky, fog and raster grading in place when switching templates. */
  setAtmosphere(atmosphere: FilmAtmosphere): void {
    this.options = { ...this.options, atmosphere }
    const map = this.map
    if (!map) return
    const look = filmLookPreset(this.options.basemap, atmosphere)
    map.setSky(look.sky)
    if (map.getLayer('basemap-layer') && look.raster) {
      for (const prop of Object.keys(look.raster) as (keyof NonNullable<
        RasterLayerSpecification['paint']
      >)[]) {
        map.setPaintProperty('basemap-layer', prop, look.raster[prop])
      }
    }
    if (map.getLayer('hillshade-layer') && look.hillshade) {
      for (const prop of Object.keys(look.hillshade) as (keyof NonNullable<
        HillshadeLayerSpecification['paint']
      >)[]) {
        map.setPaintProperty('hillshade-layer', prop, look.hillshade[prop])
      }
    }
  }

  /** Camera framing the whole route at a tilt, for the intro. */
  overviewCamera(points: readonly AlignedTrackPoint[]): FilmCamera {
    const map = this.map!
    const bounds = coordinateBounds(points.map((p) => [p.lng, p.lat] as const))!
    const cssH = this.options.height / FILM_PIXEL_RATIO
    const cssW = this.options.width / FILM_PIXEL_RATIO
    const cam = map.cameraForBounds(bounds, {
      padding: {
        top: cssH * 0.16,
        bottom: cssH * (cssH > cssW ? 0.25 : 0.2),
        left: cssW * 0.1,
        right: cssW * (cssH > cssW ? 0.2 : 0.1),
      },
      pitch: 48,
      bearing: -15,
    })
    const ll = cam?.center ? this.lib!.LngLat.convert(cam.center) : map.getCenter()
    return {
      center: [ll.lng, ll.lat],
      zoom: Math.min(15, cam?.zoom ?? map.getZoom()),
      bearing: -15,
      pitch: 48,
    }
  }

  /**
   * Camera framing the complete route in the clear upper canvas above the split-composition outro
   * summary band, so the finished 3D trail and closing numbers never collide.
   */
  outroOverviewCamera(points: readonly AlignedTrackPoint[]): FilmCamera {
    const map = this.map!
    const bounds = coordinateBounds(points.map((p) => [p.lng, p.lat] as const))!
    const cssH = this.options.height / FILM_PIXEL_RATIO
    const cssW = this.options.width / FILM_PIXEL_RATIO
    const portrait = cssH > cssW
    const cam = map.cameraForBounds(bounds, {
      padding: {
        top: cssH * (portrait ? 0.14 : 0.1),
        bottom: cssH * (portrait ? 0.58 : 0.42),
        left: cssW * 0.08,
        right: cssW * (portrait ? 0.2 : 0.08),
      },
      pitch: 50,
      bearing: -18,
    })
    const ll = cam?.center ? this.lib!.LngLat.convert(cam.center) : map.getCenter()
    return {
      center: [ll.lng, ll.lat],
      zoom: Math.min(15, cam?.zoom ?? map.getZoom()),
      bearing: -18,
      pitch: 50,
    }
  }

  /**
   * Applies a frame's camera, optional vertical framing bias (in export pixels, pushing the focal
   * point slightly lower so more road and horizon open up ahead), and the ridden share of the route.
   */
  setFrame(camera: FilmCamera, distanceM: number, topBiasPx = 0): void {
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
      padding: { top: Math.max(0, topBiasPx / FILM_PIXEL_RATIO), bottom: 0, left: 0, right: 0 },
      ...(camera.groundM === undefined
        ? {}
        : { elevation: camera.groundM * this.options.exaggeration }),
    })
    this.paintRoute?.(this.totalM > 0 ? distanceM / this.totalM : 0, this.options.colorStops)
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
    this.paintRoute = undefined
  }
}
