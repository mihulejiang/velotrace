/**
 * Concrete MapLibre GL implementation of the {@link MapProvider} seam. Registered
 * during bootstrap so Activity surfaces without rich telemetry can render GPS
 * tracks on the same MapLibre stack used by 3D maps and the heatmap. Kept behind
 * the seam so minimal builds can omit mapping libraries entirely.
 *
 * The pure {@link toLngLats}, {@link boundsOf}, {@link expandTileTemplates},
 * {@link buildRasterStyle}, and {@link transformTileRequest} helpers are
 * exported so data and style translation can be unit-tested without WebGL.
 */
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  RequestParameters,
  ResourceType,
  StyleSpecification,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

import type {
  GeoPoint,
  MapInstance,
  MapProvider,
  MapRenderOptions,
  MapTrack,
} from '@/composables/useMapProvider'

import { loadMapLibre } from '@/features/activities/utils/map3d'
import { DEFAULT_MAP_CONFIG } from '@/features/config/defaults'
import { themeColor } from '@/lib/themeColor'

/** A longitude/latitude pair in MapLibre's expected `[lng, lat]` order. */
export type LngLatTuple = [number, number]

/** Tile-server configuration for the MapLibre provider. */
export interface MapLibreMapProviderConfig {
  /** Tile URL template (supports `{s}`, `{r}`, `{z}`, `{x}`, `{y}`). */
  tileUrl?: string
  /** Attribution HTML shown in the map corner. */
  attribution?: string
  /** Maximum zoom level offered by the tile server. */
  maxZoom?: number
  /** Polyline colour for the rendered track. */
  trackColor?: string
}

const DEFAULT_MAX_ZOOM = 19
const SUBDOMAINS = ['a', 'b', 'c'] as const

/**
 * Converts seam {@link GeoPoint}s to MapLibre `[lng, lat]` tuples.
 *
 * @param points - Coordinates to convert.
 * @returns Tuples in MapLibre order.
 */
export function toLngLats(points: readonly GeoPoint[]): LngLatTuple[] {
  return points.map((point) => [point.lng, point.lat])
}

/**
 * Computes the bounding box covering a track's points and markers.
 *
 * @param track - The track to bound.
 * @returns `[[west, south], [east, north]]`, or `null` when the track is empty.
 */
export function boundsOf(track: MapTrack): [LngLatTuple, LngLatTuple] | null {
  const points = [...track.points]
  if (track.start) {
    points.push(track.start)
  }
  if (track.finish) {
    points.push(track.finish)
  }
  const first = points[0]
  if (!first) {
    return null
  }

  let south = first.lat
  let north = first.lat
  let west = first.lng
  let east = first.lng
  for (const point of points) {
    south = Math.min(south, point.lat)
    north = Math.max(north, point.lat)
    west = Math.min(west, point.lng)
    east = Math.max(east, point.lng)
  }

  return [
    [west, south],
    [east, north],
  ]
}

/**
 * Expands `{s}` subdomain placeholders and strips `{r}` retina markers from a
 * raster tile template for MapLibre raster sources.
 *
 * @param tileUrl - Server-configured tile URL template.
 * @returns One or more concrete tile URL templates.
 */
export function expandTileTemplates(tileUrl: string): string[] {
  const cleaned = tileUrl.replace(/\{r\}/g, '')
  if (!cleaned.includes('{s}')) {
    return [cleaned]
  }
  return SUBDOMAINS.map((sub) => cleaned.replace(/\{s\}/g, sub))
}

/**
 * Builds a minimal MapLibre v8 raster style specification for a tile server.
 *
 * @param tileUrl - Tile URL template.
 * @param attribution - Attribution HTML shown in the map corner.
 * @param maxZoom - Maximum zoom level offered by the tile server.
 * @returns A MapLibre StyleSpecification.
 */
export function buildRasterStyle(
  tileUrl: string,
  attribution: string,
  maxZoom: number,
): StyleSpecification {
  return {
    version: 8,
    sources: {
      basemap: {
        type: 'raster',
        tiles: expandTileTemplates(tileUrl),
        tileSize: 256,
        maxzoom: maxZoom,
        attribution,
      },
    },
    layers: [
      {
        id: 'basemap-layer',
        type: 'raster',
        source: 'basemap',
        minzoom: 0,
        maxzoom: 22,
      },
    ],
  }
}

/**
 * Sets `referrerPolicy: 'strict-origin-when-cross-origin'` on raster tile
 * fetches so tile servers requiring a Referer receive the origin even though
 * HTML responses carry `Referrer-Policy: no-referrer`.
 *
 * @param url - The requested resource URL.
 * @param resourceType - MapLibre resource kind.
 * @returns Request parameters for MapLibre.
 */
export function transformTileRequest(
  url: string,
  resourceType?: ResourceType | string,
): RequestParameters {
  if (resourceType === 'Tile') {
    return { url, referrerPolicy: 'strict-origin-when-cross-origin' }
  }
  return { url }
}

function isDegenerateBounds(bounds: [LngLatTuple, LngLatTuple]): boolean {
  return bounds[0][0] === bounds[1][0] && bounds[0][1] === bounds[1][1]
}

