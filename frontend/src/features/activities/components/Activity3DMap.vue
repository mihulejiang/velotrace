<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ChevronDown,
  Compass,
  Layers,
  LocateFixed,
  Mountain,
  Palette,
  Pause,
  Play,
  RotateCcw,
  Video,
} from '@lucide/vue'
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

import type { GeoPoint } from '@/composables/useMapProvider'
import type { RideMapView } from '@/utils/rideMapView'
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
import { elevationSamples, RideElevation } from '@/utils/rideRibbon/elevation'
import { themeColor } from '@/lib/themeColor'
import {
  applyTerrain,
  BASEMAP_PRESETS,
  buildRideMapStyle,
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
    initialView: null,
  },
)

const emit = defineEmits<{
  'update:activeIndex': [index: number | null]
}>()

const { t } = useI18n()
const { formatMetric, unitLabel } = useUnitFormat()
const { config } = useAppConfig()

const container = ref<HTMLElement | null>(null)
/** Floating overlays, measured so a fit keeps the track clear of them. */
const toolbarEl = ref<HTMLElement | null>(null)
const dockEl = ref<HTMLElement | null>(null)
const is3D = ref(props.initialView?.terrain ?? false)
const exaggeration = ref<1 | 1.5 | 2.2>(props.initialView ? 1 : 1.5)
const basemap = ref<BasemapId>(props.initialView?.basemap ?? 'satellite')
const activeBasemapLabelKey = computed(
  () => BASEMAP_PRESETS.find((preset) => preset.id === basemap.value)?.labelKey ?? '',
)
const colorMode = ref<TrackColorMode>(props.initialView?.elevation ? 'elevation' : 'grade')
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
      colorMode.value = modes.includes('grade')
        ? 'grade'
        : modes.includes('elevation')
          ? 'elevation'
          : 'solid'
    }
  },
  { immediate: true },
)

const coloredTrack = computed(() =>
  buildColoredTrackGeoJson(trackPoints.value, colorMode.value, themeColor('--color-brand')),
)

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

