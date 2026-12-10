<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Ellipsis,
  ExternalLink,
  Flame,
  Grid3x3,
  Images,
  Pause,
  Play,
  LocateFixed,
  Maximize2,
  Mountain,
  PanelRightClose,
  PanelRightOpen,
  Route,
  Waypoints,
  X,
} from '@lucide/vue'
import { AnimatePresence, motion } from 'motion-v'
import { kToggle } from 'konsta/vue'
import type {
  ExpressionSpecification,
  GeoJSONSource,
  Map as MapLibreMap,
  MapLayerMouseEvent,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

import type { ActivityType } from '@/features/activities/types'
import type { HeatmapFilters, HeatmapTrack } from '../types'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import MobileList from '@/components/mobile/MobileList.vue'
import MobileListItem from '@/components/mobile/MobileListItem.vue'
import MobileSheet from '@/components/mobile/MobileSheet.vue'
import { Segmented } from '@/components/ui/segmented'
import { Select } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { useTheme } from '@/composables/useTheme'
import { useToasts } from '@/composables/useToasts'
import { useUnitFormat } from '@/composables/useUnitFormat'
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
  buildMapLibreStyle,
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
import HeatmapTimeline from '../components/HeatmapTimeline.vue'
import {
  useExplorerQuery,
  useFootprintPhotosQuery,
  useHeatmapQuery,
} from '../composables/useHeatmapQuery'
import { usePhotoGallery } from '../composables/usePhotoGallery'
import { squareToGeoJson, tileBounds, tilesToGeoJson } from '../utils/explorerTiles'
import {
  buildHeatTraces,
  HEAT_LINE_COLORS,
  heatGridLevel,
  heatLegendCounts,
  type HeatTraces,
} from '../utils/heatLines3d'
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
const typeFilter = ref<ActivityType | ''>(initial.type as ActivityType | '')
const datePreset = ref<HeatmapDatePreset>(initial.range)
const customStart = ref(initial.from)
const customEnd = ref(initial.to)

const renderMode = ref<RenderMode>(initial.mode)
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
      basemap: basemap.value,
      view: panelView.value,
    }),
  ),
)
/** Terrain on or off; the 3D traces lie on the terrain, so that mode starts with it on. */
const is3D = ref(initial.mode === 'lines3d')
/** Footprint dot opacity and size multiplier (points mode). */
const dotOpacity = ref(0.5)
const heatRadius = ref(1)

const selectedTrackId = ref<string | null>(null)

// Desktop: the map fills the viewport and the stats/track panel floats over its
// right edge (collapsible). Below lg the panel flows under the map instead.
const DESKTOP_QUERY = '(min-width: 1024px)'
const isDesktop = ref(typeof window !== 'undefined' && window.matchMedia(DESKTOP_QUERY).matches)
const panelOpen = ref(true)
const panelOverMap = computed(() => isDesktop.value && panelOpen.value)
let desktopMedia: MediaQueryList | null = null
function onDesktopChange(e: MediaQueryListEvent): void {
  isDesktop.value = e.matches
}
const container = ref<HTMLElement | null>(null)
const mapReady = ref(false)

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
const tracks = computed<HeatmapTrack[]>(() => data.value?.tracks ?? [])
const selectedTrack = computed(
  () => tracks.value.find((tr) => tr.id === selectedTrackId.value) ?? null,
)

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

const RENDER_MODES: ReadonlyArray<{ value: RenderMode; labelKey: string }> = [
  { value: 'points', labelKey: 'activities.heatmap.modePoints' },
  { value: 'lines', labelKey: 'activities.heatmap.modeLines' },
  { value: 'lines3d', labelKey: 'activities.heatmap.mode3dLines' },
]

const RENDER_MODE_ICONS = { points: Flame, lines: Route, lines3d: Waypoints } as const

const renderModeOptions = computed(() =>
  RENDER_MODES.map((m) => ({
    value: m.value,
    label: t(m.labelKey),
    icon: RENDER_MODE_ICONS[m.value],
  })),
)
const panelViewOptions = computed(() => [
  { value: 'tracks' as const, label: t('activities.heatmap.view.tracks'), icon: Route },
  { value: 'gallery' as const, label: t('activities.heatmap.view.gallery'), icon: Images },
])
const dateOptions = computed(() =>
  DATE_CHIPS.map((c) => ({ value: c.value, label: t(c.labelKey) })),
)
/** Phone map settings sheet. */
const moreOpen = ref(false)
/** Phone bottom sheet: collapsed shows totals and the timeline, expanded adds filters and rides. */
const sheetOpen = ref(false)
let unregisterSheetBack: (() => void) | null = null
watch(
  () => !isDesktop.value && sheetOpen.value,
  (active) => {
    unregisterSheetBack?.()
    unregisterSheetBack = active
      ? registerBackHandler(() => {
          sheetOpen.value = false
          return true
        })
      : null
  },
)
onBeforeUnmount(() => {
  unregisterSheetBack?.()
  unregisterSheetBack = null
})
let sheetDragY: number | null = null
let sheetDragged = false
function onSheetPointerDown(event: PointerEvent): void {
  sheetDragY = event.clientY
  sheetDragged = false
}
/** A flick up opens the sheet and a flick down closes it; taps toggle in {@link onSheetClick}. */
function onSheetPointerUp(event: PointerEvent): void {
  if (sheetDragY === null) return
  const dy = event.clientY - sheetDragY
  sheetDragY = null
  if (dy < -24) {
    sheetDragged = true
    sheetOpen.value = true
  } else if (dy > 24) {
    sheetDragged = true
    sheetOpen.value = false
  }
}
/** Toggles the sheet on tap/keyboard activation without mutating layout before click fires. */
function onSheetClick(): void {
  if (sheetDragged) {
    sheetDragged = false
    return
  }
  sheetOpen.value = !sheetOpen.value
}
/** Label of the active date range, shown on the phone range picker. */
const rangeLabel = computed(
  () => dateOptions.value.find((option) => option.value === datePreset.value)?.label ?? '',
)
const basemapOptions = computed(() =>
  BASEMAP_PRESETS.map((p) => ({ value: p.id, label: t(p.labelKey) })),
)
/** Basemap as a v-model: switching restyles the map through {@link setBasemap}. */
const basemapModel = computed<BasemapId>({
  get: () => basemap.value,
  set: (next) => setBasemap(next),
})

/** Ride start as epoch ms: what the timeline replay filters on. */
function trackTime(tr: HeatmapTrack): number {
  const ms = tr.startTime ? Date.parse(tr.startTime) : NaN
  return Number.isFinite(ms) ? ms : 0
}

