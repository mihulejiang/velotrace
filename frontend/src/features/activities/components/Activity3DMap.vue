<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ChevronDown,
  Compass,
  Earth,
  Route,
  Images,
  Maximize2,
  LocateFixed,
  Mountain,
  Palette,
  Pause,
  Play,
  RotateCcw,
  Video,
} from '@lucide/vue'
import { LngLat } from 'maplibre-gl'
import type {
  ExpressionSpecification,
  NavigationControl,
  GeoJSONSource,
  Map as MapLibreMap,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

import {
  configureRideZoom,
  localizeRideMap,
  GLOBE_TRANSITION_MS,
  rideMapInk,
  rideMapOptions,
  prepareRideGlobe,
  terrainGesture,
  terrainAtZoom,
  switchRideBasemap,
  finishRideBasemap,
} from '@/utils/rideMap'
import { earthZoom, byZoom, heatmapStyle, rideZoom } from '@/features/heatmap/utils/globe'
import { Segmented } from '@/components/ui/segmented'
import RideMapLayers from '@/components/map/RideMapLayers.vue'
import RideTimeline from './RideTimeline.vue'
import type { GeoPoint } from '@/composables/useMapProvider'
import type { RideMapView } from '@/utils/rideMapView'
import { useTheme } from '@/composables/useTheme'
import { useUnitFormat } from '@/composables/useUnitFormat'
import {
  formatDistance,
  formatElevation,
  formatSpeed,
  type Units,
} from '@/features/activities/utils/format'
import type { AlignedTrackPoint, TrackColorMode } from '@/features/activities/utils/trackTelemetry'

import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { elevationLegend } from '@/utils/rideRibbon/heatColor'
import { elevationSamples, RideElevation } from '@/utils/rideRibbon/elevation'
import { themeColor } from '@/lib/themeColor'
import {
  applyTerrain,
  coordinateBounds,
  collapseCompactAttribution,
  loadMapLibre,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import {
  availableColorModes,
  buildColoredTrackGeoJson,
  trackSegments,
} from '@/features/activities/utils/trackTelemetry'
import { nearestProjectedIndex } from '@/features/activities/utils/trackSegment'
import {
  bearingDelta,
  buildCameraPath,
  cameraAtDistance,
  pathDistanceAtIndex,
  type CameraPathOptions,
} from '@/features/activities/utils/cameraPath'
import { indexAtTime, PLAYBACK_SPEEDS, trailGradient } from '@/features/activities/utils/playback'

type CameraMode = 'free' | 'follow' | 'fly'

const props = withDefaults(
  defineProps<{
    /** Fallback GPS points when aligned telemetry is not supplied. */
    points: GeoPoint[]
    /** Aligned multi-metric telemetry points along the track. */
    telemetry?: AlignedTrackPoint[]
    /** Active cursor index synced with charts or animation playback. */
    activeIndex?: number | null
    /** Display unit system (`metric` or `imperial`). */
    units?: Units
    /** Interactive pan/zoom/animation controls. */
    interactive?: boolean
    /** Play this ride in the expanded map and restore the overview on close. */
    replay?: boolean
    expanded?: boolean
    photoCount?: number
    /** Camera at the time the ride was opened on the heatmap. */
    initialView?: RideMapView | null
    /** Track index range selected on the profile; highlighted and framed on the map. */
    highlightRange?: readonly [number, number] | null
  }>(),
  {
    telemetry: () => [],
    activeIndex: null,
    units: 'metric',
    interactive: true,
    highlightRange: null,
    replay: false,
    expanded: false,
    photoCount: 0,
    initialView: null,
  },
)

const emit = defineEmits<{
  routeReady: []
  expand: []
  replay: []
  photos: []
  'update:activeIndex': [index: number | null]
}>()

const { t, locale } = useI18n()
const { formatMetric, unitLabel } = useUnitFormat()
const { config } = useAppConfig()

const container = ref<HTMLElement | null>(null)
/** Floating overlays, measured so a fit keeps the track clear of them. */
const toolbarEl = ref<HTMLElement | null>(null)
const dockEl = ref<HTMLElement | null>(null)
const is3D = ref(props.initialView?.terrain ?? false)
const exaggeration = ref<1 | 1.5 | 2.2>(1)
const relief = ref(props.initialView?.relief ?? 3)
const basemap = ref<BasemapId>(props.initialView?.basemap ?? 'dark')
const globeView = ref(false)
const navigationHost = ref<HTMLElement>()
watch(locale, () => localizeRideMap(container.value, navigationHost.value, t))
let navigation: NavigationControl | undefined
let terrainActive = false
let switchingTheme = false
let mapTileUrl: string | undefined
const colorMode = ref<TrackColorMode>(props.initialView?.elevation ? 'elevation' : 'solid')
const cameraMode = ref<CameraMode>('fly')
const isPlaying = ref(false)
const playbackSpeed = ref<number>(60)
const playProgress = ref(0) // 0 .. trackLength - 1 (float for smooth animation)
const mapReady = ref(false)

let map: MapLibreMap | null = null
let styleReady = false
let rafId: number | null = null
let lastFrameTs = 0
let smoothedBearing = 0

/** Fly-through camera path: smoothed route, and a heading that ignores small bends. */
const CAMERA_PATH: CameraPathOptions = {
  centerSigmaM: 25,
  headingWindowM: 300,
  deadbandDeg: 15,
  recenterM: 800,
  headingSigmaM: 150,
}
/** Time constant of the extra bearing easing during playback, in seconds. */
const BEARING_EASE_S = 0.3
/** Ride time (seconds since start) at the playback position. */
let playClock = 0

/** Normalized telemetry array (uses rich telemetry when available, otherwise wraps raw GeoPoints). */
const trackPoints = computed<AlignedTrackPoint[]>(() => {
  if (props.telemetry.length > 0) {
    return props.telemetry
  }
  return props.points.map((p, index) => ({
    index,
    lat: p.lat,
    lng: p.lng,
    breakBefore: p.breakBefore,
    distanceM: 0,
    elevationM: null,
    gradePct: null,
    speedKmh: null,
    hr: null,
    power: null,
    cadence: null,
    bearing: 0,
    timeS: null,
  }))
})

// Use the same privacy-filtered clock as playback. A photo taken in a recording
// gap has no corresponding track point, even though the rider waits at the pause.
const photoIndices = computed(() => {
  const times = props.initialView?.photoTimes
  const points = trackPoints.value
  const start = points[0]?.timestampMs
  const end = points[points.length - 1]?.timestampMs
  if (!times?.length || start == null || end == null) return []
  const indices: number[] = []
  for (const time of times) {
    if (!Number.isFinite(time) || time < start || time > end) continue
    const position = indexAtTime(points, (time - start) / 1000)
    if (position === null) continue
    const before = Math.floor(position)
    if (points[before + 1]?.breakBefore && points[before]?.timestampMs !== time) continue
    indices.push(Math.round(position))
  }
  return indices
})

// The rider, camera and fading trail all follow the same continuous piece of the route.
const playbackSegments = computed(() => {
  const points = trackPoints.value
  const ranges = trackSegments(points.length, (i) => !!points[i]!.breakBefore)
  return ranges.map(({ start, end }) => {
    const run = points.slice(start, end)
    return {
      start,
      end,
      path: buildCameraPath(run, CAMERA_PATH),
      trail: buildColoredTrackGeoJson(run, 'solid').geojson,
    }
  })
})
const playbackSegment = computed(() => {
  if (!props.replay) return undefined
  const segments = playbackSegments.value
  const index = playProgress.value
  let lo = 0
  let hi = segments.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (segments[mid]!.end <= index) lo = mid + 1
    else hi = mid
  }
  return segments[Math.min(lo, segments.length - 1)]
})
let drawnTrail: GeoJSON.FeatureCollection<GeoJSON.LineString> | undefined
function playbackCamera(progress: number) {
  const segment = playbackSegment.value
  if (!segment) return null
  return cameraAtDistance(segment.path, pathDistanceAtIndex(segment.path, progress - segment.start))
}

/** Rider position at a fractional track index, interpolated between the samples around it. */
function positionAt(progress: number): { lng: number; lat: number; distanceM: number } | null {
  const pts = trackPoints.value
  const last = pts.length - 1
  if (last < 0) return null
  const x = Math.min(last, Math.max(0, progress))
  const k = Math.floor(x)
  const a = pts[k]!
  const b = pts[Math.min(last, k + 1)]!
  const f = b.breakBefore ? 0 : x - k
  return {
    lng: a.lng + bearingDelta(a.lng, b.lng) * f,
    lat: a.lat + (b.lat - a.lat) * f,
    distanceM: a.distanceM + (b.distanceM - a.distanceM) * f,
  }
}

const supportedColorModes = computed(() => availableColorModes(trackPoints.value))

watch(
  supportedColorModes,
  (modes) => {
    if (!modes.includes(colorMode.value)) {
      colorMode.value = 'solid'
    }
  },
  { immediate: true },
)

const mapModes = computed(() => [
  { value: 'solid' as const, label: t('activities.heatmap.footprints'), icon: Route },
  ...(supportedColorModes.value.includes('elevation')
    ? [
        {
          value: 'elevation' as const,
          label: t('activities.map3d.color.elevation'),
          icon: Mountain,
        },
      ]
    : []),
])
const metrics = computed(() =>
  supportedColorModes.value.filter((m) => m !== 'solid' && m !== 'elevation'),
)
const coloredTrack = computed(() =>
  buildColoredTrackGeoJson(trackPoints.value, colorMode.value, themeColor('--color-brand')),
)

const metricActive = computed(() => metrics.value.some((mode) => mode === colorMode.value))
const legend = computed(() => {
  if (elevation.value)
    return {
      low: formatMetric(formatElevation(elevation.value.min, props.units)),
      high: formatMetric(formatElevation(elevation.value.max, props.units)),
      gradient: elevationLegend,
    }
  const { mode, stops } = coloredTrack.value.legend
  if (!stops.length) return null
  function endpoint(stop: (typeof stops)[number]) {
    if ('label' in stop) return stop.label
    if (mode === 'speed') return formatMetric(formatSpeed(stop.value / 3.6, 'ride', props.units))
    if (mode === 'elevation') return formatMetric(formatElevation(stop.value, props.units))
    return formatMetric({
      value: String(Math.round(stop.value)),
      unit: mode === 'hr' ? 'bpm' : 'w',
    })
  }
  return {
    low: endpoint(stops[0]!),
    high: endpoint(stops[stops.length - 1]!),
    gradient: 'linear-gradient(to right, ' + stops.map((s) => s.color).join(',') + ')',
  }
})

const currentIndex = computed<number>(() => {
  const maxIdx = Math.max(0, trackPoints.value.length - 1)
  if (props.replay) {
    return Math.min(maxIdx, Math.max(0, Math.round(playProgress.value)))
  }
  if (props.activeIndex !== null && props.activeIndex >= 0) {
    return Math.min(maxIdx, props.activeIndex)
  }
  return Math.min(maxIdx, Math.max(0, Math.round(playProgress.value)))
})

const currentPoint = computed<AlignedTrackPoint | null>(
  () => trackPoints.value[currentIndex.value] ?? null,
)

const pointMetrics = computed(() => {
  const pt = currentPoint.value
  if (!pt) return []
  const stats = [
    {
      label: t('activities.metrics.distance'),
      metric: formatDistance(pt.distanceM, 'ride', props.units),
    },
  ]
  if (supportedColorModes.value.includes('speed'))
    stats.push({
      label: t('activities.streams.speed'),
      metric: formatSpeed(pt.speedKmh === null ? null : pt.speedKmh / 3.6, 'ride', props.units),
    })
  if (supportedColorModes.value.includes('elevation'))
    stats.push({
      label: t('activities.streams.elevation'),
      metric: formatElevation(pt.elevationM, props.units),
    })
  return stats
})

const showHud = computed(
  () => trackPoints.value.length > 1 && (props.replay || props.activeIndex !== null),
)

const EXAGGERATION_OPTIONS: readonly (1 | 1.5 | 2.2)[] = [1, 1.5, 2.2]

const COLOR_MODE_LABELS: Record<TrackColorMode, string> = {
  solid: 'activities.map3d.color.solid',
  elevation: 'activities.map3d.color.elevation',
  grade: 'activities.map3d.color.grade',
  speed: 'activities.map3d.color.speed',
  hr: 'activities.map3d.color.hr',
  power: 'activities.map3d.color.power',
}

/** Builds GeoJSON for start/finish markers. */
function buildEndpointsGeoJson(): GeoJSON.FeatureCollection<GeoJSON.Point, { role: string }> {
  const pts = trackPoints.value
  const first = pts[0]
  const last = pts[pts.length - 1]
  if (!first || !last) {
    return { type: 'FeatureCollection', features: [] }
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { role: 'start' },
        geometry: { type: 'Point', coordinates: [first.lng, first.lat] },
      },
      {
        type: 'Feature',
        properties: { role: 'finish' },
        geometry: { type: 'Point', coordinates: [last.lng, last.lat] },
      },
    ],
  }
}

