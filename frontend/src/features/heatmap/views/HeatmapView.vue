<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, toRaw, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { formatDateSpan } from '@/utils/datetime'
import {
  ChevronDown,
  ChevronUp,
  CalendarDays,
  Flame,
  Gauge,
  Images,
  LocateFixed,
  Maximize2,
  Minimize2,
  Mountain,
  Play,
  PanelRightClose,
  PanelRightOpen,
  Route,
  Earth,
  X,
  Check,
  Layers3,
  ArrowUpRight,
} from '@lucide/vue'
import { AnimatePresence, motion } from 'motion-v'
import type {
  ErrorEvent as MapErrorEvent,
  ExpressionSpecification,
  GeoJSONSource,
  NavigationControl,
  Map as MapLibreMap,
  MapMouseEvent,
  Tile,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

import { splitTrackLines } from '@/features/activities/utils/trackTelemetry'
import type { ActivityType } from '@/features/activities/types'
import type { HeatmapFilters, HeatmapTrack } from '../types'

import { Button } from '@/components/ui/button'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Segmented } from '@/components/ui/segmented'
import TypePicker from '@/components/ui/select/TypePicker.vue'
import { Skeleton } from '@/components/ui/skeleton'
import { buildStaticMap } from '@/features/activities/utils/staticMap'
import { useTheme } from '@/composables/useTheme'
import { useToasts } from '@/composables/useToasts'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { getStorageItem, setStorageItem } from '@/lib/storage'
import { registerBackHandler } from '@/lib/nativeBack'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import { useUserActivityTypesQuery } from '@/features/activities/composables/useActivities'
import {
  presentActivityType,
  sortActivityTypesByLabel,
} from '@/features/activities/utils/activityType'
import {
  applyTerrain,
  BASEMAP_PRESETS,
  collapseCompactAttribution,
  coordinateBounds,
  loadMapLibre,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import {
  formatSummaryDistance,
  formatSummaryDuration,
  formatSummaryElevation,
} from '@/features/summary/utils/summaryFormat'
import { useQueryClient } from '@tanstack/vue-query'
import HeatmapGallery from '../components/HeatmapGallery.vue'
import PhotoImportDialog from '../components/PhotoImportDialog.vue'
import PhotoLightbox from '../components/PhotoLightbox.vue'
import HeatmapLegend from '../components/HeatmapLegend.vue'
import HeatmapTimeline from '../components/HeatmapTimeline.vue'
import {
  useExplorerQuery,
  useFootprintPhotosQuery,
  useHeatmapQuery,
} from '../composables/useHeatmapQuery'
import { usePhotoGallery } from '../composables/usePhotoGallery'
import { squareToGeoJson, tileBounds, tilesToGeoJson } from '../utils/explorerTiles'
import { overlayTemplate } from '../utils/overlayTiles'
import { HeatRibbon } from '../utils/heatRibbon'
import { RideElevation } from '@/utils/rideRibbon/elevation'
import { replayTrailFraction } from '@/utils/rideRibbon/ribbon'
import { useHeatElevation } from '../composables/useHeatElevation'
import { project, type Scene, type Vertex } from '@/utils/rideRibbon/geometry'
import {
  frameRides,
  primaryRegion,
  nearestSample,
  reconcileRide,
  rideDate,
  rideDay,
  tracksUntil,
  replayCursor,
  trackTime,
  sheetStop,
} from '../utils/mapSelection'
import HeatmapProfile from '../components/HeatmapProfile.vue'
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
import {
  STREET_SOURCE,
  byZoom,
  communityActive,
  earthZoom,
  heatmapStyle,
  rideZoom,
  themeLayers,
} from '../utils/globe'
import HeatmapLayers from '../components/HeatmapLayers.vue'
import { deleteFootprintPhoto } from '../services/footprintPhotos'
import type { FootprintPhoto } from '../types'
import { PHOTO_CLUSTER_MAX_ZOOM, PhotoMarkerLayer, photosToGeoJson } from '../utils/photoMarkers'
import { resolveHeatmapRange, type HeatmapDatePreset } from '../utils/dateRange'
import {
  heatmapStateFromQuery,
  heatmapStateToQuery,
  type HeatmapPanelView,
  type HeatmapRenderMode,
} from '../utils/heatmapQuery'
import { useRouteQueryReplacement } from '@/composables/useRouteQuery'
import {
  rememberRideView,
  returnedRideView,
  useRideViews,
  type MapOverview,
} from '@/utils/rideMapView'

type RenderMode = HeatmapRenderMode

const { t, locale } = useI18n()
const toasts = useToasts()
const { unitLabel, formatMetric, duration } = useUnitFormat()
const { data: currentUser } = useCurrentUser()
const { config } = useAppConfig()

const units = computed(() => currentUser.value?.units ?? 'metric')

// Filters, drawing mode and basemap start from the URL and are written back to it, so a view can be
// shared, bookmarked or returned to with the browser's back button.
const initial = heatmapStateFromQuery(
  useRoute().query,
  BASEMAP_PRESETS.map((p) => p.id),
)
const departure = returnedRideView()
const returned = departure?.rideId === initial.ride ? departure : null
const controls = returned?.controls
const views = useRideViews()
let overview = controls?.overview
let restoring = false
let manuallyPositioned = false
let regionId: string | undefined
const typeFilter = ref<ActivityType | ''>(initial.type as ActivityType | '')
const datePreset = ref<HeatmapDatePreset>(initial.range)
const customStart = ref(initial.from)
const customEnd = ref(initial.to)

const renderMode = ref<RenderMode>(initial.mode)
const selectedTrackId = ref<string | null>(initial.ride || null)
const elevationMode = computed(() => renderMode.value === 'elevation')
const ribbonMode = computed(() => elevationMode.value || renderMode.value === 'lines3d')
const globeView = ref(initial.globe)
const basemap = ref<BasemapId>(initial.basemap as BasemapId)
/** Side panel: the rides (totals, display, list) or the photo gallery. */
const panelView = ref<HeatmapPanelView>(initial.view)
const inGallery = computed(() => panelView.value === 'gallery')

useRouteQueryReplacement(
  computed(() =>
    heatmapStateToQuery({
      // VeloTrace is cycling-only: the backend already scopes to rides, so no sport family is sent.
      sport: '',
      type: typeFilter.value,
      range: datePreset.value,
      from: customStart.value,
      to: customEnd.value,
      mode: renderMode.value,
      globe: globeView.value,
      basemap: basemap.value,
      view: panelView.value,
      ride: selectedTrackId.value ?? '',
    }),
  ),
)
const is3D = ref(returned?.view.terrain ?? false)
let terrainActive = false
// The tile address stays out of shared route state and ride history.
const overlayId = 'community-heatmap'
const presetPath = window.env?.COMMUNITY_HEATMAP_PATH
// Same origin, or a tile server on this machine (desktop app): a preset never sends ride areas to a remote host.
const presetTemplate = typeof presetPath === 'string' ? overlayTemplate(presetPath) : null
const presetUrl =
  presetTemplate &&
  (presetTemplate.startsWith(location.origin + '/') ||
    ['localhost', '127.0.0.1', '[::1]'].includes(new URL(presetTemplate).hostname))
    ? presetTemplate
    : ''
const overlayUrl = ref(presetUrl && getStorageItem(overlayId) === true ? presetUrl : '')
const overlayOpacity = ref(0.6)
const overlayStatus = ref<'loading' | 'empty' | 'error' | null>(null)
const dotOpacity = ref(controls?.dotOpacity ?? 0.5)
const heatOpacity = ref(controls?.heatOpacity ?? 0.6)
const layerOpacity = computed({
  get: () => (renderMode.value === 'lines3d' ? heatOpacity.value : dotOpacity.value),
  set: (value) => {
    if (renderMode.value === 'lines3d') heatOpacity.value = value
    else dotOpacity.value = value
  },
})
const heatRadius = ref(controls?.heatRadius ?? 1)
const heatHeight = ref(controls?.heatHeight ?? 1)
const relief = ref(returned?.view.relief ?? 3)
const ribbonHeight = computed({
  get: () => (elevationMode.value ? relief.value : heatHeight.value),
  set: (factor) => {
    if (elevationMode.value) relief.value = factor
    else heatHeight.value = factor
  },
})

const DESKTOP_QUERY = '(min-width: 1024px)'
const isDesktop = ref(typeof window !== 'undefined' && window.matchMedia(DESKTOP_QUERY).matches)
const panelOpen = ref(controls?.panelOpen ?? true)
const panelOverMap = computed(() => isDesktop.value && panelOpen.value)
let desktopMedia: MediaQueryList | null = null
const container = ref<HTMLElement | null>(null)
const navigationHost = ref<HTMLElement>()
let navigation: NavigationControl | undefined
// Either the style or the tracks can load first. A restored camera needs neither fit.
let needsFit = !returned
let firstFit = true
let displayedTheme: BasemapId | null = null
let mapTileUrl: string | undefined
const layersFor = (id: BasemapId) => themeLayers(id, mapTileUrl)
let switchingTheme = false

let map: MapLibreMap | null = null
let styleReady = false

const typesQuery = useUserActivityTypesQuery()
const typeOptions = computed(() =>
  sortActivityTypesByLabel(typesQuery.data.value ?? [], t, locale.value),
)

const resolvedRange = computed(() =>
  resolveHeatmapRange(datePreset.value, customStart.value, customEnd.value),
)

const filters = computed<HeatmapFilters>(() => ({
  startDate: resolvedRange.value.startDate,
  endDate: resolvedRange.value.endDate,
  activityType: typeFilter.value || null,
  sport: '',
}))

const heatmapQuery = useHeatmapQuery(filters)
const data = computed(() => heatmapQuery.data.value ?? null)
// Query results are replaced as a unit. Keep bulk coordinate iteration off deep Vue proxies.
const tracks = computed<HeatmapTrack[]>(() => toRaw(data.value?.tracks) ?? [])
// The sidebar consumes existing geometry and does not request one map per row.
const previews = computed(
  () =>
    new Map(
      tracks.value.map((track) => {
        const step = Math.max(1, Math.ceil(track.points.length / 120))
        const points: [number, number][] = []
        const starts = new Set<number>()
        for (const part of splitTrackLines(track.points, track.breaks)) {
          starts.add(points.length)
          for (let i = 0; i < part.length - 1; i += step) points.push(part[i]!)
          points.push(part[part.length - 1]!)
        }
        const layout = buildStaticMap(points, {
          width: 40,
          height: 40,
          fit: { left: 4, top: 4, right: 36, bottom: 36 },
          tileTemplate: '',
        })
        return [
          track.id,
          layout
            ? layout.path
                .map(([x, y], i) => (starts.has(i) ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1))
                .join('')
            : '',
        ]
      }),
    ),
)
const selectedTrack = computed(
  () => tracks.value.find((tr) => tr.id === selectedTrackId.value) ?? null,
)

const selectedDay = computed(() => (selectedTrack.value ? rideDay(selectedTrack.value) : null))

// A single list handles both ambiguous map hits and choosing a ride for elevation.
const chooser = shallowRef<{ elevation: boolean; ids?: Set<string> } | null>(null)
const listedTracks = computed(() => {
  const ids = chooser.value?.ids
  return ids ? tracks.value.filter((track) => ids.has(track.id)) : tracks.value
})
function chooseRide(elevation: boolean, ids?: Set<string>) {
  pauseReplay()
  panelView.value = 'tracks'
  chooser.value = { elevation, ids }
  if (!isDesktop.value) sheetIndex.value = sideSheet.value ? 2 : 1
}
function dismissChooser() {
  previewTrack(null)
  chooser.value = null
  if (!isDesktop.value) sheetIndex.value = 0
}

const summaryDurationText = computed(() => {
  const sec = data.value?.totalDuration ?? 0
  const { hours, minutes } = formatSummaryDuration(sec)
  return duration(hours, minutes)
})

const DATE_CHIPS: ReadonlyArray<{ value: HeatmapDatePreset; labelKey: string }> = [
  { value: 'all', labelKey: 'activities.heatmap.rangeAll' },
  { value: 'year', labelKey: 'activities.heatmap.rangeYear' },
  { value: '90d', labelKey: 'activities.heatmap.range90d' },
  { value: '30d', labelKey: 'activities.heatmap.range30d' },
  { value: 'custom', labelKey: 'activities.heatmap.rangeCustom' },
]

const footprintMode = ref<'points' | 'lines'>(
  controls?.footprintMode ?? (initial.mode === 'points' ? 'points' : 'lines'),
)
const mainMode = computed({
  get: () =>
    chooser.value?.elevation ? 'elevation' : ribbonMode.value ? renderMode.value : 'lines',
  set: (mode: RenderMode) => {
    if (mode === 'elevation' && !selectedTrack.value && tracks.value.length > 1) {
      chooseRide(true, chooser.value?.ids)
      return
    }
    if (chooser.value) dismissChooser()
    if (mode === 'elevation' && !overview) overview = captureOverview()
    renderMode.value = mode === 'lines' ? footprintMode.value : mode
  },
})
const renderModeOptions = computed(() => [
  { value: 'lines' as const, label: t('activities.heatmap.footprints'), icon: Route },
  { value: 'lines3d' as const, label: t('activities.heatmap.mode3dLines'), icon: Layers3 },
  { value: 'elevation' as const, label: t('activities.map3d.color.elevation'), icon: Mountain },
])
const panelViewOptions = computed(() => [
  { value: 'tracks' as const, label: t('activities.heatmap.view.tracks'), icon: Route },
  { value: 'gallery' as const, label: t('activities.heatmap.view.gallery'), icon: Images },
])
const dateOptions = computed(() =>
  DATE_CHIPS.map((c) => ({ value: c.value, label: t(c.labelKey) })),
)
const dateOpen = ref(false)
const immersive = ref(controls?.immersive ?? false)
const stage = ref<HTMLElement>()
const stageHeight = ref(0)
const stageWidth = ref(0)
// A short landscape viewport leaves no usable map above a full-width timeline.
const sideSheet = computed(
  () =>
    !isDesktop.value &&
    stageHeight.value <= 560 &&
    stageWidth.value >= 540 &&
    stageWidth.value > stageHeight.value,
)
const sideWidth = computed(() =>
  sideSheet.value ? Math.min(288, Math.max(236, Math.round(stageWidth.value * 0.4))) : 0,
)
const compactProfile = computed(() => sideSheet.value && elevationMode.value)
function measureStage() {
  if (!stage.value) return
  if (desktopMedia) isDesktop.value = desktopMedia.matches
  stageHeight.value = stage.value.clientHeight
  stageWidth.value = stage.value.clientWidth
  map?.resize()
}
const sheetIndex = ref(controls?.sheetIndex ?? 0)
const sheetOpen = computed(() => sheetIndex.value > 0)
const peekHeight = computed(() => {
  if (inGallery.value) return 120
  if (selectedTrackId.value) return 204
  if (!timelineVisible.value) return 120
  return replayRides.value.length === 1 ? 188 : 204
})
const stops = computed(() => {
  const room = Math.max(peekHeight.value, stageHeight.value - 158)
  return [peekHeight.value, Math.max(peekHeight.value, Math.round(room * 0.57)), room]
})
const dragHeight = ref<number | null>(null)
const sheetHeight = computed(() => dragHeight.value ?? stops.value[sheetIndex.value]!)
let pan: { y: number; time: number; height: number; velocity: number; moved: boolean } | null = null
function beginSheet(e: PointerEvent) {
  if (!e.isPrimary || sideSheet.value) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  pan = { y: e.clientY, time: e.timeStamp, height: sheetHeight.value, velocity: 0, moved: false }
}
function moveSheet(e: PointerEvent) {
  if (!pan) return
  const dy = pan.y - e.clientY
  if (!pan.moved && Math.abs(dy) < 4) return
  pan.moved = true
  const elapsed = e.timeStamp - pan.time
  if (elapsed > 0) pan.velocity = dy / elapsed
  pan.height = Math.max(stops.value[0]!, Math.min(stops.value[2]!, pan.height + dy))
  pan.y = e.clientY
  pan.time = e.timeStamp
  dragHeight.value = pan.height
}
function finishSheet(e: PointerEvent) {
  if (pan?.moved) {
    sheetIndex.value = sheetStop(
      pan.height,
      e.timeStamp - pan.time < 100 ? pan.velocity : 0,
      stops.value,
    )
  }
  dragHeight.value = null
}
function cancelSheet() {
  pan = null
  dragHeight.value = null
}
function toggleSheet(e: MouseEvent) {
  if (!pan?.moved || e.detail === 0) sheetIndex.value = sheetOpen.value ? 0 : 2
  pan = null
}
let unregisterSheetBack: (() => void) | null = null
watch(
  () => !isDesktop.value && sheetOpen.value,
  (active) => {
    unregisterSheetBack?.()
    unregisterSheetBack = active
      ? registerBackHandler(() => {
          dismissChooser()
          return true
        })
      : null
  },
  { immediate: true },
)
function escapeMap(e: KeyboardEvent) {
  if (e.key === 'Escape' && !e.defaultPrevented && lightboxIndex.value === null) {
    if (chooser.value) dismissChooser()
    else if (immersive.value) immersive.value = false
    else if (activeCard.value) clearSelection()
    else if (sheetOpen.value) sheetIndex.value = 0
  }
}
function chooseDate(value: HeatmapDatePreset) {
  datePreset.value = value
  if (value !== 'custom') dateOpen.value = false
}
/** Label of the active date range, shown on the phone range picker. */
const rangeLabel = computed(() => {
  const { startDate, endDate } = resolvedRange.value
  if (
    datePreset.value === 'custom' &&
    startDate &&
    endDate &&
    startDate <= endDate &&
    Number.isFinite(Date.parse(startDate)) &&
    Number.isFinite(Date.parse(endDate))
  ) {
    if (stageWidth.value < 380 && startDate !== endDate) {
      const short = new Intl.DateTimeFormat(locale.value, {
        month: 'numeric',
        day: 'numeric',
        timeZone: 'UTC',
      })
      return short.format(new Date(startDate)) + '–\n' + short.format(new Date(endDate))
    }
    return formatDateSpan(startDate, endDate, locale.value, 'numeric')
  }
  return dateOptions.value.find((option) => option.value === datePreset.value)?.label ?? ''
})
function buildLineGeoJson(): GeoJSON.FeatureCollection<
  GeoJSON.LineString,
  { id: string; name: string; order: number }
> {
  return {
    type: 'FeatureCollection',
    features:
      renderMode.value === 'lines3d'
        ? []
        : tracks.value.flatMap((tr) =>
            splitTrackLines(tr.points, tr.breaks).map((coordinates) => ({
              type: 'Feature',
              properties: { id: tr.id, name: tr.name, order: orderOf(tr) },
              geometry: { type: 'LineString', coordinates },
            })),
          ),
  }
}

function buildPointsGeoJson(): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = []
  for (const tr of tracks.value) {
    const order = orderOf(tr)
    for (const coord of tr.points) {
      features.push({
        type: 'Feature',
        properties: { order },
        geometry: { type: 'Point', coordinates: coord },
      })
    }
  }
  return { type: 'FeatureCollection', features }
}