function buildLineGeoJson(): GeoJSON.FeatureCollection<
  GeoJSON.LineString,
  { id: string; name: string; t: number }
> {
  return {
    type: 'FeatureCollection',
    features: tracks.value.map((tr) => ({
      type: 'Feature',
      properties: { id: tr.id, name: tr.name, t: trackTime(tr) },
      geometry: { type: 'LineString', coordinates: tr.points },
    })),
  }
}

function buildPointsGeoJson(): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = []
  for (const tr of tracks.value) {
    const startMs = trackTime(tr)
    for (const coord of tr.points) {
      features.push({
        type: 'Feature',
        properties: { t: startMs },
        geometry: { type: 'Point', coordinates: coord },
      })
    }
  }
  return { type: 'FeatureCollection', features }
}

/** Keeps fitted tracks clear of the floating toolbar and, on desktop, the side panel. */
function tracksPadding(): { top: number; bottom: number; left: number; right: number } {
  return {
    // Phones: clear the status bar and title, the tool strip on the right, and the bottom nav
    // with the collapsed sheet (totals + timeline) above it.
    top: isDesktop.value ? 72 : 110,
    bottom: isDesktop.value ? 48 : inGallery.value ? 470 : 280,
    left: isDesktop.value ? 48 : 28,
    right: panelOverMap.value ? 360 : isDesktop.value ? 48 : 68,
  }
}

function tracksBounds(
  targetTracks: readonly HeatmapTrack[],
): [[number, number], [number, number]] | null {
  return coordinateBounds(targetTracks.flatMap((tr) => tr.points))
}

function fitAllTracks(targetTracks: readonly HeatmapTrack[] = tracks.value): void {
  const bounds = tracksBounds(targetTracks)
  if (!map || !bounds) return
  map.fitBounds(bounds, {
    padding: tracksPadding(),
    pitch: tilted() ? 52 : 0,
    duration: 650,
  })
}

/** Terrain and the 3D traces both look at the map at an angle. */
function tilted(): boolean {
  return is3D.value || renderMode.value === 'lines3d'
}

function focusTrack(tr: HeatmapTrack): void {
  selectedTrackId.value = tr.id
  syncSelectedLayer()
  fitAllTracks([tr])
}

/** Rides drawn on top: the selected ride, or in the gallery the selected group's rides. */
const highlightedTracks = computed<HeatmapTrack[]>(() => {
  if (!inGallery.value) return selectedTrack.value ? [selectedTrack.value] : []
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
    features: highlightedTracks.value.map((tr) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: tr.points },
    })),
  }
  src?.setData(geo)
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
    map.addSource('heatmap-lines', { type: 'geojson', data: lineGeo })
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
        'line-width': 7,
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
      data: { type: 'FeatureCollection', features: [] },
    })
    map.addLayer({
      id: 'heatmap-selected-line',
      type: 'line',
      source: 'heatmap-selected',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-width': 4,
        'line-opacity': 0.98,
      },
    })
  }

  applyRenderPaint()
  applyReplayFilter()
  syncSelectedLayer()
  syncHeatTracesLayer()
}

// --- 3D traces: rides draped on the terrain, coloured by how often each stretch was ridden ---
/** Traces already built for the current tracks, by grid level. */
let heatTracesCache: { tracks: readonly HeatmapTrack[]; byLevel: Map<number, HeatTraces> } | null =
  null
const heatTraces = ref<HeatTraces | null>(null)
/** Rides along the trace under the pointer. */
const hoveredCount = ref<number | null>(null)
const LEGEND_STOPS = [0, 0.5, 1] as const
const legendCounts = computed(() => heatLegendCounts(heatTraces.value?.maxCount ?? 0, LEGEND_STOPS))
const legendGradient = `linear-gradient(to right, ${HEAT_LINE_COLORS.map(
  ([at, color]) => `${color} ${at * 100}%`,
).join(', ')})`
/** Glow under the busiest stretches, and the coloured trace on top. */
const HEAT_TRACE_LAYERS = ['heat-traces-glow', 'heat-traces'] as const

function heatTracesFor(level: number): HeatTraces {
  if (heatTracesCache?.tracks !== tracks.value) {
    heatTracesCache = { tracks: tracks.value, byLevel: new Map() }
  }
  let built = heatTracesCache.byLevel.get(level)
  if (!built) {
    built = buildHeatTraces(
      tracks.value.map((tr) => tr.points),
      level,
    )
    heatTracesCache.byLevel.set(level, built)
  }
  return built
}

/** Builds (or reuses) the traces for the current zoom and shows them in 3D traces mode only. */
function syncHeatTracesLayer(): void {
  if (!map || !styleReady) return
  if (renderMode.value !== 'lines3d') {
    for (const id of HEAT_TRACE_LAYERS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none')
    }
    return
  }
  const built = heatTracesFor(heatGridLevel(map.getZoom()))
  const lineSrc = map.getSource('heat-traces') as GeoJSONSource | undefined
  if (!lineSrc) {
    map.addSource('heat-traces', { type: 'geojson', data: built.lines })
    const color = [
      'interpolate',
      ['linear'],
      ['get', 'level'],
      ...HEAT_LINE_COLORS.flat(),
    ] as ExpressionSpecification
    // Only the busiest stretches glow: the share of the top count, squared back from `level`.
    const share: ExpressionSpecification = ['^', ['get', 'level'], 2]
    map.addLayer({
      id: 'heat-traces-glow',
      type: 'line',
      source: 'heat-traces',
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'level'] },
      paint: {
        'line-color': color,
        'line-width': byZoom([
          [8, 6],
          [12, 12],
          [15, 18],
        ]),
        'line-blur': byZoom([
          [8, 4],
          [12, 8],
          [15, 12],
        ]),
        'line-opacity': ['interpolate', ['linear'], share, 0.4, 0, 1, 0.8],
      },
    })
    map.addLayer({
      id: 'heat-traces',
      type: 'line',
      source: 'heat-traces',
      layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'level'] },
      paint: {
        'line-color': color,
        'line-width': byZoom([
          [8, 1.2],
          [12, 2.2],
          [15, 4],
        ]),
        'line-opacity': 0.95,
      },
    })
  } else if (heatTraces.value !== built) {
    lineSrc.setData(built.lines)
  }
  heatTraces.value = built
  for (const id of HEAT_TRACE_LAYERS) map.setLayoutProperty(id, 'visibility', 'visible')
}

function onHeatTraceHover(e: MapLayerMouseEvent): void {
  const count = e.features?.[0]?.properties?.count
  hoveredCount.value = typeof count === 'number' ? count : null
}

let was3DBeforeLines3d: boolean | null = null