/** Builds GeoJSON for the selected stretch, drawn as a halo under the coloured route. */
function buildHighlightGeoJson(): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const range = elevation.value || props.replay ? null : props.highlightRange
  return range
    ? buildColoredTrackGeoJson(trackPoints.value.slice(range[0], range[1] + 1), 'solid').geojson
    : { type: 'FeatureCollection', features: [] }
}

const TRAIL_RGB = '93,203,168'

/** GeoJSON for the cursor dot at a (fractional while playing) track index. */
function buildCursorGeoJson(idx: number): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const active = positionAt(idx)
  return {
    type: 'FeatureCollection',
    features: active
      ? [
          {
            type: 'Feature',
            properties: {},
            geometry: { type: 'Point', coordinates: [active.lng, active.lat] },
          },
        ]
      : [],
  }
}

/** The fading tail at the current playback position, or a clear line before playback starts. */
function currentTrailGradient() {
  const pts = trackPoints.value
  const segment = playbackSegment.value
  const from = segment ? pts[segment.start]!.distanceM : 0
  const total = segment ? pts[segment.end - 1]!.distanceM - from : 0
  const shown = isPlaying.value || playProgress.value > 0
  const at = positionAt(playProgress.value)
  const progress = shown && at && total > 0 ? (at.distanceM - from) / total : 0
  return trailGradient(progress, total, TRAIL_RGB)
}