/** Keeps fitted tracks clear of the floating toolbar and, on desktop, the side panel. */
function tracksPadding(): { top: number; bottom: number; left: number; right: number } {
  if (sideSheet.value) {
    return {
      top: 104,
      left: 24,
      right: sideWidth.value + 24,
      bottom: Math.min(elevationMode.value ? 178 : 146, stageHeight.value * 0.56),
    }
  }
  return {
    // Phones: clear the status bar and title, the tool strip on the right, and the bottom nav
    // with the collapsed sheet (totals + timeline) above it.
    top: isDesktop.value ? 90 : 104,
    bottom: isDesktop.value
      ? elevationMode.value
        ? 164
        : 118
      : Math.min(
          peekHeight.value + (elevationMode.value ? 225 : 134),
          stageHeight.value * (elevationMode.value ? 0.55 : 0.51),
        ),
    left: isDesktop.value ? 62 : 44,
    right: panelOverMap.value ? 360 : isDesktop.value ? 56 : 60,
  }
}

function tracksBounds(
  targetTracks: readonly HeatmapTrack[],
): [[number, number], [number, number]] | null {
  return coordinateBounds(targetTracks.flatMap((tr) => coordinateBounds(tr.points) ?? []))
}

let autoBounds: ReturnType<typeof tracksBounds> = null
function fitAllTracks(
  targetTracks: readonly HeatmapTrack[] = tracks.value,
  immediate = false,
): void {
  const bounds = tracksBounds(targetTracks)
  if (!map || !bounds) return
  globeView.value = false
  autoBounds = bounds
  const frame = rideFrame(bounds, tilted() ? 52 : 0)
  if (immediate) frame.duration = 0
  map.fitBounds(bounds, frame)
}

function globePadding() {
  const padding = tracksPadding()
  // In landscape the legend sits beside the globe, leaving the bottom centre free.
  if (sideSheet.value && !elevationMode.value) padding.bottom = 110
  return padding
}

function mapRoom({ top, bottom, left, right } = tracksPadding()) {
  return { width: stageWidth.value - left - right, height: stageHeight.value - top - bottom }
}

function rideFrame(bounds: NonNullable<ReturnType<typeof tracksBounds>>, pitch: number) {
  const frame = frameRides(tracksPadding(), pitch)
  frame.maxZoom = rideZoom(bounds, mapRoom(), stageHeight.value, pitch)
  return frame
}

function worldZoom(lat: number) {
  const room = mapRoom(globePadding())
  return earthZoom(stageHeight.value, Math.min(room.width, room.height), lat)
}

function showGlobe(duration: number, keepCenter = false) {
  if (!map) return
  autoBounds = null
  regionId = undefined
  globeView.value = true
  const bounds = keepCenter ? null : tracksBounds(tracks.value)
  const center: [number, number] = bounds
    ? [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2]
    : map.getCenter().toArray()
  map.easeTo({
    center,
    zoom: worldZoom(center[1]),
    pitch: 0,
    bearing: 0,
    padding: globePadding(),
    duration,
  })
}

function recenter() {
  regionId = undefined
  manuallyPositioned = false
  views.lastOverview = null
  fitAllTracks(activeCard.value && selectedTrack.value ? [selectedTrack.value] : tracks.value)
}

/** Terrain and the 3D traces both look at the map at an angle. */
function tilted(): boolean {
  return is3D.value || ribbonMode.value
}

function cameraSnapshot() {
  if (!map || !container.value) return
  const { top = 0, right = 0, bottom = 0, left = 0 } = map.getPadding()
  return {
    camera: {
      center: map.getCenter().toArray(),
      zoom: map.getZoom(),
      pitch: map.getPitch(),
      bearing: map.getBearing(),
    },
    padding: { top, right, bottom, left },
    width: container.value.clientWidth,
    height: container.value.clientHeight,
  }
}
function captureOverview(): MapOverview | undefined {
  const snapshot = cameraSnapshot()
  if (!snapshot || renderMode.value === 'elevation') return
  return {
    ...snapshot,
    mode: renderMode.value,
    regionId,
    globe: globeView.value,
    terrain: is3D.value,
    panelOpen: panelOpen.value,
  }
}
function restoreOverview(view: MapOverview, immediate = false) {
  if (!map || !container.value) return
  autoBounds = null
  globeView.value = view.globe
  is3D.value = view.terrain
  regionId = view.regionId
  const sameSize =
    view.width === container.value.clientWidth &&
    view.height === container.value.clientHeight &&
    view.panelOpen === panelOpen.value
  const target = { ...view.camera, padding: sameSize ? view.padding : tracksPadding() }
  if (immediate) map.jumpTo(target)
  else map.easeTo({ ...target, duration: 480 })
}
function focusTrack(tr: HeatmapTrack, fit = true): void {
  if (!selectedTrackId.value && !overview) overview = captureOverview()
  const enterElevation = chooser.value?.elevation && !elevationMode.value
  chooser.value = null
  previewTrack(null)
  stopReplay()
  if (replayIndex.value !== null && orderOf(tr) > replayIndex.value) replayIndex.value = null
  panelView.value = 'tracks'
  sheetIndex.value = 0
  selectedTrackId.value = tr.id
  if (enterElevation) renderMode.value = 'elevation'
  else if (fit) fitAllTracks([tr])
}

/** Rides drawn on top: the selected ride, or in the gallery the selected group's rides. */
const previewId = ref<string | null>(null)
let previewTimer: ReturnType<typeof setTimeout> | undefined
let pendingId: string | null = null
function previewTrack(id: string | null) {
  if (pendingId === id) return
  pendingId = id
  clearTimeout(previewTimer)
  if (id === null || replaying.value || inGallery.value || elevationMode.value)
    previewId.value = null
  else
    previewTimer = setTimeout(() => {
      previewId.value = id
    }, 75)
}
watch(previewId, () => {
  if (renderMode.value === 'lines3d') syncHeatTracesLayer()
  else syncSelectedLayer()
})
const highlightedTracks = computed<HeatmapTrack[]>(() => {
  if (
    previewId.value &&
    !inGallery.value &&
    !elevationMode.value &&
    (!currentRide.value || chooser.value)
  ) {
    const preview = visibleTracks.value.find((tr) => tr.id === previewId.value)
    if (preview) return [preview]
  }
  if (!inGallery.value)
    return selectedTrack.value &&
      (replayIndex.value === null || orderOf(selectedTrack.value) <= replayIndex.value)
      ? [selectedTrack.value]
      : []
  const group = gallery.selectedGroup.value
  if (!group) return []
  const ids = new Set(group.activityIds)
  return tracks.value.filter((tr) => ids.has(tr.id))
})

function syncSelectedLayer(): void {
  if (!map || !styleReady) return
  const src = map.getSource('heatmap-selected') as GeoJSONSource | undefined
  const geo: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
    type: 'FeatureCollection',
    features: (renderMode.value === 'lines3d' || (elevationMode.value && elevation.data.value)
      ? []
      : playingRide.value
        ? [playingRide.value]
        : highlightedTracks.value
    ).flatMap((tr) =>
      splitTrackLines(tr.points, tr.breaks).map((coordinates, segment) => ({
        type: 'Feature',
        properties: { segment },
        geometry: { type: 'LineString', coordinates },
      })),
    ),
  }
  src?.setData(geo)
  if (map.getLayer('heatmap-selected-line')) {
    if (replayPosition.value) drawReplay()
    else {
      selectReplaySegment(null)
      map.setPaintProperty('heatmap-selected-line', 'line-gradient', undefined)
    }
  }
}

