import type { Ref } from 'vue'
import type { Map as MapLibreMap, MapOptions } from 'maplibre-gl'
import { transformTileRequest } from '@/providers/mapLibreMapProvider'
import {
  BASEMAP_PRESETS,
  getBasemapPreset,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import { globeSky, STREET_SOURCE, themeLayers } from '@/features/heatmap/utils/globe'
import { globeLight } from '@/features/heatmap/utils/globeLight'

/** Shared duration for the longest camera transition, from a local ride to the globe. */
export const GLOBE_TRANSITION_MS = 640

/**
 * MapLibre builds native controls once. Relabel them in place to preserve
 * the current camera and playback when the user changes languages.
 */
export function localizeRideMap(
  container: HTMLElement | null,
  navigation: HTMLElement | undefined,
  t: (key: string) => string,
) {
  container
    ?.querySelector('.maplibregl-canvas')
    ?.setAttribute('aria-label', t('activities.map.label'))
  function label(element: Element | null | undefined, text: string) {
    element?.setAttribute('title', text)
    element?.setAttribute('aria-label', text)
  }
  label(navigation?.querySelector('.maplibregl-ctrl-zoom-in'), t('activities.map.zoomIn'))
  label(navigation?.querySelector('.maplibregl-ctrl-zoom-out'), t('activities.map.zoomOut'))
  label(navigation?.querySelector('.maplibregl-ctrl-compass'), t('activities.map.compass'))
  label(container?.querySelector('.maplibregl-ctrl-attrib-button'), t('activities.map.attribution'))
}

export function rideMapOptions(worldZoom: (latitude: number) => number) {
  return {
    canvasContextAttributes: { antialias: true },
    cooperativeGestures: false,
    // Cap pan glide at 440 ms. MapLibre handles interruption and reduced motion.
    dragPan: { linearity: 0.3, maxSpeed: 660, deceleration: 5000 },
    dragRotate: { around: 'center', movement: 'linear' },
    rotateSpeed: 0.3,
    pitchSpeed: -0.22,
    // The wheel zooms the map directly at every width, with no modifier key.
    maxPitch: 75,
    // Level the camera progressively so even a pitched ride zooms out to a whole planet.
    transformCameraUpdate: ({ center, zoom, pitch }) => ({
      zoom: Math.max(zoom, worldZoom(center.lat) - 0.1),
      pitch: Math.min(pitch, Math.max(0, (zoom - 3) * 25)),
    }),
    attributionControl: false,
    transformRequest: transformTileRequest,
  } satisfies Partial<MapOptions>
}

export function configureRideZoom(map: MapLibreMap) {
  map.scrollZoom.setWheelZoomRate(1 / 800)
  map.scrollZoom.setZoomRate(1 / 180)
}

export function prepareRideGlobe(map: MapLibreMap, theme: () => BasemapId) {
  map.setSourceTileLodParams(10, 1.6)
  map.addLayer(globeLight(map, theme))
}

// Keep the terrain preference when the projection switches to the globe.
export function terrainAtZoom(enabled: boolean, zoom: number) {
  return enabled && zoom >= 6.25
}

export function terrainGesture(map: MapLibreMap, is3D: Ref<boolean>, tilt: () => void) {
  // Let MapLibre own the gesture. Starting a second camera animation here cancels the drag.
  let tiltAfterRotation = false
  function rotate({ originalEvent }: { originalEvent?: MouseEvent | TouchEvent }) {
    if (!originalEvent || is3D.value) return
    const rotate =
      'touches' in originalEvent
        ? originalEvent.touches.length >= 2
        : (originalEvent.buttons & 2) !== 0
    if (!rotate) return
    tiltAfterRotation = map.getPitch() === 0
    is3D.value = true
  }

  return {
    rotate,
    pitch(event: { originalEvent?: MouseEvent | TouchEvent }) {
      rotate(event)
      tiltAfterRotation = false
    },
    end() {
      if (!tiltAfterRotation) return
      tiltAfterRotation = false
      tilt()
    },
  }
}

// Keep the outgoing tiles visible while the new source loads, without
// recreating the style, route buffers, camera or terrain.
export function switchRideBasemap(
  map: MapLibreMap,
  next: BasemapId,
  previous: BasemapId | null,
  tileUrl?: string,
) {
  const [earth, base, ...detail] = themeLayers(next, tileUrl)
  const reuse = previous !== null && themeLayers(previous, tileUrl)[1] === base
  map.moveLayer(earth, reuse ? base : 'hillshade-layer')
  map.setLayoutProperty(earth, 'visibility', 'visible')
  if (!reuse) {
    for (const layer of [base, ...detail]) {
      map.moveLayer(layer, 'hillshade-layer')
      map.setLayoutProperty(layer, 'visibility', 'visible')
    }
  }
  if (base === STREET_SOURCE) map.setGlobalStateProperty('lightStreets', next === 'osm')
  map.setPaintProperty('background', 'background-color', getBasemapPreset(next).backgroundColor)
  map.setPaintProperty('hillshade-layer', 'hillshade-exaggeration', next === 'dark' ? 0.35 : 0.45)
  map.setSky(globeSky(next))
}

export function finishRideBasemap(map: MapLibreMap, active: BasemapId, tileUrl?: string) {
  const outgoing = new Set<string>(BASEMAP_PRESETS.flatMap(({ id }) => themeLayers(id, tileUrl)))
  for (const layer of themeLayers(active, tileUrl)) outgoing.delete(layer)
  for (const layer of outgoing) map.setLayoutProperty(layer, 'visibility', 'none')
}

/** Reads an app theme token, so map layers follow the light/dark palette. */
function themeToken(name: '--primary' | '--foreground'): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#1d9e75'
}

// The street palette can be opposite to the app theme.
export function rideMapInk(basemap: BasemapId, tileUrl?: string) {
  const streets = themeLayers(basemap, tileUrl)[1] === STREET_SOURCE
  if (streets && basemap === 'osm') return { streets, brand: '#008062', outline: '#074637' }
  if (streets || basemap === 'satellite') return { streets, brand: '#5dcaa5', outline: '#e1f5ee' }
  return { streets: false, brand: themeToken('--primary'), outline: themeToken('--foreground') }
}