/** Fit padding that clears the toolbar and playback dock, shrunk on short (mobile) maps. */
function trackPadding(): { top: number; bottom: number; left: number; right: number } {
  const h = container.value?.clientHeight ?? 600
  const scale = Math.min(1, h / 480)
  const toolbarBottom = toolbarEl.value
    ? toolbarEl.value.offsetTop + toolbarEl.value.offsetHeight
    : 0
  const dockTop = dockEl.value ? dockEl.value.offsetTop : h
  return {
    top: Math.max(Math.round(68 * scale), toolbarBottom + 16),
    bottom: Math.max(Math.round(92 * scale), h - dockTop + 16),
    left: Math.round(32 * scale),
    right: Math.round(32 * scale),
  }
}

/** Bounding box of the track, or of the `[from, to]` stretch of it. */
function trackBounds(
  range: readonly [number, number] | null = null,
): [[number, number], [number, number]] | null {
  const pts = range ? trackPoints.value.slice(range[0], range[1] + 1) : trackPoints.value
  return coordinateBounds(pts.map((p) => [p.lng, p.lat] as const))
}

let autoFramed = true
/** A profile selection applies only to the overview. Replay covers the entire ride. */
function fitTrack(resetAngle = false, targetPitch?: number): void {
  const bounds = trackBounds(props.replay ? null : props.highlightRange)
  if (!map || !bounds) return
  if (!props.replay) autoFramed = true
  const padding = trackPadding()
  const { clientWidth, clientHeight } = map.getCanvas()
  const room = {
    width: clientWidth - padding.left - padding.right,
    height: clientHeight - padding.top - padding.bottom,
  }
  const pitch =
    targetPitch ??
    (resetAngle || globeView.value ? (is3D.value || raised ? 52 : 0) : map.getPitch())
  globeView.value = false
  const maxZoom = rideZoom(bounds, room, clientHeight, pitch)
  map.fitBounds(bounds, {
    padding,
    absolutePadding: true,
    pitch,
    bearing: resetAngle ? 0 : map.getBearing(),
    linear: true,
    maxZoom:
      raised && props.highlightRange
        ? Math.min(maxZoom, raised.maxZoom(props.highlightRange, room.height))
        : maxZoom,
    duration: 450,
  })
}

// Only use privacy-filtered telemetry. During the fly-through the rider follows the terrain.
const elevation = computed(() =>
  colorMode.value === 'elevation' && !props.replay ? elevationSamples(trackPoints.value) : null,
)
let raised: RideElevation | null = null
const crestPin = ref<{ x: number; y: number } | null>(null)
function syncCrestPin() {
  const el = container.value
  const pt =
    el && raised && showHud.value && !props.replay
      ? raised.projectSample(currentIndex.value, el.clientWidth, el.clientHeight)
      : null
  if (pt?.x !== crestPin.value?.x || pt?.y !== crestPin.value?.y) crestPin.value = pt
}

function removeElevation() {
  raised?.dispose()
  raised = null
  crestPin.value = null
  invalidateProjectedCache()
}
function syncRouteOpacity() {
  if (styleReady && map?.getLayer('route-line')) {
    map.setPaintProperty('route-line', 'line-opacity', raised ? 0.1 : isPlaying.value ? 0.38 : 0.95)
  }
}
watch(isPlaying, syncRouteOpacity)

function syncElevation() {
  if (!map || !styleReady) return
  if (elevation.value) {
    raised ??= new RideElevation(map, syncCrestPin)
    raised.sync(elevation.value, terrainActive, relief.value)
    raised.setHighlight(props.highlightRange)
  } else removeElevation()
  syncRouteOpacity()
  if (map.getLayer('route-casing'))
    map.setPaintProperty('route-casing', 'line-opacity', raised ? 0 : 0.16)
}

function syncHighlight() {
  if (!map || !styleReady) return
  if (raised) raised.setHighlight(props.highlightRange)
  else {
    const source = map.getSource('route-highlight') as GeoJSONSource | undefined
    source?.setData(buildHighlightGeoJson())
  }
}

function cursorGeoJson(): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return showHud.value && !elevation.value
    ? buildCursorGeoJson(isPlaying.value ? playProgress.value : currentIndex.value)
    : { type: 'FeatureCollection', features: [] }
}

function syncGroundCursor() {
  const source = map?.getSource('playback-cursor') as GeoJSONSource | undefined
  source?.setData(cursorGeoJson())
}

// Repaint the existing geometry when the base changes, including in replay.
function syncRouteInk() {
  if (!map || !styleReady) return
  const { brand, outline } = rideMapInk(basemap.value, mapTileUrl)
  const ink: string | ExpressionSpecification =
    colorMode.value === 'solid' ? brand : ['get', 'color']
  if (map.getLayer('route-highlight-line'))
    map.setPaintProperty('route-highlight-line', 'line-color', outline)
  for (const layer of ['route-line', 'route-casing']) {
    if (map.getLayer(layer)) map.setPaintProperty(layer, 'line-color', ink)
  }
}