const EMPTY_POINTS_GEOJSON: GeoJSON.FeatureCollection<GeoJSON.Point> = {
  type: 'FeatureCollection',
  features: [],
}
let pointsDataTracks: readonly HeatmapTrack[] | null = null

function syncPointsLayer(): void {
  if (!map || !styleReady) return
  const ptsSrc = map.getSource('heatmap-points') as GeoJSONSource | undefined
  const wantsPoints = renderMode.value === 'points'
  if (!ptsSrc) {
    const initial = wantsPoints ? buildPointsGeoJson() : EMPTY_POINTS_GEOJSON
    pointsDataTracks = wantsPoints ? tracks.value : null
    map.addSource('heatmap-points', { type: 'geojson', data: initial })
    // Every recorded GPS sample is one translucent dot in the brand colour: where
    // the same road was ridden again, the dots simply pile up and read denser.
    map.addLayer({
      id: 'footprint-dots',
      type: 'circle',
      source: 'heatmap-points',
      paint: {
        'circle-pitch-alignment': 'map',
      },
    })
    return
  }
  if (!wantsPoints) {
    if (pointsDataTracks !== null) {
      ptsSrc.setData(EMPTY_POINTS_GEOJSON)
      pointsDataTracks = null
    }
    return
  }
  if (pointsDataTracks !== tracks.value) {
    ptsSrc.setData(buildPointsGeoJson())
    pointsDataTracks = tracks.value
  }
}

function syncHeatmapLayers(): void {
  if (!map || !styleReady) return

  const lineGeo = buildLineGeoJson()
  syncPointsLayer()

  const lineSrc = map.getSource('heatmap-lines') as GeoJSONSource | undefined
  if (lineSrc) {
    lineSrc.setData(lineGeo)
  } else {
    map.addSource('heatmap-lines', { type: 'geojson', tolerance: 0, data: lineGeo })
    map.addLayer({
      id: 'heatmap-tracks-glow',
      type: 'line',
      source: 'heatmap-lines',
      layout: {
        'line-join': 'round',
        'line-cap': 'round',
        visibility: renderMode.value === 'lines' ? 'visible' : 'none',
      },
      paint: {
        // Keep overlapping personal halos from covering community routes at city scale.
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          8,
          ['case', communityActive, 1.8, 7],
          12,
          ['case', communityActive, 3.5, 7],
          16,
          7,
        ],
        'line-opacity': renderMode.value === 'lines' ? 0.35 : 0.22,
        'line-blur': 3,
      },
    })
    map.addLayer({
      id: 'heatmap-tracks-core',
      type: 'line',
      source: 'heatmap-lines',
      layout: {
        'line-join': 'round',
        'line-cap': 'round',
      },
      paint: {
        'line-width': renderMode.value === 'lines' ? 3 : 2,
        'line-opacity': renderMode.value === 'lines' ? 0.9 : 0.65,
      },
    })
  }

  if (!map.getSource('heatmap-selected')) {
    map.addSource('heatmap-selected', {
      type: 'geojson',
      tolerance: 0,
      lineMetrics: true,
      data: { type: 'FeatureCollection', features: [] },
    })
    replaySegment = null
    const selectedLine = {
      type: 'line',
      source: 'heatmap-selected',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-width': 4, 'line-opacity': 0.98 },
    } as const
    map.addLayer({
      ...selectedLine,
      id: 'heatmap-replay-past',
      filter: ['<', ['get', 'segment'], 0],
    })
    map.addLayer({ ...selectedLine, id: 'heatmap-selected-line' })
  }

  applyRenderPaint()
  applyReplayFilter()
  syncSelectedLayer()
  if (needsFit && tracks.value.length && !data.value?.truncated) {
    needsFit = false
    const firstOverview =
      firstFit &&
      !initial.ride &&
      !inGallery.value &&
      !typeFilter.value &&
      datePreset.value === 'all'
    const saved = views.lastOverview
    if (globeView.value) showGlobe(0)
    else if (selectedTrack.value) fitAllTracks([selectedTrack.value], firstFit)
    else if (
      firstOverview &&
      saved &&
      saved.userId === currentUser.value?.id &&
      saved.view.mode === renderMode.value
    ) {
      manuallyPositioned = true
      restoreOverview(saved.view, true)
    } else {
      const region = firstOverview ? primaryRegion(tracks.value) : tracks.value
      regionId = region !== tracks.value ? region[0]?.id : undefined
      fitAllTracks(region, firstFit)
    }
    firstFit = false
  }
  if (data.value) applyBasemap()
  syncHeatTracesLayer()
}

// Each scene owns its WebGL resources until the style or the mode changes.
let heatLayer: HeatRibbon | null = null
let altitude: RideElevation | null = null
const heatMax = ref(0)
const buildingGrid = ref(false)
const heatHit = shallowRef<{ id: string; count: number } | null>(null)
const hoveredRide = computed(() => {
  const hit = heatHit.value
  return hit && isDesktop.value ? tracks.value.find((track) => track.id === hit.id) : null
})

function inspectHeat(hit: { id: string; count: number | null } | null) {
  if (hit?.count == null) heatHit.value = null
  else if (heatHit.value?.id !== hit.id || heatHit.value.count !== hit.count) {
    heatHit.value = { id: hit.id, count: hit.count }
  }
}
const showLegend = computed(() => renderMode.value === 'lines3d' && heatMax.value > 0)
const legendInSheet = computed(() => !isDesktop.value && !sideSheet.value && !selectedTrack.value)
const elevation = useHeatElevation(
  computed(() => (elevationMode.value ? (selectedTrack.value?.id ?? null) : null)),
)
const profile = shallowRef<Scene | null>(null)
const inspected = shallowRef<Vertex | null>(null)
const pin = ref<{ x: number; y: number } | null>(null)
function syncPin() {
  const point = inspected.value
  const el = container.value
  pin.value =
    point && altitude?.matrix && el
      ? project(altitude.matrix, point, el.clientWidth, el.clientHeight, altitude.globe)
      : null
}
function inspect(distance: number) {
  inspected.value = nearestSample(profile.value?.paths ?? [], distance)
  syncPin()
}
function releaseRibbons() {
  moveTip(null)
  heatLayer?.dispose()
  heatLayer = null
  altitude?.dispose()
  altitude = null
  profile.value = null
  inspected.value = null
  pin.value = null
  buildingGrid.value = false
  heatMax.value = 0
  heatHit.value = null
}
function syncHeatTracesLayer() {
  if (!map || !styleReady) return
  if (renderMode.value === 'lines3d') {
    if (altitude) releaseRibbons()
    heatLayer ??= new HeatRibbon(
      map,
      (maximum) => {
        buildingGrid.value = false
        heatMax.value = maximum
        heatHit.value = null
        drawReplay()
      },
      moveTip,
    )
    heatMax.value = heatLayer.sync(visibleTracks.value, {
      terrain: terrainActive,
      factor: heatHeight.value,
      opacity: heatOpacity.value,
      selectedIds: highlightedTracks.value.map((tr) => tr.id),
    })
    buildingGrid.value = heatLayer.loading
    drawReplay()
  } else if (elevationMode.value && elevation.data.value) {
    if (heatLayer) releaseRibbons()
    altitude ??= new RideElevation(map, syncPin)
    altitude.sync(elevation.data.value, terrainActive, relief.value)
    profile.value = altitude.scene
    if (inspected.value) inspect(inspected.value.distanceM)
  } else if (heatLayer || altitude) releaseRibbons()
}

function changeAngle(value: number) {
  if (!globeView.value) map?.easeTo({ pitch: value, duration: 430 })
}

// MapLibre only supports terrain fully on the Mercator side of the transition.
function syncTerrain(force = false) {
  if (!map || !styleReady) return
  const enabled = terrainAtZoom(is3D.value, map.getZoom())
  if (!force && terrainActive === enabled) return
  terrainActive = enabled
  applyTerrain(map, enabled, 1)
  if (!force) syncHeatTracesLayer()
}

function toggleTerrain(enabled: boolean) {
  is3D.value = enabled
  if (!ribbonMode.value) changeAngle(enabled ? 52 : 0)
}

watch(renderMode, (mode, previous) => {
  previewTrack(null)
  heatHit.value = null
  if (mode === 'lines' || mode === 'points') footprintMode.value = mode
  if (elevationMode.value) {
    stopReplay()
    replayIndex.value = null
    panelView.value = 'tracks'
  }
  if (!data.value?.truncated)
    selectedTrackId.value = reconcileRide(selectedTrackId.value, data.value?.tracks, mode)
  if (map && styleReady && (mode === 'lines3d' || previous === 'lines3d')) {
    const source = map.getSource('heatmap-lines') as GeoJSONSource | undefined
    source?.setData(buildLineGeoJson())
    applyReplayFilter()
  }
  syncPointsLayer()
  syncSelectedLayer()
  syncHeatTracesLayer()
  if (restoring) {
    restoring = false
    return
  }
  if (!map) return
  if (elevationMode.value && selectedTrack.value) fitAllTracks([selectedTrack.value])
  else if (tilted() && map.getPitch() < 20) changeAngle(52)
  else if (!tilted() && (previous === 'elevation' || previous === 'lines3d')) changeAngle(0)
})
watch(is3D, () => syncTerrain())
watch([heatHeight, heatOpacity, relief], syncHeatTracesLayer)
watch(elevation.data, () => {
  inspected.value = null
  pin.value = null
  syncSelectedLayer()
  syncHeatTracesLayer()
})

let replayInk: string
function applyRenderPaint(): void {
  if (!map || !styleReady) return
  const points = renderMode.value === 'points'
  // Only line mode draws the brand-coloured tracks; the other modes keep them as a click target.
  const lines = renderMode.value === 'lines' || elevationMode.value
  const { streets, brand, outline } = rideMapInk(basemap.value, mapTileUrl)
  const inkChanged = replayInk !== brand
  replayInk = brand
  // The gallery puts the photos first: the rides fade back, further when a group is picked.
  const fade = inGallery.value
    ? gallery.selectedGroup.value
      ? 0.25
      : 0.45
    : selectedTrack.value
      ? 0.32
      : 1
  if (map.getLayer('footprint-dots')) map.setPaintProperty('footprint-dots', 'circle-color', brand)
  if (map.getLayer('heatmap-tracks-glow')) {
    map.setPaintProperty('heatmap-tracks-glow', 'line-color', brand)
  }
  if (map.getLayer('heatmap-tracks-core')) {
    map.setPaintProperty('heatmap-tracks-core', 'line-color', brand)
  }
  if (map.getLayer('heatmap-selected-line')) {
    map.setPaintProperty('heatmap-selected-line', 'line-color', outline)
    map.setPaintProperty('heatmap-replay-past', 'line-color', brand)
    if (inkChanged && currentRide.value && !ribbonMode.value) drawReplay()
  }
  const size = heatRadius.value
  if (map.getLayer('footprint-dots')) {
    map.setLayoutProperty('footprint-dots', 'visibility', points ? 'visible' : 'none')
    map.setPaintProperty(
      'footprint-dots',
      'circle-radius',
      byZoom([
        [4, 0.6 * size],
        [10, 1.1 * size],
        [14, 2 * size],
        [17, 3.5 * size],
      ]),
    )
    map.setPaintProperty('footprint-dots', 'circle-opacity', dotOpacity.value * fade)
  }
  if (map.getLayer('heatmap-tracks-glow')) {
    map.setLayoutProperty('heatmap-tracks-glow', 'visibility', lines ? 'visible' : 'none')
    map.setPaintProperty('heatmap-tracks-glow', 'line-opacity', 0.12 * fade)
  }
  if (map.getLayer('heatmap-tracks-core')) {
    const streetLines = renderMode.value === 'lines' && streets
    // Always laid out so a click still picks a track; transparent (a wide hit
    // area) under the footprint dots. Line mode draws every track thin and
    // translucent, so roads ridden often build up into bright lines.
    map.setPaintProperty(
      'heatmap-tracks-core',
      'line-width',
      !lines
        ? 10
        : byZoom([
            [8, streetLines ? 1.65 : 1],
            [12, 2],
            [15, 3.5],
          ]),
    )
    map.setPaintProperty(
      'heatmap-tracks-core',
      'line-opacity',
      streetLines
        ? byZoom([
            [8, 0.72 * fade],
            [12, 0.52 * fade],
          ])
        : lines
          ? (elevationMode.value ? 0.17 : 0.52) * fade
          : 0,
    )
  }
}

let hoverFrame = 0
const tileError = ref(false)
const failedSources = new Set<string>()
const failedVectorTiles = new Map<string, Tile['tileID']['canonical']>()
let retryTimer: ReturnType<typeof setTimeout> | undefined
let retried = false

function resetTileErrors() {
  clearTimeout(retryTimer)
  retryTimer = undefined
  failedSources.clear()
  failedVectorTiles.clear()
  tileError.value = false
  retried = false
}

