import {
  MercatorCoordinate,
  type ExpressionSpecification,
  type LayerSpecification,
} from 'maplibre-gl'
import { DEFAULT_MAP_CONFIG } from '@/features/config/defaults'
import blueMarble from '@/assets/blue-marble.webp?url'
import earthNight from '@/assets/earth-night.webp?url'
import earthTopo from '@/assets/earth-topo.webp?url'
import {
  BASEMAP_PRESETS,
  buildRideMapStyle,
  type BasemapId,
} from '@/features/activities/utils/map3d'

// Each local tile spans the whole Web Mercator world, and fades into the
// corresponding regional map. Each source retains its own credits.
const globes = {
  satellite: {
    url: blueMarble,
    credit:
      '<a href="https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/" target="_blank" rel="noopener noreferrer" title="NASA Earth Observatory / Reto Stöckli">NASA Blue Marble</a>',
    atmosphere: 1,
  },
  osm: { url: earthTopo, credit: 'Natural Earth · Natural Earth II', atmosphere: 0.62 },
  dark: {
    url: earthNight,
    credit:
      '<a href="https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/" target="_blank" rel="noopener noreferrer" title="NASA Earth Observatory / Joshua Stevens, Suomi NPP VIIRS / Miguel Román">NASA Black Marble</a> · Natural Earth',
    atmosphere: 0.32,
  },
}

export function globeSky(id: BasemapId) {
  return {
    'atmosphere-blend': globes[id].atmosphere,
    'sky-color': '#060e1e',
    'horizon-color': id === 'dark' ? '#31455e' : '#679bd2',
    'sky-horizon-blend': 0.35,
    'fog-color': 'transparent',
  }
}

/** A linear zoom-interpolated expression from `[zoom, value]` stops. */
export function byZoom(stops: readonly (readonly [number, number])[]): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], ...stops.flat()] as ExpressionSpecification
}

// Render geometry only. Shortbread stores road labels, shields and POIs separately.
export const STREET_SOURCE = 'basemap-streets'
export const communityActive: ExpressionSpecification = [
  'boolean',
  ['global-state', 'communityOverlay'],
  false,
]

// Theme changes affect paint alone, keeping decoded tiles and line geometry in place.
function streetColor(dark: string, light: string): ExpressionSpecification {
  return ['case', ['boolean', ['global-state', 'lightStreets'], false], light, dark]
}

function roads(
  id: string,
  kinds: string[],
  start: number,
  width: number,
  opacity: number,
): LayerSpecification {
  const group: ExpressionSpecification = ['in', ['get', 'kind'], ['literal', kinds]]
  const link: ExpressionSpecification = ['==', ['get', 'link'], true]
  return {
    id: STREET_SOURCE + '-' + id,
    type: 'line',
    source: STREET_SOURCE,
    'source-layer': 'streets',
    minzoom: start,
    // Interchange ramps belong with street details, not the overview.
    filter: id === 'local' ? ['any', group, link] : ['all', group, ['!', link]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      // Keep the road hierarchy visible under the heat tiles without competing with them.
      'line-color': [
        'case',
        communityActive,
        streetColor('#39444e', '#c6cdcf'),
        streetColor('#545a61', '#a0a8ad'),
      ],
      'line-width': byZoom([
        [start, 0.55],
        [start + 2, width],
        [16, width * 2.2],
        [19, width * 5],
      ]),
      'line-opacity': byZoom([
        [start, 0],
        [start + 1.5, opacity],
        [16, opacity * 0.85],
      ]),
    },
  }
}