function trackGeoJson(track: MapTrack): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const coordinates = toLngLats(track.points)
  return {
    type: 'FeatureCollection',
    features:
      coordinates.length > 0
        ? [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates },
            },
          ]
        : [],
  }
}

function endpointsGeoJson(
  track: MapTrack,
): GeoJSON.FeatureCollection<GeoJSON.Point, { role: string }> {
  const features: GeoJSON.Feature<GeoJSON.Point, { role: string }>[] = []
  if (track.start) {
    features.push({
      type: 'Feature',
      properties: { role: 'start' },
      geometry: { type: 'Point', coordinates: [track.start.lng, track.start.lat] },
    })
  }
  if (track.finish) {
    features.push({
      type: 'Feature',
      properties: { role: 'finish' },
      geometry: { type: 'Point', coordinates: [track.finish.lng, track.finish.lat] },
    })
  }
  return { type: 'FeatureCollection', features }
}

/**
 * Creates a MapLibre-backed map provider.
 *
 * @param config - Optional tile-server overrides; defaults to OpenStreetMap.
 * @returns A {@link MapProvider} ready to register via `setMapProvider`.
 */
export function createMapLibreMapProvider(config: MapLibreMapProviderConfig = {}): MapProvider {
  const tileUrl = config.tileUrl ?? DEFAULT_MAP_CONFIG.tileUrl
  const attribution = config.attribution ?? DEFAULT_MAP_CONFIG.attribution
  const maxZoom = config.maxZoom ?? DEFAULT_MAX_ZOOM

  return {
    name: 'maplibre',
    mount(target: HTMLElement, options: MapRenderOptions): MapInstance {
      const interactive = options.interactive ?? true
      const trackColor = config.trackColor ?? (themeColor('--color-brand') || '#1d9e75')
      const startColor = themeColor('--color-goal') || '#639922'
      const finishColor = themeColor('--color-hr') || '#e24b4a'

      let currentTrack: MapTrack = options.track
      let map: MapLibreMap | null = null
      let styleReady = false
      let destroyed = false
      let observer: ResizeObserver | null = null

      const fit = (track: MapTrack): void => {
        if (!map) return
        const bounds = boundsOf(track)
        if (!bounds) {
          map.jumpTo({ center: [0, 0], zoom: 2 })
        } else if (isDegenerateBounds(bounds)) {
          map.jumpTo({ center: bounds[0], zoom: 14 })
        } else {
          map.fitBounds(bounds, { padding: 24, duration: 0 })
        }
      }

      const syncTrack = (track: MapTrack): void => {
        if (!map || !styleReady) return
        const trackSource = map.getSource('track') as GeoJSONSource | undefined
        trackSource?.setData(trackGeoJson(track))
        const endpointsSource = map.getSource('endpoints') as GeoJSONSource | undefined
        endpointsSource?.setData(endpointsGeoJson(track))
        fit(track)
      }

      void loadMapLibre().then((maplibregl) => {
        if (destroyed) return

        const initialBounds = boundsOf(currentTrack)
        const viewportOptions =
          initialBounds && !isDegenerateBounds(initialBounds)
            ? { bounds: initialBounds, fitBoundsOptions: { padding: 24 } }
            : initialBounds
              ? { center: initialBounds[0], zoom: 14 }
              : { center: [0, 0] as LngLatTuple, zoom: 2 }

        map = new maplibregl.Map({
          container: target,
          style: buildRasterStyle(tileUrl, attribution, maxZoom),
          ...viewportOptions,
          interactive,
          cooperativeGestures: interactive,
          dragRotate: false,
          pitchWithRotate: false,
          attributionControl: false,
          transformRequest: transformTileRequest,
        })

        map.addControl(new maplibregl.AttributionControl({ compact: true }))
        if (interactive) {
          map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left')
        }

        map.on('style.load', () => {
          if (!map || destroyed) return
          map.addSource('track', {
            type: 'geojson',
            data: trackGeoJson(currentTrack),
          })
          map.addLayer({
            id: 'track-line',
            type: 'line',
            source: 'track',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': trackColor, 'line-width': 4 },
          })
          map.addSource('endpoints', {
            type: 'geojson',
            data: endpointsGeoJson(currentTrack),
          })
          map.addLayer({
            id: 'endpoints-circle',
            type: 'circle',
            source: 'endpoints',
            paint: {
              'circle-radius': 7,
              'circle-stroke-width': 3,
              'circle-stroke-color': '#ffffff',
              'circle-color': ['match', ['get', 'role'], 'start', startColor, finishColor],
            },
          })
          styleReady = true
          syncTrack(currentTrack)
        })

        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => {
            map?.resize()
          })
          observer.observe(target)
        }
      })

      return {
        update(next: MapRenderOptions): void {
          currentTrack = next.track
          if (map && styleReady) {
            syncTrack(currentTrack)
          }
        },
        recenter(): void {
          fit(currentTrack)
        },
        destroy(): void {
          destroyed = true
          observer?.disconnect()
          observer = null
          map?.remove()
          map = null
          styleReady = false
        },
      }
    },
  }
}