/** Adds or updates all route, playback, and marker sources/layers on the active MapLibre style. */
function syncMapLayers(): void {
  if (!map || !styleReady) return

  const routeSource = map.getSource('route-segments') as GeoJSONSource | undefined
  if (routeSource) {
    routeSource.setData(coloredTrack.value.geojson)
  } else {
    map.addSource('route-segments', {
      type: 'geojson',
      tolerance: 0,
      data: coloredTrack.value.geojson,
    })
    map.addLayer({
      id: 'route-casing',
      type: 'line',
      source: 'route-segments',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': 7,
        'line-blur': 3,
        'line-opacity': 0.16,
      },
    })
    map.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'route-segments',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': byZoom([
          [8, 1.65],
          [12, 2],
          [15, 3.5],
        ]),
        'line-opacity': isPlaying.value ? 0.38 : 0.95,
      },
    })
  }

  drawnTrail = playbackSegment.value?.trail
  const trailData = drawnTrail ?? { type: 'FeatureCollection' as const, features: [] }
  const trailSource = map.getSource('playback-trail') as GeoJSONSource | undefined
  if (trailSource) {
    trailSource.setData(trailData)
  } else {
    // lineMetrics enables line-gradient, so each frame repaints the tail instead of rebuilding a
    // growing line.
    map.addSource('playback-trail', {
      type: 'geojson',
      tolerance: 0,
      data: trailData,
      lineMetrics: true,
    })
    map.addLayer({
      id: 'playback-trail-glow',
      type: 'line',
      source: 'playback-trail',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-gradient': currentTrailGradient(),
        'line-width': 9,
        'line-opacity': 0.32,
        'line-blur': 3,
      },
    })
    map.addLayer({
      id: 'playback-trail-line',
      type: 'line',
      source: 'playback-trail',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-gradient': currentTrailGradient(),
        'line-width': 4.5,
        'line-opacity': 0.95,
      },
    })
  }

  const endSource = map.getSource('route-endpoints') as GeoJSONSource | undefined
  if (endSource) {
    endSource.setData(buildEndpointsGeoJson())
  } else {
    map.addSource('route-endpoints', {
      type: 'geojson',
      data: buildEndpointsGeoJson(),
    })
    map.addLayer({
      id: 'route-endpoints-layer',
      type: 'circle',
      source: 'route-endpoints',
      paint: {
        'circle-radius': byZoom([
          [4, 3],
          [10, 4],
          [14, 5],
        ]),
        'circle-color': ['match', ['get', 'role'], 'start', '#159975', '#e65d55'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.5,
      },
    })
  }

  const highlightSource = map.getSource('route-highlight') as GeoJSONSource | undefined
  if (highlightSource) {
    highlightSource.setData(buildHighlightGeoJson())
  } else {
    map.addSource('route-highlight', {
      type: 'geojson',
      tolerance: 0,
      data: buildHighlightGeoJson(),
    })
    map.addLayer(
      {
        id: 'route-highlight-line',
        type: 'line',
        source: 'route-highlight',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-width': 4.5, 'line-opacity': 0.88 },
      },
      'route-line',
    )
  }

  syncRouteInk()
  const cursorSource = map.getSource('playback-cursor') as GeoJSONSource | undefined
  if (cursorSource) {
    cursorSource.setData(cursorGeoJson())
  } else {
    map.addSource('playback-cursor', { type: 'geojson', data: cursorGeoJson() })
    map.addLayer({
      id: 'playback-cursor-halo',
      type: 'circle',
      source: 'playback-cursor',
      paint: {
        'circle-radius': 13,
        'circle-color': '#5dcba8',
        'circle-opacity': 0.35,
      },
    })
    map.addLayer({
      id: 'playback-cursor-dot',
      type: 'circle',
      source: 'playback-cursor',
      paint: {
        'circle-radius': 6,
        'circle-color': '#159975',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2.5,
      },
    })
  }
}

/** Updates only the animated trail & cursor sources for 60 FPS playback. */
function syncPlaybackOverlay(): void {
  if (!map || !styleReady) return
  const trail = playbackSegment.value?.trail
  if (trail && trail !== drawnTrail) {
    const source = map.getSource('playback-trail') as GeoJSONSource | undefined
    source?.setData(trail)
    drawnTrail = trail
  }
  const gradient = currentTrailGradient()
  if (map.getLayer('playback-trail-line')) {
    map.setPaintProperty('playback-trail-line', 'line-gradient', gradient)
    map.setPaintProperty('playback-trail-glow', 'line-gradient', gradient)
  }
  syncGroundCursor()
}

/**
 * Moves the camera during playback according to `cameraMode`, along the smoothed camera path at the
 * fractional playback position, so it glides between samples and holds still through small bends.
 */
function updateCamera(progress: number, dtSec: number): void {
  if (!map) return
  if (cameraMode.value === 'free') return
  const cam = playbackCamera(progress)
  if (!cam) return
  // In 3D, hold the camera at the smoothed route height instead of the terrain under the centre,
  // which would lift and drop the view over every bump in the elevation model.
  const elevation = terrainActive && cam.groundM !== null ? cam.groundM * exaggeration.value : null
  map.setCenterClampedToGround(elevation === null)
  const height = elevation === null ? {} : { elevation }
  if (cameraMode.value === 'follow') {
    map.jumpTo({ center: [cam.lng, cam.lat], ...height })
    return
  }
  const ease = 1 - Math.exp(-dtSec / BEARING_EASE_S)
  smoothedBearing =
    (smoothedBearing + bearingDelta(smoothedBearing, cam.bearing) * ease + 360) % 360
  map.jumpTo({
    center: [cam.lng, cam.lat],
    bearing: smoothedBearing,
    pitch: is3D.value ? 62 : 0,
    zoom: Math.max(map.getZoom(), 14.2),
    ...height,
  })
}

// Only the completion of our entry animation may start the frame-by-frame camera.
// Resize, terrain and cancelled eases also issue moveend.
let entry: object | null = null
let resumeAfterScrub: boolean | null = null
function startClock() {
  lastFrameTs = 0
  rafId = requestAnimationFrame(stepAnimation)
}

function stopLoop(): void {
  isPlaying.value = false
  if (entry) {
    entry = null
    map?.stop()
  }
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  // Outside playback the map follows the terrain again, so panning by hand behaves as usual.
  map?.setCenterClampedToGround(true)
}

function stepAnimation(ts: number): void {
  if (!isPlaying.value) return
  if (lastFrameTs === 0) {
    lastFrameTs = ts
  }
  const dtSec = Math.min(0.1, (ts - lastFrameTs) / 1000)
  lastFrameTs = ts

  const maxIdx = Math.max(1, trackPoints.value.length - 1)
  // The ride's own clock runs `playbackSpeed` times faster than real time, so climbs and stops take
  // their real share of the replay. A track without timestamps plays evenly by point instead, as if
  // it were a one-hour ride.
  playClock += dtSec * playbackSpeed.value
  let next = indexAtTime(trackPoints.value, playClock) ?? (playClock / 3600) * maxIdx
  if (trackPoints.value[Math.floor(next) + 1]?.breakBefore) next = Math.floor(next)

  if (next >= maxIdx) {
    playProgress.value = maxIdx
    updateCamera(maxIdx, dtSec)
    stopLoop()
    emit('update:activeIndex', maxIdx)
    syncPlaybackOverlay()
    return
  }

  playProgress.value = next
  const idx = Math.round(next)
  emit('update:activeIndex', idx)
  syncPlaybackOverlay()
  updateCamera(next, dtSec)
  rafId = requestAnimationFrame(stepAnimation)
}

function play(): void {
  if (!map || !props.replay || trackPoints.value.length < 2) return
  const maxIdx = trackPoints.value.length - 1
  if (playProgress.value >= maxIdx) {
    playProgress.value = 0
    playClock = clockAtIndex(0)
  }
  isPlaying.value = true
  syncPlaybackOverlay()
  const start = playbackCamera(playProgress.value)
  if (!start || cameraMode.value === 'free') {
    startClock()
    return
  }
  smoothedBearing = start.bearing
  entry = {}
  map.easeTo(
    {
      center: [start.lng, start.lat],
      ...(cameraMode.value === 'fly'
        ? {
            zoom: Math.max(map.getZoom(), 14.2),
            pitch: is3D.value ? 62 : 0,
            bearing: start.bearing,
          }
        : {}),
      padding: trackPadding(),
      duration: 450,
    },
    { rideEntry: entry },
  )
}