const regionFade = byZoom([
  [3.5, 0],
  [5, 1],
])
const water: ExpressionSpecification = [
  'case',
  communityActive,
  streetColor('#101c29', '#b6d6e4'),
  streetColor('#171c22', '#a9d4e5'),
]
// The canvas already uses MSAA. Skip MapLibre's extra polygon outline pass
// and defer detailed green spaces until they are legible at street scale.
const streetLayers: LayerSpecification[] = [
  {
    id: 'basemap-streets-land',
    type: 'fill',
    source: STREET_SOURCE,
    'source-layer': 'land',
    minzoom: 10,
    filter: ['in', 'kind', 'forest', 'wood', 'park', 'grass', 'grassland'],
    paint: {
      'fill-color': [
        'case',
        communityActive,
        streetColor('#1e3434', '#c2d9cf'),
        streetColor('#20312f', '#b8d9b6'),
      ],
      'fill-antialias': false,
      'fill-opacity': byZoom([
        [10, 0],
        [12, 0.58],
      ]),
    },
  },
  ...['ocean', 'water_polygons'].map((name): LayerSpecification => ({
    id: STREET_SOURCE + '-' + name,
    type: 'fill',
    source: STREET_SOURCE,
    'source-layer': name,
    minzoom: 3.5,
    paint: { 'fill-color': water, 'fill-antialias': false, 'fill-opacity': regionFade },
  })),
  {
    id: 'basemap-streets-rivers',
    type: 'line',
    source: STREET_SOURCE,
    'source-layer': 'water_lines',
    minzoom: 9,
    filter: ['in', 'kind', 'river', 'canal'],
    paint: {
      'line-color': water,
      'line-width': byZoom([
        [9, 0],
        [12, 1.4],
        [17, 4],
      ]),
    },
  },
  roads('local', ['residential', 'living_street', 'unclassified', 'cycleway'], 11.5, 0.84, 0.36),
  roads('secondary', ['secondary', 'tertiary'], 9, 0.9, 0.45),
  roads('primary', ['primary'], 8, 1, 0.57),
  roads('roads', ['motorway', 'trunk'], 5.5, 1.1, 0.76),
]

const streetIds = streetLayers.map((layer) => layer.id)

export function themeLayers(id: BasemapId, tileUrl?: string) {
  // Honour the same server-provided raster override as buildRideMapStyle.
  const standard = id === 'osm' && (!tileUrl || tileUrl.includes('tile.openstreetmap.org'))
  const earth = `earth-${id}` as const
  return id === 'dark' || standard
    ? ([earth, STREET_SOURCE, ...streetIds] as const)
    : ([earth, `basemap-${id}`] as const)
}

