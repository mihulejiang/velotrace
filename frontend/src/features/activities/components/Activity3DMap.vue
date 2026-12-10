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
import type { Units } from '@/features/activities/utils/format'
import type { AlignedTrackPoint, TrackColorMode } from '@/features/activities/utils/trackTelemetry'

import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { themeColor } from '@/lib/themeColor'
import {
  applyTerrain,
  BASEMAP_PRESETS,
  buildMapLibreStyle,
  coordinateBounds,
  collapseCompactAttribution,
  cooperativeGestureLocale,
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
    /** Track index range selected on the profile; highlighted and framed on the map. */
    highlightRange?: readonly [number, number] | null
  }>(),
  {
    telemetry: () => [],
    activeIndex: null,
    units: 'metric',
    interactive: true,
    highlightRange: null,
  },
)

const emit = defineEmits<{
  'update:activeIndex': [index: number | null]
}>()

const { t } = useI18n()
const { config } = useAppConfig()

const container = ref<HTMLElement | null>(null)
/** Floating overlays, measured so a fit keeps the track clear of them. */
const toolbarEl = ref<HTMLElement | null>(null)
const dockEl = ref<HTMLElement | null>(null)
const is3D = ref(false)
const exaggeration = ref<1 | 1.5 | 2.2>(1.5)
const basemap = ref<BasemapId>('satellite')
const activeBasemapLabelKey = computed(
  () => BASEMAP_PRESETS.find((preset) => preset.id === basemap.value)?.labelKey ?? '',
)
const colorMode = ref<TrackColorMode>('grade')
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
  buildColoredTrackGeoJson(
    trackPoints.value,
    colorMode.value,
    themeColor('--color-brand') || '#1d9e75',
  ),
)