function togglePlay() {
  if (isPlaying.value) {
    stopLoop()
    syncPlaybackOverlay()
  } else play()
}

function resetPlayback(): void {
  resumeAfterScrub = null
  stopLoop()
  playProgress.value = 0
  playClock = clockAtIndex(0)
  emit('update:activeIndex', null)
  syncPlaybackOverlay()
  fitTrack()
}

function beginScrub() {
  if (resumeAfterScrub !== null) return
  resumeAfterScrub = isPlaying.value
  stopLoop()
}

function endScrub() {
  const resume = resumeAfterScrub
  if (resume === null) return
  resumeAfterScrub = null
  if (resume && playProgress.value < trackPoints.value.length - 1) {
    isPlaying.value = true
    syncPlaybackOverlay()
    startClock()
  } else map?.setCenterClampedToGround(true)
}

function onScrub(event: Event): void {
  const val = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(val)) return
  playProgress.value = val
  playClock = clockAtIndex(val)
  emit('update:activeIndex', Math.round(val))
  syncPlaybackOverlay()
  const cam = playbackCamera(val)
  if (cam && cameraMode.value !== 'free') {
    smoothedBearing = cam.bearing
    updateCamera(val, 0)
  }
}

function releaseCamera() {
  if (!props.replay || cameraMode.value === 'free') return
  cameraMode.value = 'free'
  if (entry) {
    entry = null
    map?.stop()
    startClock()
  }
  map?.setCenterClampedToGround(true)
}

function recenter() {
  releaseCamera()
  fitTrack(true)
}

function worldZoom(lat: number) {
  const el = container.value
  if (!el) return -2
  const { top, bottom } = trackPadding()
  return earthZoom(
    el.clientHeight,
    Math.min(el.clientWidth - 16, el.clientHeight - top - bottom),
    lat,
  )
}

function showGlobe(duration = GLOBE_TRANSITION_MS) {
  if (!map) return
  releaseCamera()
  autoFramed = false
  globeView.value = true
  const bounds = trackBounds(props.highlightRange)
  const center: [number, number] =
    bounds && duration
      ? [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2]
      : [map.getCenter().lng, map.getCenter().lat]
  map.easeTo({
    center,
    zoom: worldZoom(center[1]),
    pitch: 0,
    bearing: 0,
    padding: trackPadding(),
    duration,
  })
}

function syncTerrain(force = false) {
  if (!map || !styleReady) return
  const enabled = terrainAtZoom(is3D.value, map.getZoom())
  if (!force && terrainActive === enabled) return
  terrainActive = enabled
  invalidateProjectedCache()
  applyTerrain(map, enabled, exaggeration.value)
  if (!force) syncElevation()
}

watch(is3D, () => syncTerrain())
watch(relief, syncElevation)

function changeAngle(pitch: number) {
  if (!globeView.value && !entry) map?.easeTo({ pitch, duration: 430 })
}

function toggleTerrain(enabled: boolean) {
  is3D.value = enabled
  if (isPlaying.value && cameraMode.value === 'fly') {
    stopLoop()
    play()
  } else if (!raised && !globeView.value) {
    if (autoFramed && !props.replay) fitTrack(false, enabled ? 52 : 0)
    else changeAngle(enabled ? 52 : 0)
  }
}

function cycleExaggeration(): void {
  invalidateProjectedCache()
  const idx = EXAGGERATION_OPTIONS.indexOf(exaggeration.value)
  exaggeration.value = EXAGGERATION_OPTIONS[(idx + 1) % EXAGGERATION_OPTIONS.length]!
  if (map && terrainActive && styleReady) {
    applyTerrain(map, true, exaggeration.value)
    removeElevation()
    syncElevation()
  }
}

function cycleCameraMode(): void {
  const order: CameraMode[] = ['fly', 'follow', 'free']
  const playing = isPlaying.value
  if (playing) stopLoop()
  cameraMode.value = order[(order.indexOf(cameraMode.value) + 1) % order.length]!
  if (playing) play()
}

function cycleSpeed(): void {
  const idx = PLAYBACK_SPEEDS.indexOf(playbackSpeed.value as (typeof PLAYBACK_SPEEDS)[number])
  playbackSpeed.value = PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length]!
}

/** Ride clock (seconds) at a track index, for resuming playback from the scrubber. */
function clockAtIndex(idx: number): number {
  const pts = trackPoints.value
  const p = pts[Math.min(pts.length - 1, Math.max(0, Math.round(idx)))]
  if (p?.timeS != null) return p.timeS
  return (idx / Math.max(1, pts.length - 1)) * 3600
}

let displayedTheme: BasemapId | null = null
function applyBasemap() {
  if (!map || !styleReady || displayedTheme === basemap.value) return
  switchingTheme = true
  switchRideBasemap(map, basemap.value, displayedTheme, mapTileUrl)
  syncRouteInk()
  displayedTheme = basemap.value
}
function finishThemeSwitch() {
  if (!map || !switchingTheme || !displayedTheme) return
  switchingTheme = false
  finishRideBasemap(map, displayedTheme, mapTileUrl)
}
watch(basemap, applyBasemap)
watch(useTheme().theme, syncRouteInk, { flush: 'post' })

let hoverFrame: number | null = null
let projectedCache: ({ x: number; y: number } | null)[] | null = null
let projectedScene: RideElevation['scene'] = null

function cancelHover() {
  if (hoverFrame !== null) cancelAnimationFrame(hoverFrame)
  hoverFrame = null
}

function inspectRoute(point: { x: number; y: number }) {
  if (!map || props.replay || !container.value || map.isMoving()) return
  const scene = raised?.scene ?? null
  if (!projectedCache || projectedScene !== scene) {
    const { clientWidth, clientHeight } = container.value
    if (raised && !raised.matrix) return
    projectedScene = scene
    projectedCache = trackPoints.value.map((p, index) =>
      raised
        ? raised.projectSample(index, clientWidth, clientHeight)
        : map!.project([p.lng, p.lat]),
    )
  }
  let idx = nearestProjectedIndex(projectedCache, point.x, point.y, 24)
  if (!raised && idx !== null && map.getZoom() <= 5) {
    const pixel = projectedCache[idx]!
    const sample = trackPoints.value[idx]!
    if (map.unproject([pixel.x, pixel.y]).distanceTo(new LngLat(sample.lng, sample.lat)) > 1000)
      idx = null
  }
  map.getCanvas().style.cursor = idx === null ? '' : 'crosshair'
  if (idx !== props.activeIndex) emit('update:activeIndex', idx)
}

function invalidateProjectedCache(): void {
  projectedScene = null
  projectedCache = null
}