function reconnect() {
  if (!map || !styleReady || !navigator.onLine || !failedSources.size) return
  const sources = [...failedSources]
  const tiles = [...failedVectorTiles.values()]
  resetTileErrors()
  retried = true
  // MapLibre retries errored vector tiles as fresh loads only when given IDs.
  // Raster tiles need a whole-source refresh to recreate missing textures.
  for (const source of sources) {
    if (source === STREET_SOURCE && tiles.length) map.refreshTiles(source, tiles)
    else map.refreshTiles(source)
  }
}

function syncOverlay() {
  if (!map || !styleReady) return
  overlayStatus.value = null
  if (map.getLayer(overlayId)) map.removeLayer(overlayId)
  if (map.getSource(overlayId)) map.removeSource(overlayId)
  map.setGlobalStateProperty('communityOverlay', !!overlayUrl.value)
  if (!overlayUrl.value) return
  overlayStatus.value = 'loading'
  map.addSource(overlayId, {
    type: 'raster',
    tiles: [overlayUrl.value],
    tileSize: 256,
    attribution: new URL(overlayUrl.value).hostname,
  })
  // Globe lighting stays above the basemap and below all personal layers across theme switches.
  map.addLayer(
    {
      id: overlayId,
      source: overlayId,
      type: 'raster',
      paint: {
        'raster-opacity': overlayOpacity.value,
        'raster-opacity-transition': { duration: 0 },
        'raster-fade-duration': 160,
      },
    },
    'globe-light',
  )
}

function retryOverlay() {
  if (!map || !styleReady || !overlayUrl.value) return
  overlayStatus.value = 'loading'
  map.refreshTiles(overlayId)
}

watch(overlayUrl, (url) => {
  if (presetUrl) setStorageItem(overlayId, url === presetUrl)
  syncOverlay()
})
watch(overlayOpacity, (opacity) => {
  if (styleReady && overlayUrl.value) map?.setPaintProperty(overlayId, 'raster-opacity', opacity)
})

function applyBasemap() {
  const next = basemap.value
  if (!map || !styleReady || displayedTheme === next) return
  const [, base] = layersFor(next)
  const previous = displayedTheme && layersFor(displayedTheme)
  const reuse = previous?.[1] === base
  if (previous) failedSources.delete(previous[0])
  if (!reuse || !failedSources.size) resetTileErrors()
  switchingTheme = displayedTheme !== null
  switchRideBasemap(map, next, displayedTheme, mapTileUrl)
  displayedTheme = next
}

function finishThemeSwitch() {
  if (!map || !switchingTheme || !displayedTheme) return
  switchingTheme = false
  finishRideBasemap(map, displayedTheme, mapTileUrl)
}

watch(basemap, () => {
  if (data.value) applyBasemap()
})

async function initMap(): Promise<void> {
  if (map || !container.value) return
  const maplibregl = await loadMapLibre()
  if (!container.value) return

  styleReady = false
  // Wait for the ride bounds before requesting any tiles at the placeholder camera.
  const deferred = needsFit && firstFit && !data.value
  displayedTheme = deferred ? null : basemap.value
  mapTileUrl = config.value.map.tileUrl
  map = new maplibregl.Map({
    container: container.value,
    style: heatmapStyle(basemap.value, mapTileUrl, deferred),
    ...rideMapOptions(worldZoom),
    center: [104.1, 35.8],
    zoom: 3.5,
  })
  configureRideZoom(map)
  if (returned && !needsFit) {
    const { center, zoom, bearing, pitch: savedPitch } = returned.view
    const { width, height, padding } = returned.controls
    const sameSize =
      width === container.value.clientWidth && height === container.value.clientHeight
    map.jumpTo({
      center,
      zoom,
      bearing,
      pitch: savedPitch,
      padding: sameSize && padding ? padding : tracksPadding(),
    })
  }
  // Mount the original compass in the dock so drag rotation, pitch and zoom limits stay native.
  navigation = new maplibregl.NavigationControl({ visualizePitch: true })
  navigationHost.value?.append(navigation.onAdd(map))
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left')
  localizeRideMap(container.value, navigationHost.value, t)
  // Keep the OpenStreetMap credit visible until the first map interaction.
  if (layersFor(basemap.value)[1] !== STREET_SOURCE || globeView.value)
    collapseCompactAttribution(map)

  photoLayer = new PhotoMarkerLayer(
    maplibregl,
    map,
    { onPhoto: openPhoto, onCluster: openCluster },
    photoLabels(),
  )

  function pickTrack(e: MapMouseEvent, hits?: Set<string>) {
    if (!map || !styleReady || !map.getLayer('heatmap-tracks-core')) return null
    const { x, y } = e.point
    if (heatLayer) return heatLayer.pick(x, y, isDesktop.value ? 9 : 18, hits)
    const options = { layers: ['heatmap-tracks-core'] }
    // Resolve a direct hit first. Expand the target only when a tap misses the stroke.
    let features = map.queryRenderedFeatures(e.point, options)
    if (!features.length && hits) {
      const radius = isDesktop.value ? 3 : 10
      features = map.queryRenderedFeatures(
        [
          [x - radius, y - radius],
          [x + radius, y + radius],
        ],
        options,
      )
    }
    let first: string | undefined
    for (const feature of features) {
      const id = feature.properties?.id
      if (typeof id !== 'string') continue
      first ??= id
      if (!hits) break
      hits.add(id)
    }
    return first ? { id: first, count: null } : null
  }
  map.on('click', (e) => {
    const hits = new Set<string>()
    const hit = pickTrack(e, hits)
    if (!isDesktop.value) inspectHeat(hit)
    const track = hit && tracks.value.find((t) => t.id === hit.id)
    if (!track) {
      if (chooser.value) dismissChooser()
      return
    }
    if (hits.size > 1) chooseRide(elevationMode.value || !!chooser.value?.elevation, hits)
    else focusTrack(track, elevationMode.value)
  })
  let pointer: MapMouseEvent
  map.on('mousemove', (e) => {
    if (!map || map.isMoving()) return
    pointer = e
    if (hoverFrame) return
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0
      if (!map || map.isMoving()) return
      const hit = pickTrack(pointer)
      if (isDesktop.value) {
        inspectHeat(hit)
        previewTrack(hit?.id ?? null)
      }
      map.getCanvas().style.cursor = hit ? 'pointer' : ''
    })
  })
  map.on('mouseout', () => {
    cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    previewTrack(null)
    if (isDesktop.value) heatHit.value = null
  })
  const gesture = terrainGesture(map, is3D, () => {
    if (terrainActive) changeAngle(52)
  })
  map.on('rotatestart', gesture.rotate)
  map.on('pitchstart', gesture.pitch)
  map.on('moveend', gesture.end)
  map.on('zoom', () => syncTerrain())
  map.on('movestart', (e) => {
    finishThemeSwitch()
    previewTrack(null)
    if (e.originalEvent) {
      autoBounds = null
      manuallyPositioned = true
      regionId = undefined
    }
    heatHit.value = null
  })
  map.on('zoomend', () => {
    if (map && !needsFit) {
      globeView.value = map.getZoom() <= worldZoom(map.getCenter().lat) + 0.25
      if (globeView.value && !failedSources.has(layersFor(basemap.value)[0])) resetTileErrors()
    }
    syncHeatTracesLayer()
    if (cursor.value && !replaying.value) drawReplay()
  })
  map.on('render', () => {
    if (!map || !replayPosition.value) return
    const point = replayPosition.value.point
    const pixel = map.project(point)
    const hidden = map.getZoom() <= 5 && map.unproject(pixel).distanceTo(point) > 1000
    moveTip(hidden ? null : pixel)
  })
  map.on('error', (event: MapErrorEvent & { sourceId?: string; tile?: Tile }) => {
    const source = event.sourceId ?? ''
    if (source === overlayId) {
      if (overlayUrl.value) overlayStatus.value = 'error'
      return
    }
    const [earth, base] = layersFor(basemap.value)
    if (
      source !== earth &&
      source !== base &&
      source !== 'terrain-dem' &&
      source !== 'hillshade-dem'
    ) {
      // Ignore late responses from the outgoing theme.
      if (source.startsWith('earth-') || source.startsWith('basemap-')) return
      console.error(event.error)
      return
    }
    if (source !== earth && map && map.getZoom() < 3.5) return
    if (source === STREET_SOURCE && event.tile) {
      const id = event.tile.tileID.canonical
      failedVectorTiles.set(id.key, id)
    }
    failedSources.add(source)
    tileError.value = true
    if (!retried) retryTimer ??= setTimeout(reconnect, 1600)
  })
  map.on('sourcedata', (event) => {
    if (event.sourceId === overlayId && event.tile && overlayStatus.value !== 'error') {
      overlayStatus.value = null
    }
  })
  map.on('idle', () => {
    // MapLibre treats 404s as missing coverage and tries parent tiles without an error event.
    if (overlayStatus.value === 'loading') overlayStatus.value = 'empty'
    finishThemeSwitch()
    if (!failedSources.size) retried = false
  })

  // The restored style has no custom layers. Discard stale buffers and pending worker results.
  map.on('webglcontextlost', () => {
    styleReady = false
    pauseReplay()
    releaseRibbons()
  })
  map.on('style.load', () => {
    pointsDataTracks = null
    styleReady = true
    if (map) prepareRideGlobe(map, () => basemap.value)
    syncOverlay()
    syncTerrain(true)
    syncHeatmapLayers()
    // A style change drops every source, the photo source included.
    syncPhotoLayer()
    syncExplorerLayer()
  })
}

let resize: ResizeObserver | undefined
onMounted(() => {
  window.addEventListener('online', reconnect)
  window.addEventListener('keydown', escapeMap)
  desktopMedia = window.matchMedia(DESKTOP_QUERY)
  desktopMedia.addEventListener('change', measureStage)
  if (stage.value) {
    measureStage()
    resize = new ResizeObserver(measureStage)
    resize.observe(stage.value)
  }
  void initMap()
})

// During rotation or resizing the controls can occupy the entire canvas for one layout pass.
// Wait for usable bounds before changing the camera, even if the breakpoint stays the same.
const hasMapSpace = computed(() => {
  if (!stageWidth.value || !stageHeight.value) return false
  const room = mapRoom()
  return room.width > 0 && room.height > 0
})

// Refit the same bounds across breakpoints. A manual camera and panel toggles only shift the anchor.
watch(
  [panelOverMap, isDesktop, sideWidth, hasMapSpace, stageWidth, stageHeight],
  (
    [panel, desktop, side, ready, width, height],
    [previousPanel, previousDesktop, previousSide, wasReady, oldWidth, oldHeight],
  ) => {
    if (!map || !styleReady || !ready) return
    const resized =
      !wasReady ||
      desktop !== previousDesktop ||
      side !== previousSide ||
      width !== oldWidth ||
      height !== oldHeight
    if (resized) cancelSheet()
    if (globeView.value) showGlobe(0, true)
    else if (resized && autoBounds) {
      map.fitBounds(autoBounds, { ...rideFrame(autoBounds, map.getPitch()), duration: 220 })
    } else if (resized || panel !== previousPanel)
      map.easeTo({ padding: tracksPadding(), duration: 220 })
  },
  { flush: 'post' },
)

// --- Explorer tiles: zoom-14 tiles the rides passed through ---
const explorerQuery = useExplorerQuery(filters)
const explorer = computed(() => explorerQuery.data.value ?? null)
const showExplorer = ref(controls?.showExplorer ?? false)
const EXPLORER_LAYERS = ['explorer-fill', 'explorer-grid', 'explorer-square-line'] as const

function syncExplorerLayer(): void {
  if (!map || !styleReady) return
  const ex = explorer.value
  const zoom = ex?.zoom ?? 14
  const tilesGeo = tilesToGeoJson(ex?.tiles ?? [], zoom, 'tile')
  tilesGeo.features.push(...tilesToGeoJson(ex?.clusterTiles ?? [], zoom, 'cluster').features)
  const squareGeo = squareToGeoJson(ex?.square ?? null, zoom)
  const tilesSrc = map.getSource('explorer-tiles') as GeoJSONSource | undefined
  const squareSrc = map.getSource('explorer-square') as GeoJSONSource | undefined
  if (tilesSrc && squareSrc) {
    tilesSrc.setData(tilesGeo)
    squareSrc.setData(squareGeo)
  } else {
    map.addSource('explorer-tiles', { type: 'geojson', data: tilesGeo })
    map.addSource('explorer-square', { type: 'geojson', data: squareGeo })
    // Under the tracks and dots, so the footprint stays on top.
    const below = map.getLayer('heatmap-tracks-glow') ? 'heatmap-tracks-glow' : undefined
    map.addLayer(
      {
        id: 'explorer-fill',
        type: 'fill',
        source: 'explorer-tiles',
        paint: {
          'fill-opacity': ['match', ['get', 'kind'], 'cluster', 0.3, 0.14],
        },
      },
      below,
    )
    map.addLayer(
      {
        id: 'explorer-grid',
        type: 'line',
        source: 'explorer-tiles',
        filter: ['==', ['get', 'kind'], 'tile'],
        paint: { 'line-width': 0.6, 'line-opacity': 0.45 },
      },
      below,
    )
    map.addLayer(
      {
        id: 'explorer-square-line',
        type: 'line',
        source: 'explorer-square',
        paint: { 'line-width': 2.5, 'line-dasharray': [2, 1.5] },
      },
      below,
    )
  }
  applyExplorerPaint()
  for (const id of EXPLORER_LAYERS) {
    map.setLayoutProperty(id, 'visibility', showExplorer.value ? 'visible' : 'none')
  }
}