// The traces lie on the terrain: entering the mode turns the terrain on and tilts the map,
// and leaving the mode restores the prior 2D/3D state unless the user toggled 3D manually.
watch(renderMode, (mode, previous) => {
  hoveredCount.value = null
  if (mode === 'lines3d') {
    stopReplay()
    replayIndex.value = null
  }
  syncPointsLayer()
  syncHeatTracesLayer()
  if (!map) return
  if (mode === 'lines3d') {
    if (previous !== 'lines3d') {
      was3DBeforeLines3d = is3D.value
    }
    if (!is3D.value) {
      is3D.value = true
      if (styleReady) applyTerrain(map, true, 1.5)
      map.easeTo({ pitch: 55, bearing: -20, duration: 600 })
    } else if (map.getPitch() < 20) {
      map.easeTo({ pitch: 55, bearing: -20, duration: 600 })
    }
  } else if (previous === 'lines3d') {
    const prior3D = was3DBeforeLines3d
    was3DBeforeLines3d = null
    if (prior3D === false && is3D.value) {
      is3D.value = false
      if (styleReady) applyTerrain(map, false, 1.5)
      map.easeTo({ pitch: 0, bearing: 0, duration: 500 })
    } else if (!is3D.value) {
      map.easeTo({ pitch: 0, bearing: 0, duration: 500 })
    }
  }
})

/** A linear zoom-interpolated expression from `[zoom, value]` stops. */
function byZoom(stops: readonly (readonly [number, number])[]): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], ...stops.flat()] as ExpressionSpecification
}

/** Reads an app theme token, so map layers follow the light/dark palette. */
function themeToken(name: '--primary' | '--foreground'): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#1d9e75'
}

function applyRenderPaint(): void {
  if (!map || !styleReady) return
  const points = renderMode.value === 'points'
  // Only line mode draws the brand-coloured tracks; the other modes keep them as a click target.
  const lines = renderMode.value === 'lines'
  const brand = themeToken('--primary')
  // The gallery puts the photos first: the rides fade back, further when a group is picked.
  const fade = !inGallery.value ? 1 : gallery.selectedGroup.value ? 0.25 : 0.45
  if (map.getLayer('footprint-dots')) map.setPaintProperty('footprint-dots', 'circle-color', brand)
  if (map.getLayer('heatmap-tracks-glow')) {
    map.setPaintProperty('heatmap-tracks-glow', 'line-color', brand)
  }
  if (map.getLayer('heatmap-tracks-core')) {
    map.setPaintProperty('heatmap-tracks-core', 'line-color', brand)
  }
  if (map.getLayer('heatmap-selected-line')) {
    map.setPaintProperty('heatmap-selected-line', 'line-color', themeToken('--foreground'))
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
    // Always laid out so a click still picks a track; transparent (a wide hit
    // area) under the footprint dots. Line mode draws every track thin and
    // translucent, so roads ridden often build up into bright lines.
    map.setPaintProperty(
      'heatmap-tracks-core',
      'line-width',
      !lines
        ? 10
        : byZoom([
            [8, 1],
            [12, 2],
            [15, 3.5],
          ]),
    )
    map.setPaintProperty('heatmap-tracks-core', 'line-opacity', lines ? 0.4 * fade : 0)
  }
}

function toggle3D(): void {
  was3DBeforeLines3d = null
  is3D.value = !is3D.value
  // Before the style loads, the `style.load` handler applies the new state.
  if (!map || !styleReady) return
  applyTerrain(map, is3D.value, 1.5)
  map.easeTo(tilted() ? { pitch: 54, duration: 500 } : { pitch: 0, bearing: 0, duration: 500 })
}

function setBasemap(next: BasemapId): void {
  if (basemap.value === next) return
  basemap.value = next
  if (!map) return
  styleReady = false
  map.setStyle(buildMapLibreStyle(next, is3D.value, 1.5, config.value.map.tileUrl))
}

async function initMap(): Promise<void> {
  if (map || !container.value) return
  const maplibregl = await loadMapLibre()
  if (!container.value) return

  styleReady = false
  map = new maplibregl.Map({
    container: container.value,
    style: buildMapLibreStyle(basemap.value, is3D.value, 1.5, config.value.map.tileUrl),
    center: [104.1, 35.8],
    zoom: 3.5,
    // Tracks fetched before the map is created frame the first paint directly.
    bounds: tracksBounds(tracks.value) ?? undefined,
    fitBoundsOptions: { padding: tracksPadding() },
    // The wheel zooms the map directly at every width, with no modifier key.
    maxPitch: 75,
    attributionControl: false,
  })
  // Controls on the left: the right edge belongs to the floating panel.
  // Phones rotate and tilt with gestures; the zoom/compass buttons would sit under the bottom nav.
  if (isDesktop.value) {
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-left')
  }
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left')
  collapseCompactAttribution(map)

  photoLayer = new PhotoMarkerLayer(
    maplibregl,
    map,
    { onPhoto: openPhoto, onCluster: openCluster },
    {
      photo: t('activities.heatmap.photos.openPhoto'),
      cluster: (count) => t('activities.heatmap.photos.clusterLabel', { count }),
    },
  )

  map.on('click', 'heatmap-tracks-core', (e) => {
    const id = e.features?.[0]?.properties?.id
    if (typeof id === 'string') {
      selectedTrackId.value = id
      syncSelectedLayer()
    }
  })
  map.on('mouseenter', 'heatmap-tracks-core', () => {
    if (map) map.getCanvas().style.cursor = 'pointer'
  })
  map.on('mouseleave', 'heatmap-tracks-core', () => {
    if (map) map.getCanvas().style.cursor = ''
  })

  // One grid per whole zoom step: crossing a step re-counts the rides at the new cell size.
  map.on('zoomend', syncHeatTracesLayer)
  for (const id of HEAT_TRACE_LAYERS) {
    map.on('mousemove', id, onHeatTraceHover)
    map.on('mouseleave', id, () => {
      hoveredCount.value = null
    })
  }

  map.on('style.load', () => {
    const firstLoad = !mapReady.value
    pointsDataTracks = null
    styleReady = true
    mapReady.value = true
    if (map) applyTerrain(map, is3D.value, 1.5)
    syncHeatmapLayers()
    // A style change drops every source, the photo source included.
    syncPhotoLayer()
    syncExplorerLayer()
    // Tracks that arrived while the first style was loading were not fitted by the `tracks` watcher.
    if (firstLoad && tracks.value.length > 0) {
      fitAllTracks()
    }
  })
}