function overviewView(m: MapLibreMap) {
  const { lng, lat } = m.getCenter()
  return {
    camera: {
      center: [lng, lat] as [number, number],
      zoom: m.getZoom(),
      bearing: m.getBearing(),
      pitch: m.getPitch(),
      padding: m.getPadding(),
    },
    basemap: basemap.value,
    terrain: is3D.value,
    globe: globeView.value,
    autoFramed,
    width: m.getCanvas().clientWidth,
    height: m.getCanvas().clientHeight,
    exaggeration: exaggeration.value,
    color: colorMode.value,
    cursor: props.activeIndex,
  }
}
let overview: ReturnType<typeof overviewView> | null = null

function syncReplay() {
  if (!map || !props.interactive) return
  if (props.replay) {
    if (overview || !styleReady || trackPoints.value.length < 2) return
    map.stop()
    overview = overviewView(map)
    if (props.highlightRange && !raised) syncHighlight()
    syncElevation()
    map.resize()
    globeView.value = false
    // MapLibre handles reduced motion for transitions, but not our per-frame camera.
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      cameraMode.value = 'free'
      fitTrack()
    } else {
      cameraMode.value = 'fly'
      is3D.value = true
      syncTerrain()
    }
    playProgress.value = 0
    playClock = clockAtIndex(0)
    play()
  } else if (overview) {
    resumeAfterScrub = null
    stopLoop()
    const previous = overview
    map.resize()
    overview = null
    is3D.value = previous.terrain
    exaggeration.value = previous.exaggeration
    colorMode.value = previous.color
    basemap.value = previous.basemap
    autoFramed = previous.autoFramed
    globeView.value = previous.globe
    playProgress.value = 0
    // Replay can start inside the already expanded map. Fit its camera to the
    // smaller inline canvas instead of restoring fullscreen padding verbatim.
    const resized =
      previous.width !== map.getCanvas().clientWidth ||
      previous.height !== map.getCanvas().clientHeight
    map.jumpTo(resized ? { ...previous.camera, padding: trackPadding() } : previous.camera)
    syncTerrain(true)
    syncElevation()
    if (resized && previous.globe) showGlobe(0)
    else if (resized && previous.autoFramed) fitTrack()
    if (props.highlightRange && !raised) syncHighlight()
    emit('update:activeIndex', previous.cursor)
    syncPlaybackOverlay()
  }
}

// The parent resizes the existing map on entry, before the camera is animated.
watch(() => props.replay, syncReplay, { flush: 'post' })
watch(
  () => props.expanded,
  () => {
    if (!props.replay && !overview) map?.resize()
  },
  { flush: 'post' },
)

async function initMap(): Promise<void> {
  if (map || !container.value || trackPoints.value.length === 0) return
  const maplibregl = await loadMapLibre()
  if (!container.value || map) return

  const view = props.initialView
  styleReady = false
  displayedTheme = basemap.value
  mapTileUrl = config.value.map.tileUrl
  map = new maplibregl.Map({
    container: container.value,
    style: heatmapStyle(basemap.value, mapTileUrl),
    ...rideMapOptions(worldZoom),
    // Open framed on the track instead of waiting for the `load` event, which
    // only fires after every basemap and DEM tile has arrived.
    ...(view
      ? { center: view.center, zoom: view.zoom, pitch: view.pitch, bearing: view.bearing }
      : {
          bounds: trackBounds() ?? undefined,
          fitBoundsOptions: { padding: trackPadding(), absolutePadding: true, maxZoom: 16 },
        }),
    interactive: props.interactive,
  })
  configureRideZoom(map)
  if (props.interactive) {
    navigation = new maplibregl.NavigationControl({ visualizePitch: true })
    navigationHost.value?.append(navigation.onAdd(map))
  }
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left')
  localizeRideMap(container.value, navigationHost.value, t)
  if (basemap.value === 'satellite') collapseCompactAttribution(map)
  map.on('movestart', finishThemeSwitch)
  map.on('idle', finishThemeSwitch)
  // A loaded style still has to send the route through the GeoJSON worker.
  // Wait for its first frame, independently of the basemap and terrain tiles.
  const onRouteFrame = () => {
    if (!map?.getSource('route-segments') || !map.isSourceLoaded('route-segments')) return
    map.off('render', onRouteFrame)
    emit('routeReady')
  }
  map.on('render', onRouteFrame)
  map.on('zoom', () => syncTerrain())
  map.on('zoomend', () => {
    if (map) globeView.value = map.getZoom() <= worldZoom(map.getCenter().lat) + 0.25
  })

  if (props.interactive) {
    // A drag, zoom or rotate by the user during playback hands the camera over to them.
    const manual = (e: { originalEvent?: Event }, moved = true) => {
      if (e.originalEvent) {
        cancelHover()
        if (!props.replay && moved) autoFramed = false
        releaseCamera()
      }
    }
    // Scroll zoom is deferred by MapLibre. Yield before the next follow frame can cancel it.
    map.on('wheel', manual)
    map.on('dragstart', manual)
    map.on('zoomstart', manual)
    const gesture = terrainGesture(map, is3D, () => {
      if (terrainActive) changeAngle(52)
    })
    map.on('rotatestart', (event) => {
      manual(event, false)
      gesture.rotate(event)
    })
    map.on('pitchstart', (event) => {
      manual(event, false)
      gesture.pitch(event)
    })
    map.on('moveend', (event) => {
      gesture.end()
      if (entry && 'rideEntry' in event && event.rideEntry === entry) {
        entry = null
        startClock()
      }
    })

    // Invalidate projected route coordinates whenever the camera or viewport moves.
    map.on('move', invalidateProjectedCache)
    map.on('resize', () => {
      invalidateProjectedCache()
      if (!styleReady || overview) return
      if (globeView.value) showGlobe(0)
      else if (autoFramed && !props.replay) fitTrack()
    })

    // MapLibre suppresses clicks after dragging. Touch taps retain their reading after mouseout.
    let tapped = false
    map.on('click', (e) => {
      if (props.replay) return
      cancelHover()
      tapped = true
      inspectRoute(e.point)
    })
    map.on('mousemove', (e) => {
      if (props.replay || e.originalEvent?.buttons || hoverFrame !== null) return
      tapped = false
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = null
        inspectRoute(e.point)
      })
    })
    map.on('mouseout', () => {
      cancelHover()
      if (map) map.getCanvas().style.cursor = ''
      if (!props.replay && !tapped) emit('update:activeIndex', null)
    })
  }

  // MapLibre restores its style without custom layers or their GL buffers.
  map.on('webglcontextlost', () => {
    styleReady = false
    cancelHover()
    resumeAfterScrub = null
    stopLoop()
    removeElevation()
  })
  map.on('style.load', () => {
    invalidateProjectedCache()
    const firstLoad = !mapReady.value
    styleReady = true
    mapReady.value = true
    if (map) prepareRideGlobe(map, () => basemap.value)
    applyBasemap()
    syncTerrain(true)
    syncMapLayers()
    syncElevation()
    if (props.replay) syncReplay()
    else if (firstLoad && view && map) {
      const bounds = trackBounds()
      const fit =
        bounds &&
        map.cameraForBounds(bounds, {
          bearing: view.bearing,
          padding: trackPadding(),
          absolutePadding: true,
          maxZoom: 16,
        })
      if (fit?.zoom !== undefined && fit.zoom > view.zoom + 0.8) {
        map.easeTo({ ...fit, pitch: view.pitch, duration: 450 })
      }
    }
  })
}