function applyExplorerPaint() {
  if (!map || !styleReady || !map.getLayer('explorer-grid')) return
  const { brand, outline } = rideMapInk(basemap.value, mapTileUrl)
  map.setPaintProperty('explorer-fill', 'fill-color', brand)
  map.setPaintProperty('explorer-grid', 'line-color', brand)
  map.setPaintProperty('explorer-square-line', 'line-color', outline)
}

watch([basemap, useTheme().theme], applyExplorerPaint, { flush: 'post' })
watch([explorer, showExplorer], syncExplorerLayer, { flush: 'post' })

/** Shows the explorer layer and frames the largest explored square. */
function focusMaxSquare(): void {
  const sq = explorer.value?.square
  if (!map || !sq) return
  showExplorer.value = true
  autoBounds = null
  const [w, s, e, n] = tileBounds(sq.x, sq.y, explorer.value!.zoom, sq.size)
  map.fitBounds(
    [
      [w, s],
      [e, n],
    ],
    frameRides(tracksPadding(), tilted() ? 52 : 0),
  )
}

// --- Timeline replay: one ride at a time, then one continuous distance along that ride. ---
const REPLAY_SPEED = 1.5
const REPLAY_LAYERS = ['footprint-dots', 'heatmap-tracks-glow', 'heatmap-tracks-core'] as const
// Older pages prepend rides to the chronological timeline. Only bind its indices once all have arrived.
const replayRides = computed(() =>
  data.value?.truncated
    ? []
    : tracks.value
        .map((ride) => ({ time: trackTime(ride), ride }))
        .filter(({ time }) => time > 0)
        .sort((a, b) => a.time - b.time),
)
// Two recordings can share a timestamp. Give each its own turn and keep undated rides visible.
const orderById = computed(() => new Map(replayRides.value.map(({ ride }, i) => [ride.id, i])))
function orderOf(ride: HeatmapTrack) {
  return orderById.value.get(ride.id) ?? -1
}
const replayIndex = ref<number | null>(controls?.replayIndex ?? null)
const replayFraction = ref<number | null>(controls?.replayFraction ?? null)
const replaying = ref(false)
let replayFrame = 0
const currentRide = computed(() =>
  replayIndex.value === null || replayFraction.value === null
    ? null
    : (replayRides.value[replayIndex.value]?.ride ?? null),
)
const playingRide = computed(() => (chooser.value && previewId.value ? null : currentRide.value))
const cursor = computed(() =>
  !ribbonMode.value && playingRide.value
    ? replayCursor(playingRide.value.points, playingRide.value.breaks)
    : null,
)
const replayPosition = computed(() => cursor.value?.(replayFraction.value ?? 0))
const replayTip = ref<HTMLElement>()
const visibleTracks = computed(() => tracksUntil(tracks.value, replayIndex.value, orderById.value))
const replayLabel = computed(() => {
  const ride = replayRides.value[replayIndex.value ?? replayRides.value.length - 1]?.ride
  const date = ride ? rideDate(ride, locale.value) : ''
  if (replayRides.value.length === 1 || sideSheet.value) return date
  return t('activities.heatmap.replay.until', {
    date,
    count: visibleTracks.value.length,
  })
})
const timelineVisible = computed(
  () =>
    replayRides.value.length > 0 &&
    !selectedTrackId.value &&
    !chooser.value &&
    !elevationMode.value &&
    !inGallery.value,
)
function applyReplayFilter(): void {
  if (!map || !styleReady || renderMode.value === 'lines3d') return
  const index = replayIndex.value
  // During playback the selected-line source draws only the travelled part of the current ride.
  const filter: ExpressionSpecification | null =
    index === null ? null : [currentRide.value ? '<' : '<=', ['get', 'order'], index]
  for (const id of REPLAY_LAYERS) {
    if (map.getLayer(id)) map.setFilter(id, filter)
  }
}

function moveTip(at: { x: number; y: number } | null) {
  const el = replayTip.value
  if (!el) return
  el.hidden = !at
  if (at) el.style.transform = 'translate3d(' + at.x + 'px,' + at.y + 'px,0)'
}

// Keep finished lines in the ride colour and only apply the gradient to the current segment.
let replaySegment: number | null = null
function selectReplaySegment(segment: number | null) {
  if (!map || replaySegment === segment) return
  replaySegment = segment
  map.setFilter(
    'heatmap-selected-line',
    segment === null ? null : ['==', ['get', 'segment'], segment],
  )
  map.setFilter('heatmap-replay-past', ['<', ['get', 'segment'], segment ?? 0])
}

function drawReplay() {
  if (!map || !styleReady) return
  if (renderMode.value === 'lines3d') {
    if (!buildingGrid.value)
      heatLayer?.reveal(currentRide.value?.id ?? null, replayFraction.value ?? 1)
  } else if (replayPosition.value && map.getLayer('heatmap-selected-line')) {
    const { segment, progress, worldLength } = replayPosition.value
    selectReplaySegment(segment)
    const length = replayTrailFraction(worldLength, map.getZoom())
    // Keep the untravelled section hidden. Negative gradient stops at the start
    // let the tail grow from the first point without duplicate stop positions.
    map.setPaintProperty('heatmap-selected-line', 'line-gradient', [
      'step',
      ['line-progress'],
      [
        'interpolate',
        ['linear'],
        ['line-progress'],
        progress - length,
        ['to-color', replayInk],
        progress - length * 0.38,
        '#20edb4',
        progress,
        '#ebfff9',
      ],
      progress,
      'transparent',
    ])
  }
}

watch([replayIndex, currentRide], () => {
  heatHit.value = null
  moveTip(null)
  if (renderMode.value !== 'lines3d') {
    applyReplayFilter()
    syncSelectedLayer()
  }
  syncHeatTracesLayer()
})

function pauseReplay() {
  replaying.value = false
  cancelAnimationFrame(replayFrame)
}
let scrubbing = false
let resumeAfterScrub = false
function stopReplay() {
  scrubbing = false
  resumeAfterScrub = false
  pauseReplay()
  replayFraction.value = null
  moveTip(null)
}

function toggleReplay() {
  if (replaying.value) {
    pauseReplay()
    return
  }
  const total = replayRides.value.length
  if (!total || !timelineVisible.value) return
  previewTrack(null)
  if (replayFraction.value === null) {
    replayIndex.value = replayIndex.value === null ? 0 : (replayIndex.value + 1) % total
    replayFraction.value = 0
  }
  replaying.value = true
  let last: number | undefined
  const step = (now: number) => {
    const ride = currentRide.value
    if (!replaying.value || !ride || replayFraction.value === null || replayIndex.value === null) {
      stopReplay()
      return
    }
    // Do not skip a ride on a slow grid, after a style change or on return from a background tab.
    const elapsed = last === undefined ? 0 : Math.max(0, Math.min(100, now - last))
    last = now
    if (styleReady && !buildingGrid.value && !(regionId && map?.isMoving())) {
      if (replayFraction.value < 1) {
        const durationMs = Math.min(2600, Math.max(1000, 750 + ride.distance / 32))
        replayFraction.value = Math.min(
          1,
          replayFraction.value + (elapsed * REPLAY_SPEED) / durationMs,
        )
        drawReplay()
      } else if (replayIndex.value + 1 < replayRides.value.length) {
        replayIndex.value++
        replayFraction.value = 0
      } else {
        onTimelineScrub(null)
        return
      }
    }
    replayFrame = requestAnimationFrame(step)
  }
  replayFrame = requestAnimationFrame(step)
}

// Follow a distant group once, keeping a steady camera throughout rides in that area.
// A manual gesture or explicit full-map view relinquishes this automatic framing.
const replayRegions = computed(() => {
  const groups = new Map<string, readonly HeatmapTrack[]>()
  let remaining = tracks.value
  while (remaining.length) {
    const group = primaryRegion(remaining)
    for (const ride of group) groups.set(ride.id, group)
    if (group === remaining) break
    remaining = remaining.filter((ride) => !groups.has(ride.id))
  }
  return groups
})
function frameReplayRegion() {
  if (!regionId || scrubbing || !timelineVisible.value || replayIndex.value === null) return
  const ride = replayRides.value[replayIndex.value]?.ride
  if (!ride) return
  const group = replayRegions.value.get(ride.id)
  if (!group || group === replayRegions.value.get(regionId)) return
  regionId = ride.id
  fitAllTracks(group)
}
watch(replayIndex, frameReplayRegion)

function beginScrub() {
  scrubbing = true
  resumeAfterScrub = replaying.value
  pauseReplay()
}
function endScrub() {
  scrubbing = false
  frameReplayRegion()
  const resume = resumeAfterScrub
  resumeAfterScrub = false
  if (resume && replayIndex.value !== null && !replaying.value) toggleReplay()
}
function onTimelineScrub(index: number | null) {
  pauseReplay()
  replayFraction.value = null
  replayIndex.value = index
  moveTip(null)
}

const timeline = ref<InstanceType<typeof HeatmapTimeline>>()
watch(
  [timeline, replayIndex, replayFraction, replayRides],
  ([player, index, fraction, rides]) => {
    player?.setPosition(index === null ? rides.length : index + (fraction ?? 1))
  },
  { flush: 'post' },
)

function onReplayScrub(value: number) {
  if (value >= replayRides.value.length) return onTimelineScrub(null)
  pauseReplay()
  const index = Math.floor(value)
  const sameRide = currentRide.value && index === replayIndex.value
  replayIndex.value = index
  replayFraction.value = value - index
  if (sameRide) drawReplay()
}

// A filter change restarts replay. A cache refresh or the initial response does not.
watch(
  filters,
  () => {
    stopReplay()
    previewTrack(null)
    if (chooser.value) dismissChooser()
    overview = undefined
    replayIndex.value = null
    if (!selectedTrackId.value) needsFit = true
  },
  { flush: 'sync' },
)

// --- Photo layer: geotagged photos where they were taken ---
const queryClient = useQueryClient()
const showPhotos = ref(controls?.showPhotos ?? true)
const importOpen = ref(false)
const photosQuery = useFootprintPhotosQuery(
  resolvedRange,
  computed(() => showPhotos.value || inGallery.value),
)
const photos = computed<FootprintPhoto[]>(() => photosQuery.data.value?.photos ?? [])
const photosById = computed(() => new Map(photos.value.map((p) => [p.id, p])))
const gallery = usePhotoGallery(photos, tracks, inGallery)
let photoLayer: PhotoMarkerLayer | null = null

const lightboxPhotos = ref<FootprintPhoto[]>([])
const lightboxIndex = ref<number | null>(null)
const deletingPhoto = ref(false)

function photoLabels() {
  return {
    photo: t('activities.heatmap.photos.openPhoto'),
    cluster: (count: number) => t('activities.heatmap.photos.clusterLabel', { count }),
  }
}
watch(locale, () => {
  photoLayer?.setLabels(photoLabels())
  localizeRideMap(container.value, navigationHost.value, t)
})

function syncPhotoLayer(): void {
  if (!map || !styleReady || !photoLayer) return
  photoLayer.setData(photosToGeoJson(photos.value))
  // The gallery always shows its photos on the map; the layer toggle is for the rides view.
  photoLayer.setVisible(showPhotos.value || inGallery.value)
}

watch([photos, showPhotos, inGallery], syncPhotoLayer)

function openPhoto(photoId: string): void {
  const photo = photosById.value.get(photoId)
  if (!photo) return
  // In the gallery a pin picks the group it belongs to; its photos open from the panel.
  if (inGallery.value) {
    gallery.selectByPhoto(photoId)
    return
  }
  lightboxPhotos.value = [photo]
  lightboxIndex.value = 0
}

/** Zooms into a cluster; one that cannot split further (same spot) opens as a gallery. */
async function openCluster(clusterId: number, center: [number, number]): Promise<void> {
  if (!map || !photoLayer) return
  const zoom = await photoLayer.clusterExpansionZoom(clusterId)
  if (zoom !== null && zoom <= PHOTO_CLUSTER_MAX_ZOOM && map.getZoom() < PHOTO_CLUSTER_MAX_ZOOM) {
    autoBounds = null
    map.easeTo({ center, zoom: zoom + 0.2, duration: 600 })
    return
  }
  const ids = await photoLayer.clusterPhotoIds(clusterId, 200)
  const group = ids.map((id) => photosById.value.get(id)).filter((p): p is FootprintPhoto => !!p)
  if (group.length === 0) return
  if (inGallery.value) {
    gallery.selectByPhoto(group[0]!.id)
    return
  }
  lightboxPhotos.value = group
  lightboxIndex.value = 0
}

async function removePhoto(photo: FootprintPhoto): Promise<void> {
  deletingPhoto.value = true
  try {
    await deleteFootprintPhoto(photo.id)
    const rest = lightboxPhotos.value.filter((p) => p.id !== photo.id)
    lightboxPhotos.value = rest
    lightboxIndex.value =
      rest.length === 0 ? null : Math.min(lightboxIndex.value ?? 0, rest.length - 1)
    await queryClient.invalidateQueries({ queryKey: ['activities', 'heatmap', 'photos'] })
  } catch {
    toasts.error(t('activities.heatmap.photos.deleteError'))
  } finally {
    deletingPhoto.value = false
  }
}