const currentIndex = computed<number>(() => {
  const maxIdx = Math.max(0, trackPoints.value.length - 1)
  if (isPlaying.value) {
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

const totalDistanceDisplay = computed(() => {
  const last = trackPoints.value[trackPoints.value.length - 1]
  if (!last || last.distanceM <= 0) return null
  return props.units === 'imperial'
    ? `${(last.distanceM / 1609.34).toFixed(1)} mi`
    : `${(last.distanceM / 1000).toFixed(1)} km`
})

const currentDistanceDisplay = computed(() => {
  const pt = currentPoint.value
  if (!pt || pt.distanceM <= 0) return '0.0'
  return props.units === 'imperial'
    ? `${(pt.distanceM / 1609.34).toFixed(2)} mi`
    : `${(pt.distanceM / 1000).toFixed(2)} km`
})

const showHud = computed(
  () =>
    trackPoints.value.length > 1 &&
    (isPlaying.value || playProgress.value > 0 || props.activeIndex !== null),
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
  const range = props.highlightRange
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

/** Fits the map to the selected stretch when there is one, otherwise to the whole track. */
function fitTrack(): void {
  const bounds = trackBounds(props.highlightRange)
  if (!map || !bounds) return
  map.fitBounds(bounds, {
    padding: trackPadding(),
    pitch: is3D.value ? 56 : 0,
    bearing: is3D.value ? -18 : 0,
    duration: 750,
  })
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
  const cursorGeo: GeoJSON.FeatureCollection<GeoJSON.Point> = showHud.value
    ? buildCursorGeoJson(currentIndex.value)
    : { type: 'FeatureCollection', features: [] }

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
    cursorSource.setData(cursorGeo)
  } else {
    map.addSource('playback-cursor', { type: 'geojson', data: cursorGeo })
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

  if (map.getLayer('route-line')) {
    map.setPaintProperty('route-line', 'line-opacity', isPlaying.value ? 0.38 : 0.95)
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
  const cursorSource = map.getSource('playback-cursor') as GeoJSONSource | undefined
  cursorSource?.setData(
    showHud.value
      ? buildCursorGeoJson(isPlaying.value ? playProgress.value : currentIndex.value)
      : { type: 'FeatureCollection', features: [] },
  )
  if (map.getLayer('route-line')) {
    map.setPaintProperty('route-line', 'line-opacity', isPlaying.value ? 0.38 : 0.95)
  }
}

/**
 * Moves the camera during playback according to `cameraMode`, along the smoothed camera path at the
 * fractional playback position, so it glides between samples and holds still through small bends.
 */
function updateCamera(progress: number, dtSec: number): void {
  if (!map) return
  if (cameraMode.value === 'free') {
    map.setCenterClampedToGround(true)
    return
  }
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

function stopLoop(): void {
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
    isPlaying.value = false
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

function togglePlay(): void {
  if (trackPoints.value.length < 2) return
  if (isPlaying.value) {
    isPlaying.value = false
    stopLoop()
    syncPlaybackOverlay()
    return
  }
  const maxIdx = trackPoints.value.length - 1
  if (playProgress.value >= maxIdx - 0.5) {
    playProgress.value = 0
  }
  playClock = clockAtIndex(playProgress.value)
  const start = playbackCamera(playProgress.value)
  if (start) {
    smoothedBearing = start.bearing
    if (cameraMode.value === 'fly' && map) {
      map.easeTo({
        center: [start.lng, start.lat],
        zoom: Math.max(map.getZoom(), 14.2),
        pitch: is3D.value ? 62 : 0,
        bearing: start.bearing,
        duration: 450,
      })
    }
  }
  isPlaying.value = true
  lastFrameTs = 0
  rafId = requestAnimationFrame(stepAnimation)
}

function resetPlayback(): void {
  isPlaying.value = false
  stopLoop()
  playProgress.value = 0
  playClock = 0
  emit('update:activeIndex', null)
  syncPlaybackOverlay()
  fitTrack()
}

function onScrub(event: Event): void {
  const val = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(val)) return
  playProgress.value = val
  playClock = clockAtIndex(val)
  const idx = Math.round(val)
  emit('update:activeIndex', idx)
  syncPlaybackOverlay()
  const pt = trackPoints.value[idx]
  if (pt && cameraMode.value !== 'free' && map) {
    map.easeTo({ center: [pt.lng, pt.lat], duration: 150 })
  }
}

function toggle3D(): void {
  invalidateProjectedCache()
  is3D.value = !is3D.value
  // Before the style loads, the `style.load` handler applies the new state.
  if (!map || !styleReady) return
  applyTerrain(map, is3D.value, exaggeration.value)
  map.easeTo(is3D.value ? { pitch: 58, duration: 500 } : { pitch: 0, bearing: 0, duration: 500 })
}

function cycleExaggeration(): void {
  invalidateProjectedCache()
  const idx = EXAGGERATION_OPTIONS.indexOf(exaggeration.value)
  exaggeration.value = EXAGGERATION_OPTIONS[(idx + 1) % EXAGGERATION_OPTIONS.length]!
  if (map && is3D.value && styleReady) {
    applyTerrain(map, true, exaggeration.value)
  }
}

function cycleCameraMode(): void {
  const order: CameraMode[] = ['fly', 'follow', 'free']
  cameraMode.value = order[(order.indexOf(cameraMode.value) + 1) % order.length]!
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
  styleReady = false
  map.setStyle(buildMapLibreStyle(next, is3D.value, exaggeration.value, config.value.map.tileUrl))
}

let hoverFrame: number | null = null
let projectedCache: { x: number; y: number }[] | null = null

function invalidateProjectedCache(): void {
  projectedCache = null
}

async function initMap(): Promise<void> {
  if (map || !container.value || trackPoints.value.length === 0) return
  const maplibregl = await loadMapLibre()
  if (!container.value) return

  styleReady = false
  map = new maplibregl.Map({
    container: container.value,
    style: buildMapLibreStyle(
      basemap.value,
      is3D.value,
      exaggeration.value,
      config.value.map.tileUrl,
    ),
    // Open framed on the track instead of waiting for the `load` event, which
    // only fires after every basemap and DEM tile has arrived.
    bounds: trackBounds() ?? undefined,
    fitBoundsOptions: { padding: trackPadding() },
    interactive: props.interactive,
    // The map sits inside a scrolling page: plain wheel/one-finger gestures scroll the page.
    cooperativeGestures: props.interactive,
    locale: cooperativeGestureLocale(t),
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
    const releaseCamera = (e: { originalEvent?: Event }) => {
      if (isPlaying.value && e.originalEvent && cameraMode.value !== 'free') {
        cameraMode.value = 'free'
      }
    }
    map.on('dragstart', releaseCamera)
    map.on('zoomstart', releaseCamera)
    map.on('rotatestart', releaseCamera)
    map.on('pitchstart', releaseCamera)

    // Invalidate projected route coordinates whenever the camera or viewport moves.
    map.on('move', invalidateProjectedCache)
    map.on('resize', invalidateProjectedCache)

    // Hovering near the route reports the closest track point, so the charts follow the map.
    map.on('mousemove', (e) => {
      if (isPlaying.value || hoverFrame !== null) return
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = null
        if (!map) return
        if (!projectedCache) {
          projectedCache = trackPoints.value.map((p) => {
            const pt = map!.project([p.lng, p.lat])
            return { x: pt.x, y: pt.y }
          })
        }
        const idx = nearestProjectedIndex(projectedCache, e.point.x, e.point.y, 24)
        map.getCanvas().style.cursor = idx === null ? '' : 'crosshair'
        emit('update:activeIndex', idx)
      })
    })
    map.on('mouseout', () => {
      if (hoverFrame !== null) {
        cancelAnimationFrame(hoverFrame)
        hoverFrame = null
      }
      if (map) map.getCanvas().style.cursor = ''
      if (!isPlaying.value) emit('update:activeIndex', null)
    })
  }

  map.on('style.load', () => {
    invalidateProjectedCache()
    styleReady = true
    mapReady.value = true
    if (map) applyTerrain(map, is3D.value, exaggeration.value)
    syncMapLayers()
  })
}

onMounted(() => {
  void initMap()
})

watch(trackPoints, (pts) => {
  invalidateProjectedCache()
  if (pts.length > 0 && !map) {
    void initMap()
  } else if (map && mapReady.value) {
    syncMapLayers()
    fitTrack()
  }
})

watch(
  () => props.highlightRange,
  () => {
    if (map && mapReady.value) {
      syncMapLayers()
      fitTrack()
    }
  },
)

watch(colorMode, () => {
  if (map && mapReady.value) {
    syncMapLayers()
  }
})

watch(
  () => props.activeIndex,
  () => {
    // Hovering the charts or the map only moves the cursor; the playback position stays where
    // playback or the scrubber left it, so no played trail lingers after the pointer leaves.
    if (isPlaying.value) return
    syncPlaybackOverlay()
  },
)

onBeforeUnmount(() => {
  if (hoverFrame !== null) {
    cancelAnimationFrame(hoverFrame)
    hoverFrame = null
  }
  projectedCache = null
  stopLoop()
  styleReady = false
  map?.remove()
  map = null
})
</script>

<template>
  <div class="relative isolate size-full overflow-hidden bg-muted select-none">
    <div ref="container" class="size-full" role="img" :aria-label="t('activities.map.label')" />

    <!-- Top-left toolbar: 2D/3D, exaggeration, basemap, track color metric -->
    <div
      v-if="interactive && trackPoints.length > 0"
      ref="toolbarEl"
      class="absolute top-[calc(var(--map-inset-top,0px)+0.75rem)] left-[calc(var(--map-inset-left,0px)+0.75rem)] z-20 flex max-w-[calc(100%-5rem-var(--map-inset-left,0px))] flex-wrap items-center gap-1.5"
    >
      <button
        type="button"
        class="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors"
        :class="is3D ? 'bg-primary text-primary-foreground shadow-sm' : 'glass text-foreground'"
        @click="toggle3D"
      >
        <Mountain class="size-3.5" />
        <span>{{ is3D ? t('activities.map3d.mode3d') : t('activities.map3d.mode2d') }}</span>
      </button>

      <button
        v-if="is3D"
        type="button"
        class="inline-flex h-8 items-center rounded-full glass px-2.5 text-xs font-medium text-foreground transition-colors"
        :title="t('activities.map3d.exaggeration')"
        @click="cycleExaggeration"
      >
        {{ exaggeration }}×
      </button>

      <!-- Basemap and track-colour pickers collapse into menus to keep the canvas clear. -->
      <DropdownMenu>
        <DropdownMenuTrigger
          class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full glass px-3 text-xs font-medium text-foreground transition-colors focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
          :aria-label="t('activities.map3d.basemapLabel')"
        >
          <Layers class="size-3.5 text-muted-foreground" aria-hidden="true" />
          {{ t(activeBasemapLabelKey) }}
          <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            v-for="preset in BASEMAP_PRESETS"
            :key="preset.id"
            :class="basemap === preset.id && 'text-foreground'"
            @select="setBasemap(preset.id)"
          >
            {{ t(preset.labelKey) }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu v-if="supportedColorModes.length > 1">
        <DropdownMenuTrigger
          class="hidden h-8 cursor-pointer items-center gap-1.5 rounded-full glass px-3 text-xs font-medium text-foreground transition-colors focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 md:inline-flex"
          :aria-label="t('activities.map3d.colorBy')"
        >
          <Palette class="size-3.5 text-muted-foreground" aria-hidden="true" />
          {{ t(COLOR_MODE_LABELS[colorMode]) }}
          <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            v-for="mode in supportedColorModes"
            :key="mode"
            :class="colorMode === mode && 'text-foreground'"
            @select="colorMode = mode"
          >
            {{ t(COLOR_MODE_LABELS[mode]) }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <!-- Recenter button (kept in top-left toolbar so top-right NavigationControl stays clear) -->
      <button
        type="button"
        class="glass flex size-8 items-center justify-center rounded-full text-foreground transition-colors"
        :aria-label="t('activities.map.recenter')"
        :title="t('activities.map.recenter')"
        @click="fitTrack()"
      >
        <LocateFixed class="size-4" />
      </button>
    </div>

    <!-- Color legend (above playback dock) -->
    <div
      v-if="coloredTrack.legend.stops.length > 0 && interactive"
      class="absolute bottom-[calc(var(--map-inset-bottom,0px)+5rem)] left-3 z-20 hidden items-center gap-2 glass rounded-full px-3 py-1 text-[11px] text-foreground sm:inline-flex"
    >
      <span
        v-for="stop in coloredTrack.legend.stops"
        :key="stop.label"
        class="inline-flex items-center gap-1"
      >
        <span class="size-2 rounded-full" :style="{ backgroundColor: stop.color }" />
        <span class="tabular-nums">{{ stop.label }}</span>
      </span>
    </div>

    <!-- Bottom animation playback dock -->
    <div
      v-if="interactive && trackPoints.length > 1"
      ref="dockEl"
      class="glass absolute inset-x-3 bottom-[calc(var(--map-inset-bottom,0px)+0.75rem)] z-20 flex items-center gap-2 rounded-full py-1.5 ps-1.5 pe-2"
    >
      <button
        type="button"
        class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90"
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
        class="range-slim min-w-0 flex-1 cursor-pointer"
        :style="{
          '--range-pct': `${(currentIndex / Math.max(1, trackPoints.length - 1)) * 100}%`,
        }"
        @input="onScrub"
      />

      <span class="hidden text-xs tabular-nums text-muted-foreground sm:inline">
        {{ currentDistanceDisplay }}
        <template v-if="totalDistanceDisplay"> / {{ totalDistanceDisplay }}</template>
      </span>

      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center rounded-full bg-foreground/[0.08] px-2.5 text-xs font-medium tabular-nums text-foreground hover:bg-foreground/15"
        :title="t('activities.map3d.speed')"
        @click="cycleSpeed"
      >
        {{ playbackSpeed }}×
      </button>

      <button
        type="button"
        class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-foreground/[0.08] px-2.5 text-xs font-medium text-foreground hover:bg-foreground/15"
        :title="t('activities.map3d.camera')"
        @click="cycleCameraMode"
      >
        <Video v-if="cameraMode === 'fly'" class="size-3.5 text-primary" />
        <Compass v-else class="size-3.5" />
        <span class="hidden sm:inline">{{ t(`activities.map3d.cameraMode.${cameraMode}`) }}</span>
      </button>
    </div>
  </div>
</template>