onMounted(() => {
  void initMap()
})

watch(trackPoints, (pts) => {
  invalidateProjectedCache()
  resumeAfterScrub = null
  stopLoop()
  playProgress.value = 0
  playClock = clockAtIndex(0)
  if (overview) overview.cursor = null
  if (pts.length > 0 && !map) {
    void initMap()
  } else if (map && mapReady.value) {
    syncMapLayers()
    syncElevation()
    if (props.replay) {
      if (!overview) syncReplay()
      else play()
    } else fitTrack()
  }
})

watch(
  () => props.highlightRange,
  () => {
    if (map && mapReady.value) {
      syncHighlight()
      if (!props.replay) fitTrack()
    }
  },
)

async function chooseColor(mode: TrackColorMode) {
  const previous = colorMode.value
  if (previous === mode) return
  colorMode.value = mode
  // Measure after the new legend is laid out. Only adjust an automatic frame.
  await nextTick()
  if (!map || !autoFramed || props.replay || globeView.value) return
  if (mode === 'elevation') fitTrack(false, Math.max(map.getPitch(), 52))
  else if (previous === 'elevation' && !is3D.value) fitTrack(false, 0)
  else if (mode === 'solid' || previous === 'solid') fitTrack()
}
watch(colorMode, () => {
  if (map && mapReady.value) {
    syncMapLayers()
    syncElevation()
  }
})

watch(
  () => props.activeIndex,
  () => {
    // Hovering the charts or the map only moves the cursor; the playback position stays where
    // playback or the scrubber left it, so no played trail lingers after the pointer leaves.
    if (props.replay) return
    if (raised) syncCrestPin()
    else if (styleReady) syncGroundCursor()
  },
)

onBeforeUnmount(() => {
  cancelHover()
  projectedCache = null
  stopLoop()
  removeElevation()
  styleReady = false
  navigation?.onRemove()
  map?.remove()
  map = null
})
</script>