/** Opens a gallery group's photos in the lightbox. */
function openPhotos(list: FootprintPhoto[], index: number): void {
  lightboxPhotos.value = list
  lightboxIndex.value = Math.max(0, index)
}

/** Frames a photo group: its rides and its photos. */
function fitGroup(): void {
  const group = gallery.selectedGroup.value
  if (!map || !group) return
  const bounds = coordinateBounds([
    ...highlightedTracks.value.flatMap((tr) => tr.points),
    ...group.photos.map((p): [number, number] => [p.longitude, p.latitude]),
  ])
  if (!bounds) return
  autoBounds = null
  map.fitBounds(bounds, {
    ...frameRides(tracksPadding(), tilted() ? 52 : 0),
    maxZoom: 13,
  })
}

watch(gallery.selectedGroup, (group, previous) => {
  syncSelectedLayer()
  applyRenderPaint()
  syncHeatTracesLayer()
  if (inGallery.value) {
    if (group) fitGroup()
    else if (previous) fitAllTracks()
  }
})

// Each view keeps its own pick: the ride card belongs to the rides view, a group to the gallery.
watch(isDesktop, (desktop) => {
  if (!desktop && chooser.value) sheetIndex.value = sideSheet.value ? 2 : 1
})
watch(sheetOpen, (open) => {
  if (!open && !isDesktop.value && chooser.value) dismissChooser()
})
watch(panelView, () => {
  previewTrack(null)
  stopReplay()
  if (inGallery.value) {
    replayIndex.value = null
    chooser.value = null
  }
  if (!isDesktop.value && !chooser.value) sheetIndex.value = inGallery.value ? 2 : 0
  syncSelectedLayer()
  syncHeatTracesLayer()
  applyRenderPaint()
})

/** Capture only same-tab navigation, before RouterLink pushes the detail entry. */
function rememberMap(event: MouseEvent) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    !selectedTrack.value
  )
    return
  const snapshot = cameraSnapshot()
  if (!snapshot) return
  const id = selectedTrack.value.id
  const photoTimes = photos.value
    .filter((photo) => photo.activityId === id && photo.takenAt)
    .map((photo) => Date.parse(photo.takenAt!))
    .filter(Number.isFinite)
  rememberRideView(
    id,
    {
      ...snapshot.camera,
      ...(photoTimes.length ? { photoTimes } : {}),
      terrain: is3D.value,
      basemap: basemap.value,
      elevation: ribbonMode.value,
      relief: relief.value,
    },
    {
      width: snapshot.width,
      height: snapshot.height,
      padding: snapshot.padding,
      overview,
      panelOpen: panelOpen.value,
      sheetIndex: sheetIndex.value,
      heatHeight: heatHeight.value,
      heatOpacity: heatOpacity.value,
      replayIndex: replayIndex.value,
      replayFraction: replayFraction.value,
      immersive: immersive.value,
      showExplorer: showExplorer.value,
      showPhotos: showPhotos.value,
      footprintMode: footprintMode.value,
      dotOpacity: dotOpacity.value,
      heatRadius: heatRadius.value,
    },
  )
}

function clearSelection(): void {
  const previous = overview
  overview = undefined
  selectedTrackId.value = null
  if (elevationMode.value) {
    restoring = !!previous
    renderMode.value = previous?.mode ?? footprintMode.value
  }
  if (previous) {
    // An explicit change between footprint and 3D should keep the new projection.
    if (previous.mode !== renderMode.value && map) {
      restoreOverview({
        ...previous,
        terrain: is3D.value,
        camera: { ...previous.camera, pitch: map.getPitch() },
      })
    } else restoreOverview(previous)
  }
}
watch(selectedTrackId, () => {
  if (heatHit.value?.id !== selectedTrackId.value) heatHit.value = null
  inspected.value = null
  pin.value = null
  syncSelectedLayer()
  syncHeatTracesLayer()
  applyRenderPaint()
})

/** Phone gallery hero: the photo count, then places and rides. */
const galleryMeta = computed(() => {
  const totals = gallery.totals.value
  return [
    `${totals.places} ${t('activities.heatmap.gallery.places')}`,
    t('activities.heatmap.totalsLine', { count: totals.rides }, totals.rides),
  ].join(' · ')
})

/** Hero figure of the phone sheet: total distance for the current filter. */
const heroDistance = computed(() => panelStats.value.find((stat) => stat.key === 'distance'))
/** Secondary totals on the phone sheet, joined into one line. */
const heroMeta = computed(() =>
  panelStats.value
    .filter((stat) => stat.key !== 'distance')
    .map((stat) =>
      stat.key === 'rides'
        ? t('activities.heatmap.routeCount', { count: tracks.value.length }, tracks.value.length)
        : stat.unit
          ? `${stat.value} ${stat.unit}`
          : stat.value,
    ),
)
watch(
  data,
  (next) => {
    if (!next) return
    if (next.truncated) {
      syncHeatmapLayers()
      return
    }
    const ride = reconcileRide(selectedTrackId.value, next.tracks, renderMode.value)
    if (elevationMode.value && !ride && next.tracks.length > 1) {
      renderMode.value = overview?.mode ?? footprintMode.value
      chooseRide(true)
    }
    if (ride !== selectedTrackId.value) {
      needsFit = true
      selectedTrackId.value = ride
    }
    if (
      replayIndex.value !== null &&
      (replayIndex.value >= replayRides.value.length ||
        (replayFraction.value === null && replayIndex.value === replayRides.value.length - 1))
    ) {
      onTimelineScrub(null)
    }
    syncHeatmapLayers()
  },
  { immediate: true },
)

watch([renderMode, basemap, dotOpacity, heatRadius, useTheme().theme], applyRenderPaint, {
  flush: 'post',
})

onBeforeUnmount(() => {
  const userId = currentUser.value?.id
  if (
    userId &&
    manuallyPositioned &&
    !inGallery.value &&
    !typeFilter.value &&
    datePreset.value === 'all' &&
    !globeView.value
  ) {
    const view = selectedTrack.value ? overview : captureOverview()
    if (view && !view.regionId) views.lastOverview = { userId, view }
  }
  clearTimeout(previewTimer)
  cancelAnimationFrame(hoverFrame)
  stopReplay()
  unregisterSheetBack?.()
  resetTileErrors()
  window.removeEventListener('online', reconnect)
  window.removeEventListener('keydown', escapeMap)
  resize?.disconnect()
  releaseRibbons()
  desktopMedia?.removeEventListener('change', measureStage)
  photoLayer?.clear()
  photoLayer = null
  styleReady = false
  navigation?.onRemove()
  map?.remove()
  map = null
})

/** Distance with its localized unit, e.g. `14.73 km`. */
function distanceText(meters: number): string {
  return formatMetric(formatSummaryDistance(meters, units.value))
}

/** Average speed with its localized unit (`km/h` or `mph`). */
function speedText(metersPerSecond: number): string {
  if (units.value === 'imperial') {
    return `${(metersPerSecond * 2.236936).toFixed(1)} ${unitLabel('mph')}`
  }
  return `${(metersPerSecond * 3.6).toFixed(1)} ${unitLabel('kmh')}`
}

/** Headline totals for the current filter, shown at the top of the panel. */
const panelStats = computed(() => {
  const d = data.value
  if (!d) return []
  return [
    {
      key: 'rides',
      label: t('summary.metrics.activities'),
      value: String(d.totalActivities),
      unit: '',
    },
    {
      key: 'distance',
      ...splitMetric(formatSummaryDistance(d.totalDistance, units.value)),
      label: t('summary.metrics.distance'),
    },
    {
      key: 'elevation',
      ...splitMetric(formatSummaryElevation(d.totalElevationGain, units.value)),
      label: t('activities.metrics.elevationGain'),
    },
    {
      key: 'duration',
      label: t('summary.metrics.duration'),
      value: summaryDurationText.value,
      unit: '',
    },
  ]
})

function splitMetric(metric: { value: string; unit: Parameters<typeof unitLabel>[0] | null }): {
  value: string
  unit: string
} {
  return { value: metric.value, unit: metric.unit ? unitLabel(metric.unit) : '' }
}

function altitudeText(value: number) {
  return formatMetric(formatSummaryElevation(value, units.value))
}
const activeCard = computed(() => !inGallery.value && selectedTrack.value !== null)
const mapFooter = computed(() => {
  if (isDesktop.value) return {}
  if (sideSheet.value)
    return {
      bottom: 'calc(env(safe-area-inset-bottom) + 5.25rem)',
      right: sideWidth.value + 24 + 'px',
    }
  return {
    bottom: 'calc(env(safe-area-inset-bottom) + 5.25rem + ' + (sheetHeight.value + 10) + 'px)',
  }
})
const panelStyle = computed(() => {
  if (isDesktop.value) return {}
  if (sideSheet.value)
    return {
      left: 'auto',
      width: sideWidth.value + 'px',
      top: 'calc(env(safe-area-inset-top) + 4rem)',
    }
  return { height: sheetHeight.value + 'px' }
})
const expandTitle = computed(() =>
  immersive.value ? t('activities.heatmap.restoreMap') : t('activities.heatmap.mapOnly'),
)
</script>