const TRAIL_RGB = '56,189,248'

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
    left: Math.round(48 * scale),
    right: Math.round(48 * scale),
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
/** Fits the map to the selected stretch when there is one, otherwise to the whole track. */
function fitTrack(): void {
  const bounds = trackBounds(props.highlightRange)
  if (!map || !bounds) return
  if (!props.replay) autoFramed = true
  const padding = trackPadding()
  const availableHeight = map.getCanvas().clientHeight - padding.top - padding.bottom
  map.fitBounds(bounds, {
    padding,
    absolutePadding: true,
    pitch: map.getPitch(),
    bearing: map.getBearing(),
    linear: true,
    maxZoom:
      raised && props.highlightRange ? raised.maxZoom(props.highlightRange, availableHeight) : 16,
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
    raised.sync(elevation.value, is3D.value, props.initialView?.relief ?? 1)
    raised.setHighlight(props.highlightRange)
  } else removeElevation()
  syncRouteOpacity()
  if (map.getLayer('route-casing'))
    map.setPaintProperty('route-casing', 'line-opacity', raised ? 0 : 0.45)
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

/** Adds or updates all route, playback, and marker sources/layers on the active MapLibre style. */
function syncMapLayers(): void {
  if (!map || !styleReady) return

  const routeSource = map.getSource('route-segments') as GeoJSONSource | undefined
  if (routeSource) {
    routeSource.setData(coloredTrack.value.geojson)
  } else {
    map.addSource('route-segments', {
      type: 'geojson',
      data: coloredTrack.value.geojson,
    })
    map.addLayer({
      id: 'route-casing',
      type: 'line',
      source: 'route-segments',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#090d16',
        'line-width': 7,
        'line-opacity': 0.45,
      },
    })
    map.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'route-segments',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': 4.5,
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
        'circle-radius': 6.5,
        'circle-color': ['match', ['get', 'role'], 'start', '#22c55e', '#ef4444'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2.5,
      },
    })
  }

  const highlightSource = map.getSource('route-highlight') as GeoJSONSource | undefined
  if (highlightSource) {
    highlightSource.setData(buildHighlightGeoJson())
  } else {
    map.addSource('route-highlight', { type: 'geojson', data: buildHighlightGeoJson() })
    map.addLayer(
      {
        id: 'route-highlight-line',
        type: 'line',
        source: 'route-highlight',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.85 },
      },
      'route-line',
    )
  }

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
        'circle-color': '#38bdf8',
        'circle-opacity': 0.35,
      },
    })
    map.addLayer({
      id: 'playback-cursor-dot',
      type: 'circle',
      source: 'playback-cursor',
      paint: {
        'circle-radius': 6,
        'circle-color': '#0ea5e9',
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
  const elevation = is3D.value && cam.groundM !== null ? cam.groundM * exaggeration.value : null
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

function beginScrub(event: PointerEvent | KeyboardEvent) {
  if (resumeAfterScrub !== null) return
  if (
    'key' in event &&
    ![
      'ArrowLeft',
      'ArrowRight',
      'ArrowUp',
      'ArrowDown',
      'PageDown',
      'PageUp',
      'Home',
      'End',
    ].includes(event.key)
  )
    return
  if ('pointerId' in event)
    (event.currentTarget as HTMLInputElement).setPointerCapture(event.pointerId)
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
  fitTrack()
}

function toggle3D(): void {
  invalidateProjectedCache()
  is3D.value = !is3D.value
  // Before the style loads, the `style.load` handler applies the new state.
  if (!map || !styleReady) return
  applyTerrain(map, is3D.value, exaggeration.value)
  syncElevation()
  if (isPlaying.value && cameraMode.value === 'fly') {
    stopLoop()
    play()
  } else
    map.easeTo(is3D.value ? { pitch: 58, duration: 500 } : { pitch: 0, bearing: 0, duration: 500 })
}

function cycleExaggeration(): void {
  invalidateProjectedCache()
  const idx = EXAGGERATION_OPTIONS.indexOf(exaggeration.value)
  exaggeration.value = EXAGGERATION_OPTIONS[(idx + 1) % EXAGGERATION_OPTIONS.length]!
  if (map && is3D.value && styleReady) {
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

function setBasemap(next: BasemapId): void {
  if (basemap.value === next) return
  basemap.value = next
  if (!map) return
  removeElevation()
  styleReady = false
  map.setStyle(buildRideMapStyle(next, is3D.value, exaggeration.value, config.value.map.tileUrl))
}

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
  const idx = nearestProjectedIndex(projectedCache, point.x, point.y, 24)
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
    cameraMode.value = 'fly'
    if (!is3D.value) {
      is3D.value = true
      applyTerrain(map, true, exaggeration.value)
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
    if (previous.basemap !== basemap.value) setBasemap(previous.basemap)
    else if (styleReady) applyTerrain(map, is3D.value, exaggeration.value)
    playProgress.value = 0
    map.jumpTo(previous.camera)
    syncElevation()
    if (props.highlightRange && !raised) syncHighlight()
    emit('update:activeIndex', previous.cursor)
    syncPlaybackOverlay()
  }
}

// The parent resizes the existing map on entry, before the camera is animated.
watch(() => props.replay, syncReplay, { flush: 'post' })

async function initMap(): Promise<void> {
  if (map || !container.value || trackPoints.value.length === 0) return
  const maplibregl = await loadMapLibre()
  if (!container.value || map) return

  const view = props.initialView
  styleReady = false
  map = new maplibregl.Map({
    container: container.value,
    style: buildRideMapStyle(
      basemap.value,
      is3D.value,
      exaggeration.value,
      config.value.map.tileUrl,
    ),
    // Open framed on the track instead of waiting for the `load` event, which
    // only fires after every basemap and DEM tile has arrived.
    ...(view
      ? { center: view.center, zoom: view.zoom, pitch: view.pitch, bearing: view.bearing }
      : {
          bounds: trackBounds() ?? undefined,
          fitBoundsOptions: { padding: trackPadding(), absolutePadding: true, maxZoom: 16 },
        }),
    interactive: props.interactive,
    // Match the heatmap: wheel zoom and single-finger pan in both overview and replay.
    cooperativeGestures: false,
    maxPitch: 80,
    attributionControl: false,
  })

  if (props.interactive) {
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right')
  }
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right')
  collapseCompactAttribution(map)

  if (props.interactive) {
    // A drag, zoom or rotate by the user during playback hands the camera over to them.
    const manual = (e: { originalEvent?: Event }) => {
      if (e.originalEvent) {
        cancelHover()
        if (!props.replay) autoFramed = false
        releaseCamera()
      }
    }
    // Scroll zoom is deferred by MapLibre. Yield before the next follow frame can cancel it.
    map.on('wheel', manual)
    map.on('dragstart', manual)
    map.on('zoomstart', manual)
    map.on('rotatestart', manual)
    map.on('pitchstart', manual)
    map.on('moveend', (event) => {
      if (entry && 'rideEntry' in event && event.rideEntry === entry) {
        entry = null
        startClock()
      }
    })

    // Invalidate projected route coordinates whenever the camera or viewport moves.
    map.on('move', invalidateProjectedCache)
    map.on('resize', () => {
      invalidateProjectedCache()
      if (autoFramed && !props.replay && !overview && styleReady) fitTrack()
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
    if (map) applyTerrain(map, is3D.value, exaggeration.value)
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
  map?.remove()
  map = null
})
</script>

<template>
  <div class="relative isolate size-full overflow-hidden bg-muted select-none">
    <div ref="container" class="size-full" role="img" :aria-label="t('activities.map.label')" />

    <span
      v-if="crestPin"
      aria-hidden="true"
      class="pointer-events-none absolute z-10 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-sky-500 shadow-sm"
      :style="{ left: crestPin.x + 'px', top: crestPin.y + 'px' }"
    />

    <!-- Top-left toolbar: 2D/3D, exaggeration, basemap, track color metric -->
    <div
      v-if="interactive && trackPoints.length > 0"
      ref="toolbarEl"
      class="absolute top-[calc(var(--map-inset-top,0px)+0.75rem)] left-[calc(var(--map-inset-left,0px)+0.75rem)] z-20 flex max-w-[calc(100%-4rem-var(--map-inset-left,0px))] flex-wrap items-center gap-0.5 rounded-input border border-border/70 bg-card/95 p-1 text-meta"
    >
      <button
        type="button"
        class="tool"
        :aria-label="t('activities.map3d.mode3d')"
        :title="t('activities.map3d.mode3d')"
        :aria-pressed="is3D"
        @click="toggle3D"
      >
        <Mountain class="size-4" />
        <span class="hidden sm:inline">{{ t('activities.map3d.mode3d') }}</span>
      </button>

      <button
        v-if="is3D"
        type="button"
        class="tool tabular-nums"
        :title="t('activities.map3d.exaggeration')"
        @click="cycleExaggeration"
      >
        {{ exaggeration }}×
      </button>

      <!-- Basemap and track-colour pickers collapse into menus to keep the canvas clear. -->
      <DropdownMenu>
        <DropdownMenuTrigger class="tool" :aria-label="t('activities.map3d.basemapLabel')">
          <Layers class="size-4" aria-hidden="true" />
          <span class="hidden sm:inline">{{ t(activeBasemapLabelKey) }}</span>
          <ChevronDown class="hidden size-3.5 text-muted-foreground sm:inline" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            v-for="preset in BASEMAP_PRESETS"
            :key="preset.id"
            :class="basemap === preset.id && 'bg-muted text-primary'"
            @select="setBasemap(preset.id)"
          >
            {{ t(preset.labelKey) }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu v-if="supportedColorModes.length > 1">
        <DropdownMenuTrigger class="tool" :aria-label="t('activities.map3d.colorBy')">
          <Palette class="hidden size-4 sm:inline" aria-hidden="true" />
          {{ t(COLOR_MODE_LABELS[colorMode]) }}
          <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            v-for="mode in supportedColorModes"
            :key="mode"
            :class="colorMode === mode && 'bg-muted text-primary'"
            @select="colorMode = mode"
          >
            {{ t(COLOR_MODE_LABELS[mode]) }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <!-- Recenter button (kept in top-left toolbar so top-right NavigationControl stays clear) -->
      <button
        type="button"
        class="tool"
        :aria-label="t('activities.map.recenter')"
        :title="t('activities.map.recenter')"
        @click="recenter"
      >
        <LocateFixed class="size-4" />
      </button>
    </div>

    <div
      ref="dockEl"
      class="pointer-events-none absolute inset-x-3 bottom-[calc(var(--map-inset-bottom,0px)+0.75rem)] z-20 flex flex-col items-center gap-2"
    >
      <div
        v-if="interactive && showHud && !replay"
        class="flex max-w-full flex-wrap justify-center gap-x-3 rounded-input border border-border/60 bg-card/95 px-2.5 py-1 text-meta tabular-nums lg:hidden"
      >
        <span v-for="stat in pointMetrics" :key="stat.label" class="whitespace-nowrap">
          <span class="sr-only">{{ stat.label }}</span>
          {{ formatMetric(stat.metric) }}
        </span>
      </div>
      <div
        v-if="elevation && interactive"
        class="flex items-center gap-2 rounded-input border border-border/60 bg-card/95 px-2.5 py-1 text-hint tabular-nums"
      >
        {{ formatMetric(formatElevation(elevation.min, units)) }}
        <span class="h-1.5 w-24 rounded-full elevation-key"></span>
        {{ formatMetric(formatElevation(elevation.max, units)) }}
      </div>
      <div
        v-else-if="coloredTrack.legend.stops.length > 0 && interactive"
        class="flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-input border border-border/60 bg-card/95 px-2 py-1 text-hint text-foreground"
      >
        <span
          v-for="(stop, i) in coloredTrack.legend.stops"
          :key="i"
          class="inline-flex items-center gap-1"
        >
          <span class="size-2 rounded-full" :style="{ backgroundColor: stop.color }" />
          <span class="tabular-nums">{{ stop.label }}</span>
        </span>
      </div>

      <div
        v-if="replay && interactive && trackPoints.length > 1"
        class="pointer-events-auto flex w-full max-w-2xl flex-col gap-2 rounded-card border border-border/60 bg-card/95 p-2.5"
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
        <div class="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            class="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90"
            :aria-label="isPlaying ? t('activities.map3d.pause') : t('activities.map3d.play')"
            @click="togglePlay"
          >
            <Pause v-if="isPlaying" class="size-4" />
            <Play v-else class="size-4 translate-x-0.5" />
          </button>

          <button
            type="button"
            class="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            :aria-label="t('activities.map3d.reset')"
            :title="t('activities.map3d.reset')"
            @click="resetPlayback"
          >
            <RotateCcw class="size-4" />
          </button>

          <input
            type="range"
            min="0"
            :max="Math.max(1, trackPoints.length - 1)"
            step="1"
            :value="currentIndex"
            :aria-label="t('activities.map3d.progress')"
            class="range-slim h-8 min-w-0 flex-1 cursor-pointer touch-none"
            :aria-valuetext="pointMetrics[0] ? formatMetric(pointMetrics[0].metric) : undefined"
            @pointerdown="beginScrub"
            @pointerup="endScrub"
            @pointercancel="endScrub"
            @lostpointercapture="endScrub"
            @keydown="beginScrub"
            @keyup="endScrub"
            @blur="endScrub"
            :style="{
              '--range-pct': `${(currentIndex / Math.max(1, trackPoints.length - 1)) * 100}%`,
            }"
            @input="onScrub"
          />

          <button
            type="button"
            class="tool shrink-0 text-meta tabular-nums"
            :title="t('activities.map3d.speed')"
            @click="cycleSpeed"
          >
            {{ playbackSpeed }}×
          </button>

          <button
            type="button"
            class="tool shrink-0 text-meta tabular-nums"
            :title="t('activities.map3d.camera')"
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

<style scoped>
@reference "../../../assets/main.css";
.elevation-key {
  background: linear-gradient(to right, rgb(10 191 201), rgb(112 255 161) 52%, rgb(255 209 84));
}
.tool {
  @apply inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md px-1.5 text-foreground transition-colors hover:bg-muted sm:px-2;
}
.tool[aria-pressed='true'] {
  @apply bg-primary/10 text-primary;
}
</style>
