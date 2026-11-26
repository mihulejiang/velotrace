import type { LayerSpecification, RasterLayerSpecification, StyleSpecification } from 'maplibre-gl'

import {
  buildMapLibreStyle,
  getBasemapPreset,
  type BasemapId,
} from '@/features/activities/utils/map3d'

/** A poster map look: a free raster basemap re-tinted through raster paint, or no basemap at all. */
export interface PosterMapStyle {
  id: string
  labelKey: string
  /** Raster basemap, or `null` for a plain background that leaves only the route. */
  basemap: BasemapId | null
  /** Raster adjustments that give the basemap its look. */
  paint?: RasterLayerSpecification['paint']
  /** Background behind the tiles (and the whole poster when `basemap` is `null`). */
  background?: string
  /** Default route colour that reads well on this style. */
  routeColor: string
}

export const POSTER_MAP_STYLES: readonly PosterMapStyle[] = [
  { id: 'cycling', labelKey: 'poster.mapStyle.cycling', basemap: 'cyclosm', routeColor: '#e11d48' },
  { id: 'topo', labelKey: 'poster.mapStyle.topo', basemap: 'osm', routeColor: '#e11d48' },
  {
    id: 'satellite',
    labelKey: 'poster.mapStyle.satellite',
    basemap: 'satellite',
    routeColor: '#facc15',
  },
  { id: 'dark', labelKey: 'poster.mapStyle.dark', basemap: 'dark', routeColor: '#f97316' },
  {
    id: 'mono',
    labelKey: 'poster.mapStyle.mono',
    basemap: 'osm',
    paint: { 'raster-saturation': -1, 'raster-contrast': 0.15 },
    routeColor: '#ef4444',
  },
  {
    id: 'vintage',
    labelKey: 'poster.mapStyle.vintage',
    basemap: 'osm',
    paint: {
      'raster-saturation': -0.65,
      'raster-hue-rotate': 30,
      'raster-contrast': -0.1,
      'raster-brightness-min': 0.12,
    },
    background: '#efe4cc',
    routeColor: '#9a3412',
  },
  {
    id: 'midnight',
    labelKey: 'poster.mapStyle.midnight',
    basemap: 'dark',
    // Grey tiles carry no hue to rotate, so a deep-blue background shows through them instead.
    paint: { 'raster-opacity': 0.5, 'raster-contrast': 0.25 },
    background: '#0b3a82',
    routeColor: '#22d3ee',
  },
  {
    id: 'blank',
    labelKey: 'poster.mapStyle.blank',
    basemap: null,
    background: '#0f172a',
    routeColor: '#f97316',
  },
]

/**
 * Plain-text tile attribution for a poster map look, drawn into the saved image
 * because the map's attribution control is page markup and is not exported.
 *
 * @param style - The poster map look.
 * @returns The attribution text, or `null` when the look uses no tiles.
 */
export function posterAttribution(style: PosterMapStyle): string | null {
  if (!style.basemap) return null
  return getBasemapPreset(style.basemap)
    .attribution.replace(/<[^>]+>/g, '')
    .replace(/&copy;/g, '©')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Builds the MapLibre style for a poster map look: no terrain, the basemap
 * raster re-tinted by the style's paint, or only a background for `blank`.
 *
 * @param style - The poster map look.
 * @returns A MapLibre style specification.
 */
export function buildPosterMapStyle(style: PosterMapStyle): StyleSpecification {
  const base = buildMapLibreStyle(style.basemap ?? 'dark', false)
  const layers = base.layers
    .filter((layer) => layer.id !== 'hillshade-layer')
    .filter((layer) => style.basemap !== null || layer.id !== 'basemap-layer')
    .map((layer): LayerSpecification => {
      if (layer.type === 'background' && style.background) {
        return { ...layer, paint: { 'background-color': style.background } }
      }
      if (layer.type === 'raster' && style.paint) {
        return { ...layer, paint: { ...style.paint } }
      }
      return layer
    })
  return { ...base, layers, terrain: undefined }
}