onMounted(() => {
  desktopMedia = window.matchMedia(DESKTOP_QUERY)
  desktopMedia.addEventListener('change', onDesktopChange)
  isDesktop.value = desktopMedia.matches
  void initMap()
})

// Opening/closing the panel changes the free map area: reframe what was in view.
watch(panelOverMap, () => {
  fitAllTracks(selectedTrack.value ? [selectedTrack.value] : tracks.value)
})

// --- Explorer tiles: zoom-14 tiles the rides passed through ---
const explorerQuery = useExplorerQuery(filters)
const explorer = computed(() => explorerQuery.data.value ?? null)
const showExplorer = ref(false)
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
  const brand = themeToken('--primary')
  map.setPaintProperty('explorer-fill', 'fill-color', brand)
  map.setPaintProperty('explorer-grid', 'line-color', brand)
  map.setPaintProperty('explorer-square-line', 'line-color', themeToken('--foreground'))
  for (const id of EXPLORER_LAYERS) {
    map.setLayoutProperty(id, 'visibility', showExplorer.value ? 'visible' : 'none')
  }
}

watch([explorer, showExplorer, useTheme().theme], syncExplorerLayer, { flush: 'post' })

/** Shows the explorer layer and frames the largest explored square. */
function focusMaxSquare(): void {
  const sq = explorer.value?.square
  if (!map || !sq) return
  showExplorer.value = true
  const [w, s, e, n] = tileBounds(sq.x, sq.y, explorer.value!.zoom, sq.size)
  map.fitBounds(
    [
      [w, s],
      [e, n],
    ],
    { padding: tracksPadding(), duration: 650 },
  )
}

// --- Timeline replay: rides appear in date order ---
const REPLAY_LAYERS = ['footprint-dots', 'heatmap-tracks-glow', 'heatmap-tracks-core'] as const
/** Ride start times, oldest first: the steps of the timeline. */
const replayTimes = computed(() =>
  tracks.value
    .map(trackTime)
    .filter((ms) => ms > 0)
    .sort((a, b) => a - b),
)
/** Timeline position (index into {@link replayTimes}); `null` shows every ride. */
const replayIndex = ref<number | null>(null)
const replaying = ref(false)
let replayFrame = 0

const replayCutoff = computed(() =>
  replayIndex.value === null ? null : (replayTimes.value[replayIndex.value] ?? null),
)
const replayLabel = computed(() => {
  const cutoff = replayCutoff.value
  const count = replayIndex.value === null ? replayTimes.value.length : replayIndex.value + 1
  const last = cutoff ?? replayTimes.value[replayTimes.value.length - 1]
  const date = last
    ? new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }).format(last)
    : ''
  return t('activities.heatmap.replay.until', { date, count })
})

function applyReplayFilter(): void {
  if (!map || !styleReady) return
  const cutoff = replayCutoff.value
  const filter: ExpressionSpecification | null =
    cutoff === null ? null : ['<=', ['get', 't'], cutoff]
  for (const id of REPLAY_LAYERS) {
    if (map.getLayer(id)) map.setFilter(id, filter)
  }
}

watch(replayCutoff, applyReplayFilter)

function stopReplay(): void {
  replaying.value = false
  cancelAnimationFrame(replayFrame)
}

/** Plays the rides in date order over a few seconds, then leaves them all shown. */
function toggleReplay(): void {
  if (replaying.value) {
    stopReplay()
    return
  }
  const total = replayTimes.value.length
  if (total < 2) return
  const startIndex =
    replayIndex.value === null || replayIndex.value >= total - 1 ? 0 : replayIndex.value
  const durationMs = Math.min(15_000, Math.max(4_000, total * 250))
  const startedAt = performance.now()
  replaying.value = true
  replayIndex.value = startIndex
  const step = (now: number) => {
    if (!replaying.value) return
    const progress = Math.min(1, (now - startedAt) / durationMs)
    replayIndex.value = Math.round(startIndex + (total - 1 - startIndex) * progress)
    if (progress < 1) {
      replayFrame = requestAnimationFrame(step)
    } else {
      replaying.value = false
      replayIndex.value = null
    }
  }
  replayFrame = requestAnimationFrame(step)
}

/** Phone timeline scrub: jump to a ride index, or `null` to show every ride. */
function onTimelineScrub(index: number | null): void {
  stopReplay()
  replayIndex.value = index
}

function onReplayScrub(event: Event): void {
  stopReplay()
  const value = Number((event.target as HTMLInputElement).value)
  replayIndex.value = value >= replayTimes.value.length - 1 ? null : value
}

// New data (another filter) restarts the timeline at "everything shown".
watch(tracks, () => {
  stopReplay()
  replayIndex.value = null
})

// --- Photo layer: geotagged photos where they were taken ---
const queryClient = useQueryClient()
const showPhotos = ref(true)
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
  map.fitBounds(bounds, {
    padding: tracksPadding(),
    pitch: tilted() ? 52 : 0,
    maxZoom: 13,
    duration: 650,
  })
}

watch(gallery.selectedGroup, (group, previous) => {
  syncSelectedLayer()
  applyRenderPaint()
  if (group) fitGroup()
  else if (previous) fitAllTracks()
})

// Each view keeps its own pick: the ride card belongs to the rides view, a group to the gallery.
watch(panelView, () => {
  selectedTrackId.value = null
  gallery.selectedId.value = null
  syncSelectedLayer()
  applyRenderPaint()
})

function clearSelection(): void {
  selectedTrackId.value = null
  syncSelectedLayer()
}

// Phones: picking a ride (on the map or in the list) folds the sheet so the ride stays in view.
watch(selectedTrackId, (id) => {
  if (id && !isDesktop.value) sheetOpen.value = false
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
        ? t('activities.heatmap.totalsLine', { count: tracks.value.length }, tracks.value.length)
        : stat.unit
          ? `${stat.value} ${stat.unit}`
          : stat.value,
    ),
)
watch(tracks, (next) => {
  if (selectedTrackId.value && !next.some((tr) => tr.id === selectedTrackId.value)) {
    selectedTrackId.value = null
  }
  if (map && styleReady) {
    syncHeatmapLayers()
    if (next.length > 0) {
      fitAllTracks(next)
    }
  }
})

watch([renderMode, dotOpacity, heatRadius, useTheme().theme], applyRenderPaint, { flush: 'post' })