<template>
  <section class="flex flex-col gap-3">
    <h1 class="sr-only">{{ t('activities.heatmap.title') }}</h1>

    <!-- Map stage: the whole phone screen, under the status bar and the floating bottom nav;
         fills the viewport on desktop, the panel floats over its right edge. -->
    <div class="relative -mx-3 -mt-3 max-lg:h-[calc(100dvh-6rem)] lg:mx-0 lg:mt-0">
      <div
        ref="stage"
        :style="{ '--map-side-width': sideWidth + 'px' }"
        class="heatmap-stage isolate overflow-hidden bg-muted max-lg:fixed max-lg:inset-0"
        :class="
          immersive
            ? 'lg:fixed lg:inset-0 lg:z-40'
            : 'lg:relative lg:h-[calc(100dvh-5.25rem)] lg:min-h-[480px] lg:rounded-card lg:border'
        "
      >
        <div ref="container" class="map-space size-full" />
        <span
          ref="replayTip"
          hidden
          aria-hidden="true"
          class="pointer-events-none absolute top-0 left-0 -mt-1.5 -ml-1.5 size-3 rounded-full border-2 border-white bg-primary ring-4 ring-primary/35"
        />

        <!-- Error overlay -->
        <div
          v-if="heatmapQuery.isError.value"
          class="absolute inset-0 z-10 flex items-center justify-center bg-background/60 p-6 backdrop-blur-sm"
        >
          <ErrorState
            :title="t('activities.heatmap.errorTitle')"
            :description="
              data?.truncated
                ? t('activities.heatmap.incomplete')
                : t('activities.heatmap.errorDescription')
            "
          >
            <template #action>
              <Button variant="outline" size="sm" @click="() => heatmapQuery.refetch()">
                {{ t('activities.error.retry') }}
              </Button>
            </template>
          </ErrorState>
        </div>

        <!-- Loading overlay -->
        <div
          v-else-if="data?.truncated"
          class="pointer-events-none absolute inset-x-0 top-20 z-10 flex justify-center"
          role="status"
        >
          <span class="glass rounded-full px-3 py-1 text-xs">{{
            t('activities.heatmap.loadingHistory', { count: tracks.length })
          }}</span>
        </div>
        <div
          v-else-if="heatmapQuery.isPending.value"
          class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/30"
        >
          <Skeleton class="h-10 w-44 rounded-full" />
        </div>

        <!-- Empty state overlay -->
        <div
          v-else-if="tracks.length === 0"
          class="absolute inset-0 z-10 flex items-center justify-center bg-background/50 p-6 backdrop-blur-sm"
        >
          <div class="glass max-w-md rounded-2xl">
            <EmptyState
              :title="t('activities.heatmap.emptyTitle')"
              :description="t('activities.heatmap.emptyDescription')"
            >
              <template #icon>
                <Flame class="size-8" />
              </template>
            </EmptyState>
          </div>
        </div>

        <!-- The map owns the viewport. Layer and filter details stay in popovers. -->
        <div
          class="pointer-events-none absolute top-[calc(env(safe-area-inset-top)+0.75rem)] left-3 z-20 flex items-center gap-2 max-lg:right-3 lg:top-4 lg:left-4"
          :class="panelOverMap || chooser ? 'lg:right-[22rem]' : 'lg:right-4'"
        >
          <Segmented
            v-model="mainMode"
            class="mode-strip pointer-events-auto min-w-0 rounded-input border border-border/70 bg-card/95 p-1 [&_button]:rounded-md max-lg:[&_svg]:hidden"
            :options="renderModeOptions"
            :label="t('activities.heatmap.modeLabel')"
            size="sm"
          />
          <div
            class="map-panel-surface filter-strip pointer-events-auto inline-flex h-10 max-lg:h-[46px] min-w-0 items-center rounded-input border border-border/70 bg-card/95 max-lg:ms-auto"
          >
            <Popover v-model:open="dateOpen">
              <PopoverTrigger
                class="inline-flex h-full min-w-0 items-center gap-1.5 rounded-md px-3 text-meta whitespace-nowrap transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-primary max-lg:px-2 max-sm:gap-1 max-sm:px-1.5"
                :aria-label="t('activities.heatmap.rangeLabel')"
                :title="datePreset === 'custom' ? rangeLabel : t('activities.heatmap.rangeLabel')"
              >
                <CalendarDays class="size-4 shrink-0 text-muted-foreground max-lg:hidden" /><span
                  class="truncate max-[380px]:text-xs max-[380px]:leading-tight max-[380px]:whitespace-pre"
                  >{{ rangeLabel }}</span
                ><ChevronDown class="size-3.5 shrink-0 text-muted-foreground max-[360px]:hidden" />
              </PopoverTrigger>
              <PopoverContent
                class="flex w-52 flex-col gap-0.5 rounded-card p-1.5"
                :collision-padding="12"
              >
                <button
                  v-for="opt in dateOptions"
                  :key="opt.value"
                  type="button"
                  class="flex h-11 lg:h-9 items-center justify-between rounded-input px-2.5 text-meta hover:bg-muted"
                  :aria-pressed="datePreset === opt.value"
                  @click="chooseDate(opt.value)"
                >
                  {{ opt.label
                  }}<Check v-if="datePreset === opt.value" class="size-4 text-primary" />
                </button>
                <div v-if="datePreset === 'custom'" class="flex flex-col gap-1.5 border-t p-2">
                  <Label for="heatmap-start">{{ t('activities.list.filters.fromDate') }}</Label>
                  <Input id="heatmap-start" v-model="customStart" type="date" :max="customEnd" />
                  <Label for="heatmap-end">{{ t('activities.list.filters.toDate') }}</Label>
                  <Input id="heatmap-end" v-model="customEnd" type="date" :min="customStart" />
                  <Button size="sm" class="mt-2" @click="dateOpen = false">{{
                    t('activities.heatmap.photos.close')
                  }}</Button>
                </div>
              </PopoverContent>
            </Popover>
            <span class="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
            <TypePicker
              v-model="typeFilter"
              compact
              :label="t('activities.heatmap.filters')"
              :all-label="t('activities.list.filters.allTypes')"
              :options="typeOptions"
              :option-label="(code) => t(presentActivityType(code).labelKey)"
            />
          </div>
          <div
            class="pointer-events-auto ms-auto flex items-center gap-2"
            :class="!sideSheet && 'max-lg:absolute max-lg:top-14 max-lg:right-0 max-lg:flex-col'"
          >
            <button
              v-if="tracks.length"
              type="button"
              class="map-tool"
              :aria-pressed="globeView"
              :aria-label="t('activities.heatmap.globe')"
              :title="t('activities.heatmap.globe')"
              @click="globeView ? recenter() : showGlobe(GLOBE_TRANSITION_MS)"
            >
              <Earth class="size-4" />
            </button>
            <HeatmapLayers
              v-model:mode="renderMode"
              v-model:basemap="basemap"
              :terrain="is3D"
              @update:terrain="toggleTerrain"
              v-model:photos="showPhotos"
              v-model:grid="showExplorer"
              :preset-url="presetUrl"
              v-model:overlay-url="overlayUrl"
              v-model:overlay-opacity="overlayOpacity"
              v-model:opacity="layerOpacity"
              v-model:radius="heatRadius"
              v-model:height="ribbonHeight"
              :explorer="explorer"
              :gallery="inGallery"
              @square="focusMaxSquare"
            />
            <button
              v-if="!isDesktop"
              type="button"
              class="map-tool"
              :title="t(activeCard ? 'activities.map.recenter' : 'activities.heatmap.showAll')"
              :aria-label="t('activities.map.recenter')"
              @click="recenter"
            >
              <LocateFixed class="size-4" />
            </button>
            <button
              v-if="isDesktop && !panelOpen && !chooser"
              type="button"
              class="map-tool"
              :title="t('activities.heatmap.showPanel')"
              :aria-label="t('activities.heatmap.showPanel')"
              @click="panelOpen = true"
            >
              <PanelRightOpen class="size-4" />
            </button>
          </div>
        </div>
        <div
          v-if="(!isDesktop && typeFilter) || tileError || overlayStatus"
          role="status"
          class="absolute top-16 left-4 z-10 flex max-w-64 flex-wrap items-center gap-2 rounded-input bg-card/95 px-2 py-1.5 text-hint max-lg:top-[calc(env(safe-area-inset-top)+6.75rem)]"
        >
          <template v-if="!isDesktop && typeFilter"
            >{{ t(presentActivityType(typeFilter).labelKey)
            }}<button type="button" :aria-label="t('app.close')" @click="typeFilter = ''">
              <X class="size-4" /></button
          ></template>
          <button
            v-if="overlayStatus === 'error'"
            type="button"
            class="flex items-center gap-1"
            @click="retryOverlay"
          >
            {{ t('activities.heatmap.overlay.error') }}
            <span class="text-primary">{{ t('activities.error.retry') }}</span>
          </button>
          <span v-else-if="overlayStatus === 'empty'">{{
            t('activities.heatmap.overlay.empty')
          }}</span>
          <span v-else-if="overlayStatus === 'loading'">{{
            t('activities.heatmap.overlay.loading')
          }}</span>
          <button v-if="tileError" type="button" class="flex items-center gap-1" @click="reconnect">
            {{ t('activities.heatmap.mapError') }}
            <span class="text-primary">{{ t('activities.error.retry') }}</span>
          </button>
        </div>
        <div
          v-if="inspected && pin && elevationMode"
          class="pointer-events-none absolute z-10"
          :style="{ left: pin.x + 'px', top: pin.y + 'px' }"
        >
          <span
            class="absolute -top-1.5 -left-1.5 size-3 rounded-full border-2 border-white bg-primary"
          ></span>
          <span
            class="absolute bottom-3 -translate-x-1/2 rounded-input bg-card px-2 py-1 text-meta whitespace-nowrap tabular-nums"
            >{{ distanceText(inspected.distanceM) }} · {{ altitudeText(inspected.value) }}</span
          >
        </div>

        <div
          class="pointer-events-none absolute inset-x-3 bottom-4 z-10 flex gap-2 lg:left-4"
          :class="[
            compactProfile ? 'items-end' : 'flex-col',
            panelOverMap || chooser ? 'lg:right-[22rem]' : 'lg:right-4',
            dragHeight === null &&
              'transition-[right,bottom] duration-200 motion-reduce:transition-none',
          ]"
          :style="mapFooter"
        >
          <div
            v-if="
              elevationMode && !inGallery && selectedTrack && (isDesktop || sideSheet || !sheetOpen)
            "
            class="dock-profile pointer-events-auto min-w-0 flex-1 rounded-card border border-border/60 bg-card/95"
            :class="compactProfile ? 'px-2 py-1 [&_svg]:h-8 [&_input]:h-8' : 'px-4 py-2'"
          >
            <div v-if="elevation.loading.value" class="flex items-center gap-2 text-meta">
              <Skeleton class="h-6 flex-1" />{{ t('activities.gear.loading') }}
            </div>
            <div
              v-else-if="elevation.failed.value"
              role="alert"
              class="flex items-center justify-between text-meta"
            >
              {{ t('activities.heatmap.errorDescription') }}
              <Button size="sm" @click="elevation.retry">{{ t('activities.error.retry') }}</Button>
            </div>
            <template v-else-if="profile && elevation.data.value">
              <div class="mb-1 flex justify-between text-meta tabular-nums">
                <span>{{ t('activities.track.profile') }}</span><span class="text-primary">{{
                  inspected
                    ? altitudeText(inspected.value)
                    : altitudeText(elevation.data.value.min) +
                      ' – ' +
                      altitudeText(elevation.data.value.max)
                }}</span>
              </div>
              <HeatmapProfile
                :class="compactProfile && '[&>div.absolute]:h-8'"
                :hint="t('activities.heatmap.hint')"
                :reading="t('activities.heatmap.inspect')"
                :heat="false"
                :imperial="units === 'imperial'"
                :position="inspected?.distanceM ?? null"
                :paths="profile.paths"
                :distance-m="elevation.data.value.distanceM"
                @inspect="inspect"
              />
            </template>
            <p v-else class="text-meta" role="status">{{ t('activities.heatmap.noElevation') }}</p>
          </div>
          <div
            v-show="
              isDesktop || (!inGallery && !legendInSheet && showLegend && (sideSheet || !sheetOpen))
            "
            class="map-dock flex w-fit items-center gap-3 rounded-card border border-border/75 bg-card/95 px-3 py-2 lg:pointer-events-auto lg:self-end lg:py-2.5 xl:gap-5"
            :class="isDesktop && timelineVisible && 'lg:w-full'"
          >
            <HeatmapTimeline
              v-if="isDesktop && timelineVisible"
              ref="timeline"
              class="flex-1"
              :format-distance="distanceText"
              @begin="beginScrub"
              @end="endScrub"
              :rides="replayRides"
              :index="replayIndex"
              :playing="replaying"
              :label="replayLabel"
              @seek="onReplayScrub"
              @update:index="onTimelineScrub"
              @toggle="toggleReplay"
            />
            <div
              v-if="isDesktop && timelineVisible"
              class="h-7 w-px shrink-0 bg-border"
              aria-hidden="true"
            />
            <HeatmapLegend
              v-if="!inGallery && showLegend && !legendInSheet"
              :maximum="heatMax"
              :count="heatHit?.count"
            >
              <span
                v-if="hoveredRide"
                class="pointer-events-none absolute start-0 bottom-full mb-5 flex w-max max-w-60 flex-col rounded-input border border-border/60 bg-card/95 px-3 py-2"
              >
                <span class="line-clamp-2 wrap-anywhere text-meta font-medium">{{
                  hoveredRide.name
                }}</span>
                <span class="text-hint">{{ rideDate(hoveredRide, locale) }}</span>
              </span>
            </HeatmapLegend>
            <Skeleton
              v-else-if="buildingGrid && isDesktop"
              class="h-7 w-28"
              role="status"
              :aria-label="t('activities.gear.loading')"
            />
            <div
              v-if="isDesktop && showLegend && !inGallery"
              class="h-7 w-px shrink-0 bg-border"
              aria-hidden="true"
            />
            <div v-show="isDesktop" class="flex shrink-0 items-center">
              <div ref="navigationHost" class="dock-navigation" />
              <button
                class="dock-action"
                type="button"
                :aria-label="t('activities.map.recenter')"
                :title="t(activeCard ? 'activities.map.recenter' : 'activities.heatmap.showAll')"
                @click="recenter"
              >
                <LocateFixed class="size-4" />
              </button>
              <button
                v-if="!inGallery"
                class="dock-action"
                type="button"
                :aria-label="expandTitle"
                :title="expandTitle"
                @click="immersive = !immersive"
              >
                <Minimize2 v-if="immersive" class="size-4" /><Maximize2 v-else class="size-4" />
              </button>
            </div>
          </div>
        </div>
        <AnimatePresence>
          <motion.aside
            v-if="panelOpen || !isDesktop || activeCard || chooser"
            key="map-rides"
            :initial="{ opacity: 0, x: isDesktop ? 16 : 0 }"
            :animate="{ opacity: 1, x: 0 }"
            :exit="{ opacity: 0, x: 16 }"
            :transition="{ duration: 0.2 }"
            class="map-panel-surface absolute z-20 flex flex-col overflow-hidden rounded-card border border-border/80 bg-card/95 max-lg:inset-x-3 max-lg:bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] lg:right-4 lg:w-80"
            :class="[
              panelOpen || chooser ? 'lg:inset-y-4' : 'lg:top-16',
              sideSheet && !sheetOpen && 'overflow-y-auto overscroll-contain',
              dragHeight === null &&
                'transition-[height] duration-200 motion-reduce:transition-none',
            ]"
            :style="panelStyle"
          >
            <button
              v-if="!isDesktop && (!sideSheet || (sheetOpen ? !chooser : activeCard))"
              type="button"
              class="flex h-11 shrink-0 touch-none items-center justify-center"
              :class="sideSheet && !sheetOpen ? 'absolute left-0 top-1 size-11' : 'w-full'"
              :aria-label="t('activities.heatmap.moreOptions')"
              :aria-expanded="sheetOpen"
              @pointerdown="beginSheet"
              @pointermove="moveSheet"
              @pointerup="finishSheet"
              @pointercancel="cancelSheet"
              @click="toggleSheet"
            >
              <ChevronUp
                v-if="sideSheet"
                class="size-4 text-muted-foreground"
                :class="sheetOpen && 'rotate-180'"
              />
              <span v-else class="h-1 w-10 rounded-full bg-muted-foreground/55"></span>
            </button>
            <div
              v-if="
                !chooser &&
                ((panelOpen && isDesktop) || (!isDesktop && (sheetOpen || dragHeight !== null)))
              "
              class="flex shrink-0 items-center justify-between gap-3 px-4 pb-3 lg:pt-4"
            >
              <Segmented
                v-model="panelView"
                block
                size="sm"
                class="panel-tabs rounded-input bg-muted p-1 [&_button]:rounded-md"
                :options="panelViewOptions"
                :label="t('activities.heatmap.view.label')"
              />
              <button
                v-if="isDesktop"
                type="button"
                :title="t('activities.heatmap.hidePanel')"
                :aria-label="t('activities.heatmap.hidePanel')"
                class="inline-flex size-8 shrink-0 items-center justify-center rounded-input text-muted-foreground hover:bg-muted hover:text-foreground"
                @click="panelOpen = false"
              >
                <PanelRightClose class="size-4" />
              </button>
            </div>
            <div
              v-if="!chooser && !inGallery && !activeCard && !(sideSheet && sheetOpen)"
              class="shrink-0"
              :class="sideSheet ? 'px-3 pt-3 pb-2' : 'px-4 pb-3'"
            >
              <button
                type="button"
                class="flex w-full items-center justify-between text-left"
                :class="isDesktop && 'pointer-events-none'"
                :disabled="isDesktop"
                @click="sheetIndex = sheetOpen ? 0 : 2"
              >
                <span class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="flex items-center justify-between gap-2">
                    <span v-if="heroDistance" class="flex items-baseline gap-1.5">
                      <strong
                        class="text-3xl leading-none font-semibold tracking-tight tabular-nums max-[360px]:text-2xl"
                        >{{ heroDistance.value }}</strong><span
                        class="text-meta whitespace-nowrap text-muted-foreground"
                        >{{ heroDistance.unit }}</span
                      >
                    </span>
                    <HeatmapLegend
                      v-if="showLegend && legendInSheet"
                      :maximum="heatMax"
                      :count="heatHit?.count"
                    />
                  </span>
                  <span class="truncate text-hint tabular-nums">{{
                    heroMeta.join(sideSheet ? '·' : '  ·  ')
                  }}</span>
                </span>
                <ChevronUp
                  v-if="!isDesktop"
                  class="size-4 shrink-0 text-muted-foreground"
                  :class="sheetOpen && 'rotate-180'"
                />
              </button>
            </div>
            <div
              v-if="!chooser && activeCard && selectedTrack && !(sideSheet && sheetOpen)"
              class="shrink-0"
              :class="[!panelOpen && 'lg:pt-4', sideSheet ? 'px-2 pt-1 pb-2' : 'px-4 pb-3']"
            >
              <div class="flex items-start justify-between gap-2" :class="sideSheet && 'ps-9'">
                <button
                  type="button"
                  class="min-w-0 text-left max-lg:min-h-11"
                  @click="focusTrack(selectedTrack)"
                >
                  <span class="block truncate text-item-title">{{ selectedTrack.name }}</span>
                  <span class="block truncate text-hint"
                    >{{ rideDate(selectedTrack, locale) }} ·
                    {{ t(presentActivityType(selectedTrack.activityType).labelKey) }}</span
                  >
                </button>
                <RouterLink
                  v-if="selectedDay"
                  :to="{ name: 'training', query: { day: selectedDay } }"
                  class="ms-auto inline-flex h-11 shrink-0 items-center justify-center gap-1 rounded-input px-1.5 text-meta font-medium text-primary hover:bg-primary/10 lg:h-8"
                  @click.capture="rememberMap"
                >
                  <Gauge class="size-4" aria-hidden="true" />{{ t('training.title') }}
                </RouterLink>
                <button
                  type="button"
                  class="inline-flex size-11 lg:size-8 shrink-0 items-center justify-center rounded-input text-muted-foreground hover:bg-muted"
                  :aria-label="t('app.close')"
                  @click="clearSelection"
                >
                  <X class="size-4" />
                </button>
              </div>
              <dl
                class="grid gap-1 tabular-nums [&_dd]:font-medium"
                :class="
                  sideSheet
                    ? 'my-1 grid-cols-[1fr_auto_minmax(max-content,1.1fr)] text-xs'
                    : 'my-2 grid-cols-[1fr_1fr_minmax(max-content,1fr)] text-meta lg:my-3'
                "
              >
                <div>
                  <dt class="text-hint">{{ t('activities.metrics.distance') }}</dt>
                  <dd>{{ distanceText(selectedTrack.distance) }}</dd>
                </div>
                <div>
                  <dt class="text-hint">{{ t('activities.track.gain') }}</dt>
                  <dd>
                    {{
                      selectedTrack.elevationGain !== null
                        ? altitudeText(selectedTrack.elevationGain)
                        : '—'
                    }}
                  </dd>
                </div>
                <div>
                  <dt class="text-hint">{{ t('activities.metrics.avgSpeed') }}</dt>
                  <dd>
                    {{
                      selectedTrack.averageSpeed !== null
                        ? speedText(selectedTrack.averageSpeed)
                        : '—'
                    }}
                  </dd>
                </div>
              </dl>
              <div
                class="grid grid-cols-2 gap-2"
                :class="sideSheet && '[&_a]:px-1 [&_a]:text-xs [&_svg]:hidden'"
              >
                <Button as-child size="sm" class="max-lg:h-11">
                  <RouterLink
                    :to="{
                      name: 'activity',
                      params: { id: selectedTrack.id },
                      query: { replay: '1' },
                    }"
                    @click.capture="rememberMap"
                    ><Play class="size-3.5" />{{ t('activities.heatmap.replayRide') }}</RouterLink
                  >
                </Button>
                <Button as-child variant="secondary" size="sm" class="max-lg:h-11">
                  <RouterLink
                    :to="{ name: 'activity', params: { id: selectedTrack.id } }"
                    @click.capture="rememberMap"
                    >{{ t('activities.heatmap.openActivity') }}<ArrowUpRight class="size-4"
                  /></RouterLink>
                </Button>
              </div>
            </div>
            <HeatmapTimeline
              v-if="!isDesktop && timelineVisible && !(sideSheet && sheetOpen)"
              ref="timeline"
              class="mx-4 mb-3 shrink-0"
              :compact="sideSheet"
              :format-distance="distanceText"
              @begin="beginScrub"
              @end="endScrub"
              :rides="replayRides"
              @seek="onReplayScrub"
              :index="replayIndex"
              :playing="replaying"
              :label="replayLabel"
              @update:index="onTimelineScrub"
              @toggle="toggleReplay"
            />
            <button
              v-if="!isDesktop && inGallery && !sheetOpen"
              type="button"
              class="mx-4 flex items-center justify-between py-3 text-left"
              @click="sheetIndex = 2"
            >
              <span class="flex flex-col gap-1"
                ><strong class="text-2xl"
                  >{{ gallery.totals.value.photos }}
                  {{ t('activities.heatmap.gallery.photos') }}</strong
                ><span class="text-hint">{{ galleryMeta }}</span></span
              ><ChevronUp class="size-4" />
            </button>
            <HeatmapGallery
              v-if="inGallery && ((isDesktop && panelOpen) || (!isDesktop && sheetOpen))"
              :gallery="gallery"
              :loading="photosQuery.isPending.value"
              :error="photosQuery.isError.value"
              :truncated="photosQuery.data.value?.truncated ?? false"
              :format-distance="distanceText"
              @open-photos="openPhotos"
              @import="importOpen = true"
              @retry="() => photosQuery.refetch()"
            />
            <div
              v-if="
                !inGallery &&
                tracks.length &&
                ((isDesktop && (panelOpen || chooser)) ||
                  (!isDesktop && (sheetOpen || dragHeight !== null)))
              "
              class="flex min-h-0 flex-1 flex-col"
              :class="!chooser && 'border-t'"
            >
              <div
                v-if="chooser"
                class="flex shrink-0 items-center justify-between gap-2 pl-4 pr-2 lg:pt-2"
              >
                <span class="text-meta font-medium" role="status"
                  >{{
                    t(
                      chooser.elevation
                        ? 'activities.heatmap.chooseElevation'
                        : 'activities.heatmap.overlapping',
                    )
                  }}
                  · {{ listedTracks.length }}</span
                >
                <button
                  type="button"
                  class="inline-flex size-11 lg:size-9 shrink-0 items-center justify-center rounded-input text-muted-foreground hover:bg-muted"
                  :aria-label="t('app.close')"
                  @click="dismissChooser"
                >
                  <X class="size-4" />
                </button>
              </div>
              <div v-else class="flex items-center justify-between px-4 pt-3 pb-1.5 text-hint">
                <span>{{ t('activities.heatmap.recentTracks') }}</span><span class="tabular-nums">{{
                  tracks.length
                }}</span>
              </div>
              <ul
                :key="chooser ? 'choices' : 'tracks'"
                class="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain px-2 pb-2"
              >
                <li v-for="tr in listedTracks" :key="tr.id">
                  <button
                    type="button"
                    class="group flex w-full items-center gap-3 rounded-input px-2 py-2.5 text-left transition-colors hover:bg-muted"
                    :class="[
                      selectedTrackId === tr.id && 'bg-primary/10',
                      previewId === tr.id && 'bg-primary/10',
                      currentRide?.id === tr.id && 'bg-primary/10',
                      replayIndex !== null && orderOf(tr) > replayIndex && 'opacity-50',
                    ]"
                    :aria-pressed="selectedTrackId === tr.id"
                    @pointerenter="isDesktop && previewTrack(tr.id)"
                    @pointerleave="previewTrack(null)"
                    @focus="isDesktop && previewTrack(tr.id)"
                    @blur="previewTrack(null)"
                    @click="focusTrack(tr)"
                  >
                    <svg
                      v-if="previews.get(tr.id)"
                      viewBox="0 0 40 40"
                      fill="none"
                      aria-hidden="true"
                      class="size-9 shrink-0 rounded-input bg-muted/70 text-primary/80 group-hover:text-primary"
                    >
                      <path
                        :d="previews.get(tr.id)"
                        stroke="currentColor"
                        stroke-width="1.65"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                    <span class="min-w-0 flex-1">
                      <span class="block truncate text-meta font-medium">{{ tr.name }}</span>
                      <span class="block truncate text-hint tabular-nums"
                        >{{ rideDate(tr, locale)
                        }}<template v-if="gallery.photosPerRide.value.get(tr.id)">
                          ·
                          {{
                            t(
                              'activities.heatmap.gallery.photoCount',
                              { count: gallery.photosPerRide.value.get(tr.id)! },
                              gallery.photosPerRide.value.get(tr.id)!,
                            )
                          }}</template
                        ></span
                      >
                    </span>
                    <span
                      class="shrink-0 text-meta tabular-nums"
                      :class="selectedTrackId === tr.id && 'text-primary'"
                      >{{ distanceText(tr.distance) }}</span
                    >
                  </button>
                </li>
              </ul>
            </div>
          </motion.aside>
        </AnimatePresence>
      </div>
    </div>

    <PhotoImportDialog v-model:open="importOpen" />
    <PhotoLightbox
      v-model:index="lightboxIndex"
      :photos="lightboxPhotos"
      :deleting="deletingPhoto"
      @delete="removePhoto"
    />
  </section>
