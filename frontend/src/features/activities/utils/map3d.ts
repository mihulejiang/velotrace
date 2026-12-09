import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'

let maplibrePromise: Promise<typeof import('maplibre-gl')> | null = null

/**
 * Dynamically loads MapLibre GL JS and registers the Vite-bundled web worker URL
 * so GeoJSON, heatmap, and 3D terrain workers load cleanly in production builds.
 *
 * @returns The initialized `maplibre-gl` module namespace.
 */
export function loadMapLibre(): Promise<typeof import('maplibre-gl')> {
  if (!maplibrePromise) {
    maplibrePromise = import('maplibre-gl').then((mod) => {
      const workerUrl =
        typeof window !== 'undefined'
          ? new URL(maplibreWorkerUrl, window.location.href).href
          : maplibreWorkerUrl
      mod.setWorkerUrl(workerUrl)
      return mod
    })
  }
  return maplibrePromise
}

/** Available free, no-API-key basemap styles for cycling and 3D terrain. */
export type BasemapId = 'satellite' | 'osm' | 'dark'

export interface BasemapDefinition {
  id: BasemapId
  labelKey: string
  tiles: string[]
  attribution: string
  maxzoom: number
  tileSize: number
  backgroundColor: string
}

/** AWS Open Data Terrarium RGB elevation tile endpoint (free, no API key). */
export const TERRARIUM_DEM_TILES: readonly string[] = [
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
]

export const BASEMAP_PRESETS: readonly BasemapDefinition[] = [
  {
    id: 'satellite',
    labelKey: 'activities.map3d.basemap.satellite',
    tiles: [
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    ],
    attribution: '&copy; Esri, Maxar, Earthstar Geographics',
    maxzoom: 18,
    tileSize: 256,
    backgroundColor: '#161b22',
  },
  {
    id: 'osm',
    labelKey: 'activities.map3d.basemap.osm',
    tiles: [
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    ],
    attribution: '&copy; Esri, HERE, Garmin, OpenStreetMap contributors',
    maxzoom: 18,
    tileSize: 256,
    backgroundColor: '#ebe8e0',
  },
  {
    id: 'dark',
    labelKey: 'activities.map3d.basemap.dark',
    tiles: [
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    ],
    attribution: '&copy; Esri, HERE, Garmin, OpenStreetMap contributors',
    maxzoom: 16,
    tileSize: 256,
    backgroundColor: '#222326',
  },
]

/**
 * Resolves a basemap definition by id, falling back to satellite (the default).
 *
 * @param id - Requested basemap preset id.
 * @returns The matching basemap definition.
 */
export function getBasemapPreset(id: BasemapId): BasemapDefinition {
  return BASEMAP_PRESETS.find((preset) => preset.id === id) ?? BASEMAP_PRESETS[0]!
}

/**
 * Builds a complete MapLibre style specification with raster basemap tiles plus
 * AWS Terrarium 3D DEM terrain and hillshade sources ready to toggle.
 *
 * @param basemapId - Selected basemap style.
 * @param enable3D - Whether 3D terrain and hillshade start enabled.
 * @param exaggeration - Vertical elevation exaggeration factor in 3D mode.
 * @param customOsmUrl - Optional server-configured tile URL used when `basemapId === 'osm'`.
 * @returns A MapLibre StyleSpecification.
 */
export function buildMapLibreStyle(
  basemapId: BasemapId,
  enable3D: boolean,
  exaggeration = 1.5,
  customOsmUrl?: string,
): StyleSpecification {
  const preset = getBasemapPreset(basemapId)
  const tiles =
    basemapId === 'osm' && customOsmUrl && !customOsmUrl.includes('tile.openstreetmap.org')
      ? [customOsmUrl.replace('{s}', 'a').replace('{r}', '')]
      : [...preset.tiles]

  return {
    version: 8,
    sources: {
      basemap: {
        type: 'raster',
        tiles,
        tileSize: preset.tileSize,
        maxzoom: preset.maxzoom,
        attribution: preset.attribution,
      },
      'terrain-dem': {
        type: 'raster-dem',
        tiles: [...TERRARIUM_DEM_TILES],
        tileSize: 256,
        maxzoom: 15,
        encoding: 'terrarium',
      },
      'hillshade-dem': {
        type: 'raster-dem',
        tiles: [...TERRARIUM_DEM_TILES],
        tileSize: 256,
        maxzoom: 15,
        encoding: 'terrarium',
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': preset.backgroundColor,
        },
      },
      {
        id: 'basemap-layer',
        type: 'raster',
        source: 'basemap',
        minzoom: 0,
        maxzoom: 22,
      },
      {
        id: 'hillshade-layer',
        type: 'hillshade',
        source: 'hillshade-dem',
        layout: {
          visibility: enable3D ? 'visible' : 'none',
        },
        paint: {
          'hillshade-exaggeration': basemapId === 'dark' ? 0.35 : 0.45,
          'hillshade-shadow-color': '#0f172a',
          'hillshade-highlight-color': '#ffffff',
        },
      },
    ],
    terrain: enable3D
      ? {
          source: 'terrain-dem',
          exaggeration,
        }
      : undefined,
  }
}