/** Only the selected theme is visible. MapLibre skips tile requests for hidden layers. */
export function heatmapStyle(id: BasemapId, tileUrl?: string, deferred = false) {
  const style = buildRideMapStyle(id, false, 1, tileUrl)
  style.projection = {
    type: ['interpolate', ['linear'], ['zoom'], 5, 'vertical-perspective', 6, 'mercator'],
  }
  style.sky = globeSky(id)
  style.state = { lightStreets: { default: id === 'osm' }, communityOverlay: { default: false } }
  const activeBase = themeLayers(id, tileUrl)[1]
  // MapLibre terrain requests DEM tiles one level coarser than its declared
  // size. Match that footprint for shading so both reuse the same tile URLs.
  const shade = style.sources['hillshade-dem']
  if (shade?.type === 'raster-dem') shade.tileSize = 512
  const earthLayers: LayerSpecification[] = []
  const layers: LayerSpecification[] = []
  for (const { id: theme } of BASEMAP_PRESETS) {
    const [earth, base] = themeLayers(theme, tileUrl)
    const { url, credit } = globes[theme]
    const visibility = base === activeBase && !deferred ? 'visible' : 'none'
    style.sources[earth] = {
      type: 'raster',
      tiles: [new URL(url, window.location.href).href],
      maxzoom: 0,
      attribution: credit,
    }
    earthLayers.push({
      id: earth,
      type: 'raster',
      source: earth,
      maxzoom: 6.5,
      layout: { visibility: theme === id && !deferred ? 'visible' : 'none' },
      paint: { 'raster-fade-duration': 160 },
    })
    if (style.sources[base]) continue
    if (base === STREET_SOURCE) {
      style.sources[base] = {
        type: 'vector',
        tiles: ['https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'],
        maxzoom: 13,
        attribution: DEFAULT_MAP_CONFIG.attribution,
      }
      layers.push({
        id: base,
        type: 'background',
        minzoom: 3.5,
        layout: { visibility },
        paint: {
          'background-color': [
            'case',
            communityActive,
            streetColor('#20272f', '#f2f4f3'),
            streetColor('#25272a', '#f5f5f0'),
          ],
          'background-opacity': regionFade,
        },
      })
      for (const layer of streetLayers) {
        layers.push({ ...layer, layout: { ...layer.layout, visibility } })
      }
      continue
    }
    const preset = theme === id ? style : buildRideMapStyle(theme, false, 1, tileUrl)
    const source = preset.sources.basemap
    const regional = preset.layers.find((layer) => layer.id === 'basemap-layer')
    if (regional?.type !== 'raster' || source?.type !== 'raster') continue
    // Avoid requesting a finer satellite level just for a fractional zoom.
    style.sources[base] = theme === 'satellite' ? { ...source, tileSize: 352 } : source
    layers.push({
      ...regional,
      id: base,
      source: base,
      minzoom: 3.5,
      layout: { visibility },
      paint: {
        ...regional.paint,
        ...(theme === 'satellite' && {
          'raster-saturation': ['case', communityActive, -0.52, 0],
          'raster-brightness-max': ['case', communityActive, 0.8, 1],
        }),
        'raster-opacity':
          theme === 'satellite'
            ? byZoom([
                [3.5, 0],
                [4.25, 1],
              ])
            : regionFade,
      },
    })
  }
  delete style.sources.basemap
  style.layers.splice(
    style.layers.findIndex((layer) => layer.id === 'basemap-layer'),
    1,
    ...earthLayers,
    ...layers,
  )
  return style
}

/** Invert the perspective silhouette of the sphere for MapLibre's default field of view. */
export function earthZoom(height: number, available: number, latitude: number) {
  const radius = Math.max(1, available) * 0.46
  const ratio = radius / (1.5 * Math.max(1, height))
  const worldRadius = radius * (Math.hypot(1, ratio) + ratio)
  const lat = (Math.min(85.051, Math.abs(latitude)) * Math.PI) / 180
  return Math.max(-2, Math.log2((2 * Math.PI * worldRadius * Math.cos(lat)) / 512))
}

/** Fit the near edge of a tilted city map and reserve space for the controls on a globe. */
export function rideZoom(
  bounds: [[number, number], [number, number]],
  room: { width: number; height: number },
  height: number,
  pitch: number,
) {
  if (room.width <= 0 || room.height <= 0) return 16
  const a = MercatorCoordinate.fromLngLat(bounds[0])
  const b = MercatorCoordinate.fromLngLat(bounds[1])
  const dx = Math.abs(a.x - b.x)
  const dy = Math.abs(a.y - b.y)
  const tilt = (pitch * Math.PI) / 180
  // Camera distance is 1.5 viewport heights. The near edge is half a span closer.
  const span =
    Math.max(dx / room.width, (dy * Math.cos(tilt)) / room.height) +
    (dy * Math.sin(tilt)) / (3 * height)
  const zoom = -Math.log2(512 * span)
  if (zoom >= 6) return Math.min(16, zoom)

  // Globe fitting tests the full canvas at zero pitch. Constrain it to the
  // unobscured rectangle, allowing for curved edges and the pitch easing out.
  const overview = Math.log2(0.9 / (512 * Math.max(dx / room.width, dy / room.height)))
  const globeZoom = Math.min(overview, zoom)
  // Match the style's transition from the sphere to Mercator between z5 and z6.
  return globeZoom + Math.max(0, zoom - 5) * (zoom - globeZoom)
}