</template>

<style scoped src="../../../components/map/controls.css"></style>
<style scoped>
@reference "../../../assets/main.css";
.map-space {
  background: #030915;
}
.map-space :deep(.maplibregl-marker-covered) {
  visibility: hidden;
}
.mode-strip :deep(button > span),
.panel-tabs :deep(button > span) {
  @apply rounded-md shadow-none;
}
.panel-tabs :deep(button > span) {
  @apply bg-card;
}
.panel-tabs :deep(button[aria-pressed='true']) {
  @apply text-foreground;
}
.heatmap-stage :deep(.maplibregl-ctrl-attrib.maplibregl-compact-show) {
  @apply bg-card/95 text-foreground max-lg:text-micro max-lg:leading-tight;
}
@media (width >= 64rem) {
  .heatmap-stage :deep(.maplibregl-ctrl-attrib.maplibregl-compact-show) {
    @apply bg-card/80 text-micro leading-tight;
  }
  .heatmap-stage :deep(.maplibregl-ctrl-bottom-left) {
    bottom: 5rem;
    left: 0.375rem;
    max-width: calc(100% - 23rem);
  }
  .heatmap-stage:has(.dock-profile) :deep(.maplibregl-ctrl-bottom-left) {
    bottom: 12.5rem;
  }
}
@media (width < 64rem) {
  .heatmap-stage :deep(.maplibregl-ctrl-bottom-left) {
    max-width: calc(100% - max(3.5rem, var(--map-side-width, 0px)) - 0.75rem);
  }
}
.heatmap-stage :deep(.maplibregl-ctrl-attrib-inner a) {
  color: inherit;
}
:global(.dark .heatmap-stage .maplibregl-compact-show .maplibregl-ctrl-attrib-button),
:global(.dark .heatmap-stage .maplibregl-ctrl-icon) {
  filter: invert(1);
}
@media (width < 64rem) {
  .mode-strip,
  .panel-tabs {
    @apply shrink-0 p-0;
  }
  .mode-strip :deep(button),
  .panel-tabs :deep(button) {
    @apply h-11 min-w-11 px-2;
  }
  .mode-strip :deep(button > span),
  .panel-tabs :deep(button > span) {
    @apply inset-1;
  }
  .filter-strip :deep(button) {
    @apply min-w-11;
  }
}
@media (width < 380px) {
  .mode-strip :deep(button) {
    @apply px-1.5;
  }
  .mode-strip :deep(button > span) {
    @apply inset-x-0.5;
  }
}
</style>