/**
 * Computes the bounding box of a set of `[lng, lat]` coordinates.
 *
 * @param coords - Coordinates to enclose.
 * @returns `[[minLng, minLat], [maxLng, maxLat]]`, or `null` when no coordinate is given.
 */
export function coordinateBounds(
  coords: Iterable<readonly [number, number]>,
): [[number, number], [number, number]] | null {
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng
    if (lng > maxLng) maxLng = lng
    if (lat < minLat) minLat = lat
    if (lat > maxLat) maxLat = lat
  }
  if (!Number.isFinite(minLng)) return null
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ]
}

/**
 * Applies the 3D terrain and hillshade state to a map whose style has loaded.
 * Styles built by {@link buildMapLibreStyle} always carry the DEM sources, so this
 * only toggles terrain and the hillshade layer visibility.
 *
 * @param map - MapLibre map with a loaded style.
 * @param enabled - Whether 3D terrain is on.
 * @param exaggeration - Vertical exaggeration used when terrain is on.
 */
export function applyTerrain(map: MapLibreMap, enabled: boolean, exaggeration: number): void {
  map.setTerrain(enabled ? { source: 'terrain-dem', exaggeration } : null)
  if (map.getLayer('hillshade-layer')) {
    map.setLayoutProperty('hillshade-layer', 'visibility', enabled ? 'visible' : 'none')
  }
}

/**
 * Builds the MapLibre `locale` entries for the cooperative-gesture hint so the
 * "use Ctrl/⌘ + scroll to zoom" overlay follows the app language.
 *
 * @param t - vue-i18n translate function.
 * @returns Locale overrides for the MapLibre `locale` map option.
 */
export function cooperativeGestureLocale(t: (key: string) => string): Record<string, string> {
  return {
    'CooperativeGesturesHandler.WindowsHelpText': t('activities.map3d.gestureHintWindows'),
    'CooperativeGesturesHandler.MacHelpText': t('activities.map3d.gestureHintMac'),
    'CooperativeGesturesHandler.MobileHelpText': t('activities.map3d.gestureHintMobile'),
  }
}

/**
 * Folds a compact attribution control as soon as MapLibre first fills it in.
 *
 * MapLibre opens the compact attribution on narrow maps and only folds it after a
 * user drag, so on phones the credit text would sit over the route and the floating
 * toolbars. It is filled from source metadata, long before every basemap tile has
 * loaded, so the fold happens then rather than on the first `idle`.
 *
 * @param map - Map instance carrying a compact `AttributionControl`.
 */
export function collapseCompactAttribution(map: MapLibreMap): void {
  const fold = () => {
    const attributions = map
      .getContainer()
      .querySelectorAll('.maplibregl-ctrl-attrib:not(.maplibregl-attrib-empty)')
    if (attributions.length === 0) return
    attributions.forEach((el) => el.classList.remove('maplibregl-compact-show'))
    map.off('sourcedata', fold)
  }
  map.on('sourcedata', fold)
}

/**
 * Computes initial bearing in degrees (0–360) from coordinate A to coordinate B.
 *
 * @param lng1 - Start longitude in degrees.
 * @param lat1 - Start latitude in degrees.
 * @param lng2 - End longitude in degrees.
 * @param lat2 - End latitude in degrees.
 * @returns Compass bearing in degrees.
 */
export function computeBearing(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const toRad = Math.PI / 180
  const phi1 = lat1 * toRad
  const phi2 = lat2 * toRad
  const dLambda = (lng2 - lng1) * toRad
  const y = Math.sin(dLambda) * Math.cos(phi2)
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

/**
 * Computes great-circle distance in metres between two WGS-84 points.
 *
 * @param lat1 - Start latitude.
 * @param lng1 - Start longitude.
 * @param lat2 - End latitude.
 * @param lng2 - End longitude.
 * @returns Distance in metres.
 */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLng = (lng2 - lng1) * toRad
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}