onBeforeUnmount(() => {
  stopReplay()
  desktopMedia?.removeEventListener('change', onDesktopChange)
  photoLayer?.clear()
  photoLayer = null
  styleReady = false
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

function formatTrackDate(iso: string | null): string {
  if (!iso) return ''
  return iso.slice(0, 10)
}
</script>

<template>
  <section class="flex flex-col gap-3">
    <h1 class="sr-only">{{ t('activities.heatmap.title') }}</h1>

    <!-- Map stage: the whole phone screen, under the status bar and the floating bottom nav;
         fills the viewport on desktop, the panel floats over its right edge. -->
    <div class="relative -mx-3 -mt-3 lg:mx-0 lg:mt-0">
      <div
        class="relative isolate h-svh min-h-[420px] w-full overflow-hidden heatmap-stage bg-muted lg:h-[calc(100svh-5.25rem)] lg:min-h-[560px] lg:rounded-card lg:border"
      >
        <div ref="container" class="size-full" />

        <!-- Error overlay -->
        <div
          v-if="heatmapQuery.isError.value"
          class="absolute inset-0 z-30 flex items-center justify-center bg-background/60 p-6 backdrop-blur-sm"
        >
          <ErrorState
            :title="t('activities.heatmap.errorTitle')"
            :description="t('activities.heatmap.errorDescription')"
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

        <!-- Floating toolbar (desktop), one row: drawing mode, date range, terrain and basemap,
             layers. It only wraps when the map is too narrow for the row. -->
        <div
          v-if="isDesktop"
          class="pointer-events-none absolute top-3 left-3 z-20 flex flex-wrap items-start gap-1.5 transition-[right] duration-300"
          :class="panelOverMap ? 'right-[calc(20rem+1.5rem)]' : isDesktop ? 'right-14' : 'right-3'"
        >
          <div class="glass glass-liquid pointer-events-auto rounded-full p-0.5">
            <Segmented
              v-model="renderMode"
              size="xs"
              :options="renderModeOptions"
              :label="t('activities.heatmap.modeLabel')"
            />
          </div>

          <div class="glass glass-liquid pointer-events-auto rounded-full p-0.5">
            <Segmented
              v-model="datePreset"
              size="xs"
              :options="dateOptions"
              :label="t('activities.heatmap.rangeLabel')"
            />
          </div>

          <div
            class="glass glass-liquid pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full p-0.5 [scrollbar-width:none]"
          >
            <button
              type="button"
              class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap transition-colors"
              :class="
                is3D
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              "
              :aria-pressed="is3D"
              @click="toggle3D"
            >
              <Mountain class="size-3.5" aria-hidden="true" />
              {{ is3D ? t('activities.map3d.mode3d') : t('activities.map3d.mode2d') }}
            </button>
            <Segmented
              v-model="basemapModel"
              class="shrink-0"
              size="xs"
              :options="basemapOptions"
              :label="t('activities.heatmap.basemapLabel')"
            />
          </div>

          <div
            class="glass glass-liquid pointer-events-auto flex max-w-full items-center gap-0.5 rounded-full p-0.5"
          >
            <button
              type="button"
              class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap transition-colors"
              :class="
                showExplorer
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              "
              :aria-pressed="showExplorer"
              @click="showExplorer = !showExplorer"
            >
              <Grid3x3 class="size-3.5" aria-hidden="true" />
              {{ t('activities.heatmap.explorer.layer') }}
            </button>
            <button
              type="button"
              class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap transition-colors"
              :class="
                showPhotos
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              "
              :aria-pressed="showPhotos"
              @click="showPhotos = !showPhotos"
            >
              <Images class="size-3.5" aria-hidden="true" />
              {{ t('activities.heatmap.photos.layer') }}
              <span v-if="photos.length > 0" class="tabular-nums opacity-80">{{
                photos.length
              }}</span>
            </button>
            <button
              v-if="tracks.length > 0"
              type="button"
              class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
              :title="t('activities.map.recenter')"
              :aria-label="t('activities.map.recenter')"
              @click="fitAllTracks()"
            >
              <LocateFixed class="size-4" aria-hidden="true" />
            </button>
          </div>

          <div
            v-if="datePreset === 'custom'"
            class="glass glass-liquid pointer-events-auto flex flex-wrap items-end gap-2 rounded-2xl px-3 py-2"
          >
            <div class="flex flex-col gap-1">
              <Label for="heatmap-start" class="text-xs">{{
                t('activities.list.filters.fromDate')
              }}</Label>
              <Input id="heatmap-start" v-model="customStart" type="date" class="h-7 w-36" />
            </div>
            <div class="flex flex-col gap-1">
              <Label for="heatmap-end" class="text-xs">{{
                t('activities.list.filters.toDate')
              }}</Label>
              <Input id="heatmap-end" v-model="customEnd" type="date" class="h-7 w-36" />
            </div>
          </div>
        </div>

        <!-- Phones: title and range float over the map top, the frequent tools sit in a side
             strip and the rest of the layer settings live under "more". -->
        <template v-else>
          <div
            class="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-3 bg-gradient-to-b from-background/80 via-background/35 to-transparent px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-10"
          >
            <div class="min-w-0">
              <p class="flex items-center gap-1.5 text-[15px] font-medium text-foreground">
                <Flame class="size-4 text-primary" aria-hidden="true" />
                {{ t('nav.heatmap') }}
              </p>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger
                class="glass pointer-events-auto inline-flex h-8 shrink-0 items-center gap-1 rounded-full ps-3 pe-2 text-meta text-foreground focus:outline-none"
                :aria-label="t('activities.heatmap.rangeLabel')"
              >
                {{ rangeLabel }}
                <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="min-w-36">
                <DropdownMenuItem
                  v-for="option in dateOptions"
                  :key="option.value"
                  :class="{ 'text-primary': option.value === datePreset }"
                  @select="datePreset = option.value"
                >
                  {{ option.label }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div
            v-if="datePreset === 'custom'"
            class="glass absolute inset-x-4 top-[calc(env(safe-area-inset-top)+4.25rem)] z-20 flex items-end gap-2 rounded-2xl px-3 py-2"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <Label for="heatmap-start-m" class="text-xs">{{
                t('activities.list.filters.fromDate')
              }}</Label>
              <Input id="heatmap-start-m" v-model="customStart" type="date" class="h-8 w-full" />
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <Label for="heatmap-end-m" class="text-xs">{{
                t('activities.list.filters.toDate')
              }}</Label>
              <Input id="heatmap-end-m" v-model="customEnd" type="date" class="h-8 w-full" />
            </div>
          </div>

          <div
            class="glass absolute right-3 z-20 flex flex-col items-center gap-0.5 rounded-full p-1"
            :class="
              datePreset === 'custom'
                ? 'top-[calc(env(safe-area-inset-top)+9rem)]'
                : 'top-[calc(env(safe-area-inset-top)+3.75rem)]'
            "
          >
            <button
              type="button"
              class="inline-flex size-10 items-center justify-center rounded-full transition-colors"
              :class="is3D ? 'text-primary' : 'text-foreground'"
              :aria-pressed="is3D"
              :aria-label="is3D ? t('activities.map3d.mode3d') : t('activities.map3d.mode2d')"
              @click="toggle3D"
            >
              <Mountain class="size-[18px]" :stroke-width="1.75" aria-hidden="true" />
            </button>
            <span class="h-px w-5 bg-foreground/10" aria-hidden="true" />
            <button
              v-if="tracks.length > 0"
              type="button"
              class="inline-flex size-10 items-center justify-center rounded-full text-foreground"
              :aria-label="t('activities.map.recenter')"
              @click="fitAllTracks()"
            >
              <Maximize2 class="size-[18px]" :stroke-width="1.75" aria-hidden="true" />
            </button>
            <span v-if="tracks.length > 0" class="h-px w-5 bg-foreground/10" aria-hidden="true" />
            <button
              type="button"
              class="inline-flex size-10 items-center justify-center rounded-full text-foreground"
              :aria-label="t('activities.heatmap.moreOptions')"
              @click="moreOpen = true"
            >
              <Ellipsis class="size-[18px]" :stroke-width="1.75" aria-hidden="true" />
            </button>
          </div>
        </template>

        <!-- Phone map settings: drawing mode, basemap and overlay layers. -->
        <MobileSheet
          v-if="!isDesktop"
          v-model:open="moreOpen"
          :title="t('activities.heatmap.moreOptions')"
        >
          <div class="flex flex-col gap-4 px-4 pt-2 pb-1">
            <div class="flex flex-col gap-1.5">
              <span class="text-hint">{{ t('activities.heatmap.modeLabel') }}</span>
              <Segmented
                v-model="renderMode"
                block
                :options="renderModeOptions"
                :label="t('activities.heatmap.modeLabel')"
              />
            </div>
            <div class="flex flex-col gap-1.5">
              <span class="text-hint">{{ t('activities.heatmap.basemapLabel') }}</span>
              <Segmented
                v-model="basemapModel"
                block
                :options="basemapOptions"
                :label="t('activities.heatmap.basemapLabel')"
              />
            </div>
            <MobileList>
              <MobileListItem label :title="t('activities.heatmap.explorer.layer')">
                <template #media>
                  <Grid3x3 class="size-5 text-muted-foreground" aria-hidden="true" />
                </template>
                <template #after>
                  <kToggle
                    component="div"
                    :checked="showExplorer"
                    @change="showExplorer = !showExplorer"
                  />
                </template>
              </MobileListItem>
              <MobileListItem label :title="t('activities.heatmap.photos.layer')">
                <template #media>
                  <Images class="size-5 text-muted-foreground" aria-hidden="true" />
                </template>
                <template #after>
                  <span v-if="photos.length > 0" class="me-3 text-hint tabular-nums">{{
                    photos.length
                  }}</span>
                  <kToggle
                    component="div"
                    :checked="showPhotos"
                    @change="showPhotos = !showPhotos"
                  />
                </template>
              </MobileListItem>
            </MobileList>
          </div>
        </MobileSheet>

        <!-- Timeline replay: rides appear in date order. -->
        <div
          v-if="replayTimes.length >= 2 && renderMode !== 'lines3d'"
          class="glass glass-liquid absolute bottom-3 left-14 z-20 flex items-center gap-2 rounded-full py-1 ps-1 pe-3 transition-[right] duration-300 max-lg:hidden"
          :class="panelOverMap ? 'right-[calc(20rem+1.5rem)]' : 'right-3'"
        >
          <button
            type="button"
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[0_4px_14px_-4px_var(--primary)] transition-transform active:scale-95"
            :aria-label="
              replaying ? t('activities.heatmap.replay.pause') : t('activities.heatmap.replay.play')
            "
            @click="toggleReplay"
          >
            <Pause v-if="replaying" class="size-4" aria-hidden="true" />
            <Play v-else class="size-4 translate-x-px" aria-hidden="true" />
          </button>
          <input
            type="range"
            min="0"
            :max="replayTimes.length - 1"
            step="1"
            :value="replayIndex ?? replayTimes.length - 1"
            class="min-w-0 flex-1 accent-primary"
            :aria-label="t('activities.heatmap.replay.scrub')"
            @input="onReplayScrub"
          />
          <span class="hidden shrink-0 text-hint tabular-nums sm:inline">{{ replayLabel }}</span>
        </div>

        <!-- 3D traces legend: colour and glow stand for the ride count. -->
        <div
          v-if="renderMode === 'lines3d' && heatTraces && heatTraces.maxCount > 0"
          class="glass glass-liquid pointer-events-none absolute top-[calc(env(safe-area-inset-top)+6.5rem)] left-3 z-20 flex w-56 flex-col gap-1.5 rounded-2xl px-3 py-2 lg:top-auto lg:bottom-3 lg:left-14"
          role="status"
        >
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-caption">{{ t('activities.heatmap.lines3d.legendTitle') }}</span>
            <span v-if="hoveredCount !== null" class="text-meta font-semibold tabular-nums">
              {{ t('activities.heatmap.lines3d.hovered', { count: hoveredCount }) }}
            </span>
          </div>
          <div class="h-2 rounded-full" :style="{ background: legendGradient }" />
          <div class="flex justify-between text-hint tabular-nums">
            <span v-for="(count, i) in legendCounts" :key="i">{{ count }}</span>
          </div>
          <p class="text-hint">{{ t('activities.heatmap.lines3d.legendHint') }}</p>
        </div>

        <!-- Re-open the panel (desktop, when collapsed). -->
        <button
          v-if="isDesktop && !panelOpen"
          type="button"
          class="glass glass-liquid absolute top-3 right-3 z-20 inline-flex size-9 items-center justify-center rounded-full text-foreground"
          :title="t('activities.heatmap.showPanel')"
          :aria-label="t('activities.heatmap.showPanel')"
          @click="panelOpen = true"
        >
          <PanelRightOpen class="size-4" aria-hidden="true" />
        </button>
      </div>

      <!-- Stats + tracks panel: floats over the map on desktop, flows below it on mobile. -->
      <AnimatePresence>
        <motion.aside
          v-if="panelOpen || !isDesktop"
          key="heatmap-panel"
          :initial="isDesktop ? { opacity: 0, x: 24, scale: 0.98 } : { opacity: 0, y: 12 }"
          :animate="{ opacity: 1, x: 0, y: 0, scale: 1 }"
          :exit="{ opacity: 0, x: 24, scale: 0.98 }"
          :transition="{ type: 'spring', bounce: 0.2, duration: 0.45 }"
          class="glass flex flex-col overflow-hidden rounded-2xl max-lg:fixed max-lg:inset-x-3 max-lg:bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] max-lg:z-30 max-lg:rounded-[24px] lg:absolute lg:top-3 lg:right-3 lg:bottom-3 lg:z-20 lg:w-80"
          :class="!isDesktop && sheetOpen && 'max-h-[62svh] overflow-y-auto'"
        >
          <!-- Phone peek: grab handle, the period's totals and the riding timeline. -->
          <div v-if="!isDesktop" class="flex flex-col gap-3 px-4 pt-2 pb-3">
            <button
              type="button"
              class="-mx-4 -mt-2 -mb-1 flex touch-none justify-center px-4 pt-2 pb-1"
              :aria-expanded="sheetOpen"
              :aria-label="t('activities.heatmap.moreOptions')"
              @pointerdown="onSheetPointerDown"
              @pointerup="onSheetPointerUp"
              @pointercancel="sheetDragY = null"
              @click="onSheetClick"
            >
              <span class="h-1 w-9 rounded-full bg-foreground/20" aria-hidden="true" />
            </button>
            <Segmented
              v-model="panelView"
              block
              size="sm"
              class="bg-foreground/5"
              :options="panelViewOptions"
              :label="t('activities.heatmap.view.label')"
            />
            <button
              v-if="inGallery || !(selectedTrack && !sheetOpen)"
              type="button"
              class="flex touch-none flex-col items-stretch text-start"
              :aria-expanded="sheetOpen"
              :aria-label="t('activities.heatmap.moreOptions')"
              @pointerdown="onSheetPointerDown"
              @pointerup="onSheetPointerUp"
              @pointercancel="sheetDragY = null"
              @click="onSheetClick"
            >
              <span class="flex items-end justify-between gap-3">
                <span v-if="inGallery" class="min-w-0">
                  <span class="flex items-baseline gap-1.5">
                    <span
                      class="text-[30px] leading-none font-semibold tracking-[-0.02em] text-foreground tabular-nums"
                      >{{ gallery.totals.value.photos }}</span
                    >
                    <span class="text-unit">{{ t('activities.heatmap.gallery.photos') }}</span>
                  </span>
                  <span class="mt-1.5 block truncate text-hint tabular-nums">{{
                    galleryMeta
                  }}</span>
                </span>
                <span v-else class="min-w-0">
                  <span v-if="heroDistance" class="flex items-baseline gap-1.5">
                    <span
                      class="text-[30px] leading-none font-semibold tracking-[-0.02em] text-foreground tabular-nums"
                      >{{ heroDistance.value }}</span
                    >
                    <span class="text-unit">{{ heroDistance.unit }}</span>
                  </span>
                  <span class="mt-1.5 block truncate text-hint tabular-nums">{{
                    heroMeta.join(' · ')
                  }}</span>
                </span>
                <ChevronUp
                  class="mb-1 size-5 shrink-0 text-muted-foreground transition-transform duration-300"
                  :class="sheetOpen && 'rotate-180'"
                  aria-hidden="true"
                />
              </span>
            </button>
            <HeatmapTimeline
              v-if="
                (inGallery || !(selectedTrack && !sheetOpen)) &&
                replayTimes.length >= 2 &&
                renderMode !== 'lines3d'
              "
              :times="replayTimes"
              :index="replayIndex"
              :playing="replaying"
              :label="replayLabel"
              @update:index="onTimelineScrub"
              @toggle="toggleReplay"
            />
            <HeatmapGallery
              v-if="inGallery && !sheetOpen"
              compact
              :gallery="gallery"
              :loading="photosQuery.isPending.value"
              :error="photosQuery.isError.value"
              :truncated="photosQuery.data.value?.truncated ?? false"
              :format-distance="distanceText"
              @open-photos="openPhotos"
              @import="importOpen = true"
              @retry="() => photosQuery.refetch()"
            />
          </div>

          <!-- Totals for the current filter -->
          <div
            v-show="isDesktop || sheetOpen"
            class="flex flex-col gap-3 border-b border-[var(--glass-border)] p-3 max-lg:border-t"
          >
            <div v-if="isDesktop" class="flex items-center justify-between gap-2">
              <Segmented
                v-model="panelView"
                block
                size="sm"
                class="bg-foreground/5"
                :options="panelViewOptions"
                :label="t('activities.heatmap.view.label')"
              />
              <button
                type="button"
                class="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
                :title="t('activities.heatmap.hidePanel')"
                :aria-label="t('activities.heatmap.hidePanel')"
                @click="panelOpen = false"
              >
                <PanelRightClose class="size-4" aria-hidden="true" />
              </button>
            </div>
            <Select
              v-model="typeFilter"
              class="h-8 w-auto min-w-0 flex-1 bg-transparent text-xs"
              :aria-label="t('summary.filters.type')"
            >
              <option value="">{{ t('activities.heatmap.allRideTypes') }}</option>
              <option v-for="code in typeOptions" :key="code" :value="code">
                {{ t(presentActivityType(code).labelKey) }}
              </option>
            </Select>

            <section v-if="!inGallery" class="flex flex-col gap-2 max-lg:hidden">
              <h3 class="text-caption">{{ t('activities.heatmap.sections.summary') }}</h3>
              <dl class="grid grid-cols-2 gap-x-3 gap-y-2.5">
                <div v-for="stat in panelStats" :key="stat.key" class="min-w-0">
                  <dt class="text-caption">{{ stat.label }}</dt>
                  <dd class="truncate text-metric font-semibold tabular-nums text-foreground">
                    {{ stat.value
                    }}<span v-if="stat.unit" class="ms-1 text-hint font-normal">{{
                      stat.unit
                    }}</span>
                  </dd>
                </div>
              </dl>
            </section>

            <!-- Footprint tuning (points mode only) -->
            <section
              v-if="!inGallery && renderMode === 'points' && tracks.length > 0"
              class="flex flex-col gap-2"
            >
              <h3 class="text-caption">{{ t('activities.heatmap.sections.display') }}</h3>
              <div class="grid grid-cols-2 gap-3 text-xs">
                <label class="flex flex-col gap-1">
                  <span class="text-muted-foreground">{{ t('activities.heatmap.intensity') }}</span>
                  <input
                    v-model.number="dotOpacity"
                    type="range"
                    min="0.1"
                    max="1"
                    step="0.05"
                    class="range-slim w-full"
                    :style="{ '--range-pct': `${((dotOpacity - 0.1) / 0.9) * 100}%` }"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-muted-foreground">{{ t('activities.heatmap.radius') }}</span>
                  <input
                    v-model.number="heatRadius"
                    type="range"
                    min="0.5"
                    max="2.5"
                    step="0.1"
                    class="range-slim w-full"
                    :style="{ '--range-pct': `${((heatRadius - 0.5) / 2) * 100}%` }"
                  />
                </label>
              </div>
            </section>

            <!-- Explorer scores -->
            <div
              v-if="!inGallery && explorer && explorer.tileCount > 0"
              class="flex flex-col gap-1.5"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="inline-flex items-center gap-1.5 text-caption">
                  <Grid3x3 class="size-3.5 text-primary" aria-hidden="true" />
                  {{ t('activities.heatmap.explorer.title') }}
                </span>
                <button
                  v-if="explorer.square"
                  type="button"
                  class="text-hint text-primary hover:underline"
                  @click="focusMaxSquare"
                >
                  {{ t('activities.heatmap.explorer.showSquare') }}
                </button>
              </div>
              <dl class="grid grid-cols-3 gap-2 rounded-xl bg-foreground/5 px-2.5 py-2">
                <div>
                  <dt class="text-caption">{{ t('activities.heatmap.explorer.tiles') }}</dt>
                  <dd class="text-metric font-semibold tabular-nums">{{ explorer.tileCount }}</dd>
                </div>
                <div>
                  <dt class="text-caption">{{ t('activities.heatmap.explorer.cluster') }}</dt>
                  <dd class="text-metric font-semibold tabular-nums">{{ explorer.clusterSize }}</dd>
                </div>
                <div>
                  <dt class="text-caption">{{ t('activities.heatmap.explorer.square') }}</dt>
                  <dd class="text-metric font-semibold tabular-nums">
                    {{ explorer.squareSize
                    }}<span class="text-hint font-normal">×{{ explorer.squareSize }}</span>
                  </dd>
                </div>
              </dl>
            </div>

            <!-- Photos: the count and the way into the gallery, where they are imported too. -->
            <div v-if="!inGallery" class="flex items-center justify-between gap-2">
              <span class="inline-flex items-center gap-1.5 text-caption">
                <Images class="size-3.5 text-primary" aria-hidden="true" />
                {{ t('activities.heatmap.photos.count', { count: photos.length }) }}
              </span>
              <button
                type="button"
                class="inline-flex items-center text-hint text-primary hover:underline"
                @click="panelView = 'gallery'"
              >
                {{ t('activities.heatmap.gallery.open') }}
                <ChevronRight class="size-3.5" aria-hidden="true" />
              </button>
            </div>

            <p v-if="!inGallery && data?.truncated" class="text-hint" role="status">
              {{ t('activities.heatmap.truncated', { count: tracks.length }) }}
            </p>
          </div>

          <!-- Selected track -->
          <AnimatePresence>
            <motion.div
              v-if="selectedTrack && !inGallery"
              :key="selectedTrack.id"
              :initial="{ opacity: 0, height: 0 }"
              :animate="{ opacity: 1, height: 'auto' }"
              :exit="{ opacity: 0, height: 0 }"
              :transition="{ type: 'spring', bounce: 0.15, duration: 0.4 }"
              class="overflow-hidden border-b border-[var(--glass-border)] max-lg:border-b-0"
            >
              <div class="flex flex-col gap-2.5 p-3">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <p class="truncate text-item-title">{{ selectedTrack.name }}</p>
                    <p class="text-hint">
                      {{ t(presentActivityType(selectedTrack.activityType).labelKey) }} ·
                      {{ formatTrackDate(selectedTrack.startTime) }}
                    </p>
                  </div>
                  <button
                    type="button"
                    class="rounded-full p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
                    :aria-label="t('activities.gallery.close')"
                    @click="clearSelection"
                  >
                    <X class="size-4" />
                  </button>
                </div>
                <div class="grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <p class="text-caption">{{ t('activities.metrics.distance') }}</p>
                    <p class="font-semibold tabular-nums text-foreground">
                      {{ distanceText(selectedTrack.distance) }}
                    </p>
                  </div>
                  <div>
                    <p class="text-caption">{{ t('activities.metrics.elevationGain') }}</p>
                    <p class="font-semibold tabular-nums text-foreground">
                      {{
                        selectedTrack.elevationGain !== null
                          ? formatMetric(formatSummaryElevation(selectedTrack.elevationGain, units))
                          : '—'
                      }}
                    </p>
                  </div>
                  <div>
                    <p class="text-caption">{{ t('activities.metrics.avgSpeed') }}</p>
                    <p class="font-semibold tabular-nums text-foreground">
                      {{
                        selectedTrack.averageSpeed !== null
                          ? speedText(selectedTrack.averageSpeed)
                          : '—'
                      }}
                    </p>
                  </div>
                </div>
                <Button as-child size="sm" class="w-full">
                  <RouterLink :to="{ name: 'activity', params: { id: selectedTrack.id } }">
                    <span>{{ t('activities.heatmap.openActivity') }}</span>
                    <ExternalLink class="ms-1.5 size-3.5" />
                  </RouterLink>
                </Button>
              </div>
            </motion.div>
          </AnimatePresence>

          <!-- Track list -->
          <HeatmapGallery
            v-if="inGallery && (isDesktop || sheetOpen)"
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
            v-if="!inGallery && tracks.length > 0"
            v-show="isDesktop || sheetOpen"
            class="flex min-h-0 flex-1 flex-col"
          >
            <p class="px-3 pt-2.5 pb-1 text-caption">
              {{ t('activities.heatmap.recentTracks') }} · {{ tracks.length }}
            </p>
            <ul class="max-h-80 min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5 lg:max-h-none">
              <li v-for="tr in tracks" :key="tr.id">
                <button
                  type="button"
                  class="group flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left transition-colors"
                  :class="
                    selectedTrackId === tr.id
                      ? 'bg-primary/15 text-foreground'
                      : 'hover:bg-foreground/5'
                  "
                  @click="focusTrack(tr)"
                >
                  <span class="min-w-0">
                    <span class="block truncate text-meta font-medium text-foreground">{{
                      tr.name
                    }}</span>
                    <span class="block text-caption tabular-nums"
                      >{{ formatTrackDate(tr.startTime)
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
                    class="shrink-0 text-xs font-semibold tabular-nums"
                    :class="
                      selectedTrackId === tr.id
                        ? 'text-primary'
                        : 'text-muted-foreground group-hover:text-foreground'
                    "
                  >
                    {{ distanceText(tr.distance) }}
                  </span>
                </button>
              </li>
            </ul>
          </div>
        </motion.aside>
      </AnimatePresence>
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