<template>
  <div class="ride-map relative isolate size-full overflow-hidden select-none">
    <div ref="container" class="size-full" role="img" :aria-label="t('activities.map.label')" />

    <span
      v-if="crestPin"
      aria-hidden="true"
      class="pointer-events-none absolute z-10 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary shadow-sm"
      :style="{ left: crestPin.x + 'px', top: crestPin.y + 'px' }"
    />

    <div
      v-if="interactive && trackPoints.length"
      ref="toolbarEl"
      class="ride-tools pointer-events-none absolute z-20 flex items-center justify-between gap-1.5"
    >
      <div class="pointer-events-auto flex items-center gap-1.5">
        <Segmented
          :model-value="colorMode"
          class="mode-strip rounded-input border border-border/70 bg-card/95 p-1 [&_button]:rounded-md"
          :options="mapModes"
          :label="t('activities.heatmap.modeLabel')"
          size="sm"
          @update:model-value="chooseColor"
        />
        <DropdownMenu v-if="metrics.length">
          <DropdownMenuTrigger
            class="map-tool metric-tool"
            :data-active="metricActive"
            :aria-label="t('activities.map3d.colorBy')"
            :title="t('activities.map3d.colorBy')"
          >
            <Palette class="size-4" aria-hidden="true" />
            <span>{{
              metricActive ? t(COLOR_MODE_LABELS[colorMode]) : t('activities.map3d.colorBy')
            }}</span>
            <ChevronDown class="size-3.5" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              v-for="mode in metrics"
              :key="mode"
              :class="colorMode === mode && 'bg-muted text-primary'"
              @select="chooseColor(mode)"
            >
              {{ t(COLOR_MODE_LABELS[mode]) }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div class="pointer-events-auto flex items-center gap-1.5">
        <button
          type="button"
          class="map-tool"
          :aria-pressed="globeView"
          :aria-label="t('activities.heatmap.globe')"
          :title="t('activities.heatmap.globe')"
          @click="globeView ? recenter() : showGlobe()"
        >
          <Earth class="size-4" />
        </button>
        <RideMapLayers v-model:basemap="basemap" :terrain="is3D" @update:terrain="toggleTerrain">
          <template #overlays>
            <button
              v-if="is3D"
              type="button"
              class="flex h-8 items-center justify-between text-meta hover:text-primary"
              @click="cycleExaggeration"
            >
              {{ t('activities.map3d.exaggeration') }}
              <span class="text-primary tabular-nums">{{ exaggeration }}×</span>
            </button>
          </template>
          <label v-if="elevation" class="flex flex-col gap-1.5 text-meta">
            <span class="flex justify-between"
              >{{ t('activities.heatmap.relief')
              }}<span class="text-primary tabular-nums">{{ relief }}×</span></span
            >
            <input
              v-model.number="relief"
              type="range"
              min="1"
              max="6"
              step="0.25"
              class="w-full accent-primary"
            />
          </label>
        </RideMapLayers>
      </div>
    </div>

    <div
      v-if="interactive"
      ref="dockEl"
      class="ride-dock pointer-events-none absolute inset-x-3 z-20 flex flex-col items-center gap-2"
      :class="replay && 'with-playback'"
    >
      <div
        v-if="showHud && !replay"
        class="reading flex max-w-full flex-wrap justify-center gap-x-3 rounded-input border border-border/60 bg-card/95 px-2.5 py-1 text-meta tabular-nums"
        :class="!expanded && 'lg:hidden'"
      >
        <span v-for="stat in pointMetrics" :key="stat.label" class="whitespace-nowrap">
          <span class="sr-only">{{ stat.label }}</span>
          {{ formatMetric(stat.metric) }}
        </span>
      </div>
      <div
        v-if="legend"
        class="legend flex max-w-full items-center gap-1.5 rounded-input border border-border/60 bg-card/95 px-2.5 py-1 text-hint tabular-nums"
      >
        <span v-if="metricActive" class="active-metric">{{ t(COLOR_MODE_LABELS[colorMode]) }}</span>
        {{ legend.low }}
        <span
          class="h-1.5 w-16 shrink rounded-full sm:w-24"
          :style="{ background: legend.gradient }"
        ></span>
        {{ legend.high }}
      </div>
      <div
        v-show="!replay"
        class="map-dock pointer-events-auto flex items-center gap-1 rounded-card border border-border/75 bg-card/95 p-1.5 sm:gap-2"
      >
        <button
          v-if="trackPoints.length > 1"
          type="button"
          class="play-button"
          :aria-label="t('activities.rideView.replay')"
          :title="t('activities.rideView.replay')"
          @click="emit('replay')"
        >
          <Play class="size-4 translate-x-px fill-current" />
        </button>
        <button
          v-if="photoCount"
          type="button"
          class="dock-action w-auto! gap-1 px-1.5 tabular-nums"
          :aria-label="t('activities.heatmap.view.gallery') + ' · ' + photoCount"
          :title="t('activities.heatmap.view.gallery')"
          @click="emit('photos')"
        >
          <Images class="size-4" /><span class="text-meta">{{ photoCount }}</span>
        </button>
        <div aria-hidden="true" class="mx-0.5 h-5 w-px bg-border" />
        <div ref="navigationHost" class="dock-navigation" />
        <button
          class="dock-action"
          type="button"
          :aria-label="t('activities.map.recenter')"
          :title="t('activities.map.recenter')"
          @click="recenter"
        >
          <LocateFixed class="size-4" />
        </button>
        <button
          v-show="!expanded"
          class="dock-action"
          type="button"
          :aria-label="t('activities.heatmap.mapOnly')"
          :title="t('activities.heatmap.mapOnly')"
          @click="emit('expand')"
        >
          <Maximize2 class="size-4" />
        </button>
      </div>
      <div
        v-if="replay && trackPoints.length > 1"
        class="map-panel-surface pointer-events-auto flex w-full max-w-3xl flex-col gap-2 rounded-card border border-border/75 bg-card/95 p-2.5"
      >
        <dl class="flex justify-evenly divide-x divide-border">
          <div
            v-for="stat in pointMetrics"
            :key="stat.label"
            class="flex flex-1 flex-col items-center gap-0.5"
          >
            <dt class="text-hint">{{ stat.label }}</dt>
            <dd class="text-item-title tabular-nums">
              {{ stat.metric.value }}
              <span class="text-hint">{{
                stat.metric.unit ? unitLabel(stat.metric.unit) : ''
              }}</span>
            </dd>
          </div>
        </dl>
        <div class="play-row flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            class="play-button"
            :aria-label="isPlaying ? t('activities.map3d.pause') : t('activities.map3d.play')"
            @click="togglePlay"
          >
            <Pause v-if="isPlaying" class="size-4" />
            <Play v-else class="size-4 translate-x-0.5" />
          </button>

          <button
            type="button"
            class="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-lg:size-11"
            :aria-label="t('activities.map3d.reset')"
            :title="t('activities.map3d.reset')"
            @click="resetPlayback"
          >
            <RotateCcw class="size-4" />
          </button>

          <RideTimeline
            :points="trackPoints"
            :photo-indices="photoIndices"
            :progress="playProgress"
            :label="t('activities.map3d.progress')"
            :reading="pointMetrics[0] ? formatMetric(pointMetrics[0].metric) : undefined"
            @begin="beginScrub"
            @end="endScrub"
            @input="onScrub"
          />

          <button
            type="button"
            class="tool shrink-0 text-meta tabular-nums"
            :title="t('activities.map3d.speed')"
            :aria-label="t('activities.map3d.speed') + ' · ' + playbackSpeed + '×'"
            @click="cycleSpeed"
          >
            {{ playbackSpeed }}×
          </button>

          <button
            type="button"
            class="tool shrink-0 text-meta tabular-nums"
            :title="t('activities.map3d.camera')"
            :aria-label="
              t('activities.map3d.camera') + ' · ' + t(`activities.map3d.cameraMode.${cameraMode}`)
            "
            @click="cycleCameraMode"
          >
            <Video v-if="cameraMode === 'fly'" class="size-3.5 text-primary" />
            <Compass v-else class="size-3.5" />
            <span>{{ t(`activities.map3d.cameraMode.${cameraMode}`) }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped src="../../../components/map/controls.css"></style>
<style scoped>
@reference "../../../assets/main.css";
.ride-map {
  background: #030915;
  container-type: inline-size;
}
.ride-tools {
  top: calc(var(--map-inset-top, 0px) + 0.75rem);
  left: calc(var(--map-inset-left, 0px) + 0.75rem);
  right: 0.75rem;
}
.mode-strip :deep(button > span) {
  @apply rounded-md shadow-none;
}
.metric-tool {
  @apply w-auto gap-1.5 px-2.5 text-meta;
}
.metric-tool[data-active='true'] {
  @apply border-primary/50 bg-card text-primary;
}
.active-metric {
  @apply hidden shrink-0 text-foreground;
}
.play-button {
  @apply inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-[filter,scale] hover:brightness-105 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 motion-reduce:transition-none;
}
.tool {
  @apply inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md px-1.5 text-foreground transition-colors hover:bg-muted sm:px-2;
}
.ride-map :deep(.maplibregl-ctrl-attrib.maplibregl-compact-show) {
  @apply bg-card/95 text-micro leading-tight text-foreground;
}
.ride-map :deep(.maplibregl-ctrl-attrib-inner a) {
  color: inherit;
}
.ride-map :deep(.maplibregl-ctrl-bottom-left) {
  bottom: var(--map-inset-bottom, 0px);
  max-width: calc(100% - 1rem);
}
.ride-map :deep(.maplibregl-ctrl-bottom-left .maplibregl-ctrl) {
  margin: 0 0 4px 8px;
}
.ride-dock {
  bottom: calc(var(--map-inset-bottom, 0px) + 0.75rem);
}
.ride-dock.with-playback {
  bottom: calc(var(--map-inset-bottom, 0px) + 2rem);
}
@container (width < 800px) {
  .ride-dock {
    bottom: calc(var(--map-inset-bottom, 0px) + 2rem);
  }
}
:global(.dark .ride-map .maplibregl-compact-show .maplibregl-ctrl-attrib-button),
:global(.dark .ride-map .maplibregl-ctrl-icon) {
  filter: invert(1);
}
@media (width < 64rem) {
  .mode-strip {
    @apply shrink-0 p-0;
  }
  .mode-strip :deep(button) {
    @apply h-11 min-w-11 px-2;
  }
  .mode-strip :deep(button > span) {
    @apply inset-1;
  }
  .play-button,
  .dock-action,
  .dock-navigation :deep(.maplibregl-ctrl-group button),
  .tool {
    @apply h-11 min-w-11;
  }
}
@container (width < 640px) {
  .mode-strip :deep(svg),
  .metric-tool > span,
  .metric-tool > svg:last-child {
    display: none;
  }
  .active-metric {
    display: inline;
  }
  .metric-tool {
    @apply size-11 p-0;
  }
  .dock-navigation {
    display: none;
  }
}
@container (width < 368px) {
  .ride-tools,
  .ride-tools > div {
    gap: 3px;
  }
  .mode-strip :deep(button) {
    @apply px-1;
  }
  .play-row {
    @apply gap-0.5;
  }
  .tool span {
    @apply sr-only;
  }
}
@container (width < 336px) {
  .mode-strip :deep(button) {
    @apply size-11 gap-0 p-0;
    font-size: 0;
  }
  .mode-strip :deep(svg) {
    @apply inline size-4;
  }
}
</style>
