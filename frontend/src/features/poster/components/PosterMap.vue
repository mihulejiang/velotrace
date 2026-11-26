<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

import type { PosterMapStyle } from '../utils/posterMapStyles'

import { coordinateBounds, loadMapLibre } from '@/features/activities/utils/map3d'
import { buildPosterMapStyle } from '../utils/posterMapStyles'

/**
 * The poster's map background: a stylised MapLibre map with the route, drawn at
 * the export resolution (pixel ratio = export width / preview width) so the
 * saved image is as sharp as the poster size. Pan and zoom frame the route.
 */
const props = defineProps<{
  mapStyle: PosterMapStyle
  route: (readonly [number, number])[]
  routeColor: string
  /** Export width in pixels; the canvas is rendered at this width. */
  exportWidth: number
}>()

const { t } = useI18n()
const container = ref<HTMLElement | null>(null)
let map: MapLibreMap | null = null
let observer: ResizeObserver | null = null

function routeGeoJson(): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: props.route.map((c) => [...c]) },
      },
    ],
  }
}

function pixelRatio(): number {
  const width = container.value?.clientWidth || props.exportWidth
  return props.exportWidth / width
}

/** Leaves the lower part of the frame for the poster's text block. */
function fitRoute(animate: boolean): void {
  const bounds = coordinateBounds(props.route)
  const el = container.value
  if (!map || !bounds || !el) return
  const h = el.clientHeight
  const w = el.clientWidth
  map.fitBounds(bounds, {
    padding: { top: h * 0.08, bottom: h * 0.45, left: w * 0.1, right: w * 0.1 },
    duration: animate ? 500 : 0,
  })
}

function addRoute(): void {
  if (!map) return
  map.addSource('poster-route', { type: 'geojson', data: routeGeoJson() })
  map.addLayer({
    id: 'poster-route-casing',
    type: 'line',
    source: 'poster-route',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#000000', 'line-width': 7, 'line-opacity': 0.25, 'line-blur': 2 },
  })
  map.addLayer({
    id: 'poster-route-line',
    type: 'line',
    source: 'poster-route',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': props.routeColor, 'line-width': 4 },
  })
}

onMounted(async () => {
  const maplibregl = await loadMapLibre()
  const el = container.value
  if (!el) return
  const bounds = coordinateBounds(props.route)
  map = new maplibregl.Map({
    container: el,
    style: buildPosterMapStyle(props.mapStyle),
    bounds: bounds ?? undefined,
    fitBoundsOptions: {
      padding: {
        top: el.clientHeight * 0.08,
        bottom: el.clientHeight * 0.45,
        left: el.clientWidth * 0.1,
        right: el.clientWidth * 0.1,
      },
    },
    pixelRatio: pixelRatio(),
    // Keep the frame readable for the export snapshot.
    canvasContextAttributes: { preserveDrawingBuffer: true },
    // The saved image prints the attribution itself; the live control stays clear of the text block.
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  })
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right')
  map.on('style.load', addRoute)
  observer = new ResizeObserver(() => {
    if (!map) return
    map.setPixelRatio(pixelRatio())
    map.resize()
  })
  observer.observe(el)
})

watch(
  () => props.mapStyle,
  (style) => {
    // setStyle drops the route layers; `style.load` adds them back.
    map?.setStyle(buildPosterMapStyle(style))
  },
)

watch(
  () => props.routeColor,
  (color) => {
    if (map?.getLayer('poster-route-line'))
      map.setPaintProperty('poster-route-line', 'line-color', color)
  },
)

watch(
  () => props.exportWidth,
  () => map?.setPixelRatio(pixelRatio()),
)

watch(
  () => props.route,
  () => {
    ;(map?.getSource('poster-route') as GeoJSONSource | undefined)?.setData(routeGeoJson())
    fitRoute(true)
  },
)

/**
 * Returns the map canvas once every visible tile has rendered.
 *
 * @returns The WebGL canvas, sized at the export resolution.
 */
async function snapshot(): Promise<HTMLCanvasElement> {
  if (!map) throw new Error('map not ready')
  if (!map.loaded() || !map.areTilesLoaded()) {
    await new Promise<void>((resolve) => map!.once('idle', () => resolve()))
  }
  map.triggerRepaint()
  await new Promise<void>((resolve) => map!.once('render', () => resolve()))
  return map.getCanvas()
}

defineExpose({ snapshot, fitRoute })

onBeforeUnmount(() => {
  observer?.disconnect()
  map?.remove()
  map = null
})
</script>

<template>
  <div ref="container" class="size-full" role="img" :aria-label="t('poster.background.map')" />
</template>
