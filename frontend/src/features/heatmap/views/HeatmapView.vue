<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import {
  Bike,
  ExternalLink,
  Flame,
  Footprints,
  Layers,
  LocateFixed,
  Mountain,
  Route,
  X,
} from '@lucide/vue'
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

import type { ActivityType } from '@/features/activities/types'
import type { HeatmapFilters, HeatmapSportFilter, HeatmapTrack } from '../types'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import { useUserActivityTypesQuery } from '@/features/activities/composables/useActivities'
import {
  presentActivityType,
  sortActivityTypesByLabel,
} from '@/features/activities/utils/activityType'
import {
  BASEMAP_PRESETS,
  buildMapLibreStyle,
  loadMapLibre,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import {
  formatSummaryDistance,
  formatSummaryDuration,
  formatSummaryElevation,
} from '@/features/summary/utils/summaryFormat'
import { formatNumber } from '@/utils/formatNumber'
import { useHeatmapQuery } from '../composables/useHeatmapQuery'

type RenderMode = 'both' | 'heatmap' | 'lines'
type DatePreset = 'all' | 'year' | '90d' | '30d' | 'custom'

const { t, locale } = useI18n()
const { unitLabel, duration } = useUnitFormat()
const { data: currentUser } = useCurrentUser()
const { config } = useAppConfig()

const units = computed(() => currentUser.value?.units ?? 'metric')

// Default to all sports or cycling-first? Start with 'bike' when user has cycling, fallback to all ('')
const sportFilter = ref<HeatmapSportFilter>('')
const typeFilter = ref<ActivityType | ''>('')
const datePreset = ref<DatePreset>('all')
const customStart = ref('')
const customEnd = ref('')

const renderMode = ref<RenderMode>('both')
const basemap = ref<BasemapId>('dark')
const is3D = ref(false)
const heatIntensity = ref(1.2)
const heatRadius = ref(14)

const selectedTrackId = ref<string | null>(null)
const container = ref<HTMLElement | null>(null)
const mapReady = ref(false)

let map: MapLibreMap | null = null
let styleReady = false

const typesQuery = useUserActivityTypesQuery()
const typeOptions = computed(() =>
  sortActivityTypesByLabel(typesQuery.data.value ?? [], t, locale.value),
)

function isoDaysAgo(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return d.toISOString().slice(0, 10)
}

const resolvedRange = computed<{ startDate: string | null; endDate: string | null }>(() => {
  const today = new Date().toISOString().slice(0, 10)
  if (datePreset.value === 'year') {
    return { startDate: `${new Date().getFullYear()}-01-01`, endDate: today }
  }
  if (datePreset.value === '90d') {
    return { startDate: isoDaysAgo(90), endDate: today }
  }
  if (datePreset.value === '30d') {
    return { startDate: isoDaysAgo(30), endDate: today }
  }
  if (datePreset.value === 'custom') {
    return {
      startDate: customStart.value || null,
      endDate: customEnd.value || null,
    }
  }
  return { startDate: null, endDate: null }
})

const filters = computed<HeatmapFilters>(() => ({
  startDate: resolvedRange.value.startDate,
  endDate: resolvedRange.value.endDate,
  activityType: typeFilter.value || null,
  sport: typeFilter.value ? '' : sportFilter.value,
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

const SPORT_CHIPS: ReadonlyArray<{ value: HeatmapSportFilter; labelKey: string }> = [
  { value: '', labelKey: 'activities.heatmap.sportAll' },
  { value: 'bike', labelKey: 'activities.heatmap.sportBike' },
  { value: 'run', labelKey: 'activities.heatmap.sportRun' },
  { value: 'hike', labelKey: 'activities.heatmap.sportHike' },
]

const DATE_CHIPS: ReadonlyArray<{ value: DatePreset; labelKey: string }> = [
  { value: 'all', labelKey: 'activities.heatmap.rangeAll' },
  { value: 'year', labelKey: 'activities.heatmap.rangeYear' },
  { value: '90d', labelKey: 'activities.heatmap.range90d' },
  { value: '30d', labelKey: 'activities.heatmap.range30d' },
  { value: 'custom', labelKey: 'activities.heatmap.rangeCustom' },
]

const RENDER_MODES: ReadonlyArray<{ value: RenderMode; labelKey: string }> = [
  { value: 'both', labelKey: 'activities.heatmap.modeBoth' },
  { value: 'heatmap', labelKey: 'activities.heatmap.modeHeat' },
  { value: 'lines', labelKey: 'activities.heatmap.modeLines' },
]

function selectSportChip(val: HeatmapSportFilter): void {
  sportFilter.value = val
  typeFilter.value = ''
}

function buildLineGeoJson(): GeoJSON.FeatureCollection<
  GeoJSON.LineString,
  { id: string; name: string }
> {
  return {
    type: 'FeatureCollection',
    features: tracks.value.map((tr) => ({
      type: 'Feature',
      properties: { id: tr.id, name: tr.name },
      geometry: { type: 'LineString', coordinates: tr.points },
    })),
  }
}

function buildPointsGeoJson(): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = []
  for (const tr of tracks.value) {
    for (const coord of tr.points) {
      features.push({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: coord },
      })
    }
  }
  return { type: 'FeatureCollection', features }
}

function fitAllTracks(targetTracks: readonly HeatmapTrack[] = tracks.value, instant = false): void {
  if (!map || targetTracks.length === 0) return
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const tr of targetTracks) {
    for (const [lng, lat] of tr.points) {
      if (lng < minLng) minLng = lng
      if (lng > maxLng) maxLng = lng
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }
  }
  if (!Number.isFinite(minLng)) return
  map.fitBounds(
    [
      [minLng, minLat],
      [maxLng, maxLat],
    ],
    {
      padding: { top: 64, bottom: 64, left: 48, right: 48 },
      pitch: is3D.value ? 52 : 0,
      duration: instant ? 0 : 650,
    },
  )
}

function focusTrack(tr: HeatmapTrack): void {
  selectedTrackId.value = tr.id
  syncSelectedLayer()
  fitAllTracks([tr], false)
}

function syncSelectedLayer(): void {
  if (!map || !styleReady) return
  const sel = selectedTrack.value
  const src = map.getSource('heatmap-selected') as GeoJSONSource | undefined
  const geo: GeoJSON.FeatureCollection<GeoJSON.LineString> = {
    type: 'FeatureCollection',
    features: sel
      ? [
          {
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: sel.points },
          },
        ]
      : [],
  }
  src?.setData(geo)
}

function syncHeatmapLayers(): void {
  if (!map || !styleReady) return

  const lineGeo = buildLineGeoJson()
  const pointGeo = buildPointsGeoJson()

  const ptsSrc = map.getSource('heatmap-points') as GeoJSONSource | undefined
  if (ptsSrc) {
    ptsSrc.setData(pointGeo)
  } else {
    map.addSource('heatmap-points', { type: 'geojson', data: pointGeo })
    map.addLayer({
      id: 'heatmap-density',
      type: 'heatmap',
      source: 'heatmap-points',
      layout: {
        visibility: renderMode.value === 'lines' ? 'none' : 'visible',
      },
      paint: {
        'heatmap-weight': 1,
        'heatmap-intensity': [
          'interpolate',
          ['linear'],
          ['zoom'],
          4,
          heatIntensity.value * 0.6,
          14,
          heatIntensity.value * 2.2,
        ],
        'heatmap-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          4,
          Math.max(4, heatRadius.value * 0.4),
          14,
          heatRadius.value * 1.5,
        ],
        'heatmap-opacity': 0.85,
        'heatmap-color': [
          'interpolate',
          ['linear'],
          ['heatmap-density'],
          0,
          'rgba(0,0,0,0)',
          0.15,
          'rgba(14,165,233,0.45)',
          0.35,
          'rgba(34,211,238,0.75)',
          0.55,
          'rgba(250,204,21,0.88)',
          0.78,
          'rgba(249,115,22,0.95)',
          1,
          'rgba(239,68,68,1)',
        ],
      },
    })
  }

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
        visibility: renderMode.value === 'heatmap' ? 'none' : 'visible',
      },
      paint: {
        'line-color': basemap.value === 'dark' ? '#38bdf8' : '#f97316',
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
        visibility: renderMode.value === 'heatmap' ? 'none' : 'visible',
      },
      paint: {
        'line-color': basemap.value === 'dark' ? '#fb923c' : '#ea580c',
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
        'line-color': '#facc15',
        'line-width': 5.5,
        'line-opacity': 0.98,
      },
    })
  }

  applyRenderPaint()
  syncSelectedLayer()
}

function applyRenderPaint(): void {
  if (!map || !styleReady) return
  if (map.getLayer('heatmap-density')) {
    map.setLayoutProperty(
      'heatmap-density',
      'visibility',
      renderMode.value === 'lines' ? 'none' : 'visible',
    )
    map.setPaintProperty('heatmap-density', 'heatmap-intensity', [
      'interpolate',
      ['linear'],
      ['zoom'],
      4,
      heatIntensity.value * 0.6,
      14,
      heatIntensity.value * 2.2,
    ])
    map.setPaintProperty('heatmap-density', 'heatmap-radius', [
      'interpolate',
      ['linear'],
      ['zoom'],
      4,
      Math.max(4, heatRadius.value * 0.4),
      14,
      heatRadius.value * 1.5,
    ])
  }
  const showLines = renderMode.value !== 'heatmap'
  if (map.getLayer('heatmap-tracks-glow')) {
    map.setLayoutProperty('heatmap-tracks-glow', 'visibility', showLines ? 'visible' : 'none')
    map.setPaintProperty(
      'heatmap-tracks-glow',
      'line-opacity',
      renderMode.value === 'lines' ? 0.35 : 0.22,
    )
  }
  if (map.getLayer('heatmap-tracks-core')) {
    map.setLayoutProperty('heatmap-tracks-core', 'visibility', showLines ? 'visible' : 'none')
    map.setPaintProperty('heatmap-tracks-core', 'line-width', renderMode.value === 'lines' ? 3 : 2)
    map.setPaintProperty(
      'heatmap-tracks-core',
      'line-opacity',
      renderMode.value === 'lines' ? 0.9 : 0.65,
    )
  }
}

function toggle3D(): void {
  is3D.value = !is3D.value
  if (!map || !styleReady) return
  if (is3D.value) {
    map.setTerrain({ source: 'terrain-dem', exaggeration: 1.5 })
    if (map.getLayer('hillshade-layer')) {
      map.setLayoutProperty('hillshade-layer', 'visibility', 'visible')
    }
    map.easeTo({ pitch: 54, duration: 500 })
  } else {
    map.setTerrain(null)
    if (map.getLayer('hillshade-layer')) {
      map.setLayoutProperty('hillshade-layer', 'visibility', 'none')
    }
    map.easeTo({ pitch: 0, bearing: 0, duration: 500 })
  }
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
    maxPitch: 75,
    attributionControl: { compact: true },
  })
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right')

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

  map.on('style.load', () => {
    styleReady = true
    mapReady.value = true
    syncHeatmapLayers()
  })

  map.on('load', () => {
    styleReady = true
    mapReady.value = true
    syncHeatmapLayers()
    if (tracks.value.length > 0) {
      fitAllTracks(tracks.value, true)
    }
  })
}

onMounted(() => {
  void initMap()
})

watch(tracks, (next) => {
  if (selectedTrackId.value && !next.some((tr) => tr.id === selectedTrackId.value)) {
    selectedTrackId.value = null
  }
  if (map && styleReady) {
    syncHeatmapLayers()
    if (next.length > 0) {
      fitAllTracks(next, false)
    }
  }
})

watch([renderMode, heatIntensity, heatRadius], applyRenderPaint)

onBeforeUnmount(() => {
  styleReady = false
  map?.remove()
  map = null
})

function formatTrackDate(iso: string | null): string {
  if (!iso) return ''
  return iso.slice(0, 10)
}
</script>

<template>
  <section class="flex flex-col gap-3">
    <header class="flex flex-col gap-1">
      <h1 class="text-page-title">{{ t('activities.heatmap.title') }}</h1>
      <p class="text-body">{{ t('activities.heatmap.subtitle') }}</p>
    </header>

    <!-- KPI strip -->
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Card class="flex flex-col gap-1">
        <p class="text-caption">{{ t('activities.heatmap.statsRoutes') }}</p>
        <p class="text-page-title tabular-nums">
          {{ formatNumber(data?.totalActivities ?? 0) }}
        </p>
      </Card>
      <Card class="flex flex-col gap-1">
        <p class="text-caption">{{ t('summary.metrics.distance') }}</p>
        <p class="text-page-title tabular-nums">
          {{ formatSummaryDistance(data?.totalDistance ?? 0, units).value }}
          <span
            v-if="formatSummaryDistance(data?.totalDistance ?? 0, units).unit"
            class="text-hint"
          >
            {{ unitLabel(formatSummaryDistance(data?.totalDistance ?? 0, units).unit!) }}
          </span>
        </p>
      </Card>
      <Card class="flex flex-col gap-1">
        <p class="text-caption">{{ t('summary.metrics.elevation') }}</p>
        <p class="text-page-title tabular-nums">
          {{ formatSummaryElevation(data?.totalElevationGain ?? 0, units).value }}
          <span
            v-if="formatSummaryElevation(data?.totalElevationGain ?? 0, units).unit"
            class="text-hint"
          >
            {{ unitLabel(formatSummaryElevation(data?.totalElevationGain ?? 0, units).unit!) }}
          </span>
        </p>
      </Card>
      <Card class="flex flex-col gap-1">
        <p class="text-caption">{{ t('summary.metrics.duration') }}</p>
        <p class="text-page-title tabular-nums">{{ summaryDurationText }}</p>
      </Card>
    </div>

    <!-- Filters bar -->
    <Card class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <!-- Sport family quick chips -->
        <div class="inline-flex flex-wrap items-center gap-1">
          <button
            v-for="chip in SPORT_CHIPS"
            :key="chip.value || 'all'"
            type="button"
            class="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors"
            :class="
              !typeFilter && sportFilter === chip.value
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            "
            @click="selectSportChip(chip.value)"
          >
            <Bike v-if="chip.value === 'bike'" class="size-3.5" />
            <Footprints v-else-if="chip.value === 'run'" class="size-3.5" />
            <Mountain v-else-if="chip.value === 'hike'" class="size-3.5" />
            <span>{{ t(chip.labelKey) }}</span>
          </button>
        </div>

        <!-- Specific type dropdown -->
        <Select
          v-model="typeFilter"
          class="h-8 w-44 text-xs"
          :aria-label="t('summary.filters.type')"
        >
          <option value="">{{ t('summary.filters.allTypes') }}</option>
          <option v-for="code in typeOptions" :key="code" :value="code">
            {{ t(presentActivityType(code).labelKey) }}
          </option>
        </Select>

        <!-- Date range chips -->
        <div class="ms-auto inline-flex flex-wrap items-center gap-1">
          <button
            v-for="chip in DATE_CHIPS"
            :key="chip.value"
            type="button"
            class="inline-flex h-8 items-center rounded-input border px-2.5 text-xs font-medium transition-colors"
            :class="
              datePreset === chip.value
                ? 'border-border bg-secondary text-secondary-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            "
            @click="datePreset = chip.value"
          >
            {{ t(chip.labelKey) }}
          </button>
        </div>
      </div>

      <div v-if="datePreset === 'custom'" class="flex flex-wrap items-end gap-3">
        <div class="flex flex-col gap-1">
          <Label for="heatmap-start">{{ t('activities.list.filters.fromDate') }}</Label>
          <Input id="heatmap-start" v-model="customStart" type="date" class="h-8 w-40" />
        </div>
        <div class="flex flex-col gap-1">
          <Label for="heatmap-end">{{ t('activities.list.filters.toDate') }}</Label>
          <Input id="heatmap-end" v-model="customEnd" type="date" class="h-8 w-40" />
        </div>
      </div>
    </Card>

    <!-- Error state -->
    <Card v-if="heatmapQuery.isError.value">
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
    </Card>

    <!-- Main WebGL Heatmap Canvas -->
    <div
      v-else
      class="relative isolate h-[62vh] min-h-[460px] w-full overflow-hidden rounded-card border border-border bg-muted"
    >
      <div ref="container" class="size-full" />

      <!-- Loading overlay -->
      <div
        v-if="heatmapQuery.isPending.value"
        class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/50 backdrop-blur-xs"
      >
        <Skeleton class="h-10 w-44 rounded-full" />
      </div>

      <!-- Empty state overlay -->
      <div
        v-else-if="tracks.length === 0"
        class="absolute inset-0 z-10 flex items-center justify-center bg-background/75 p-6 backdrop-blur-xs"
      >
        <EmptyState
          :title="t('activities.heatmap.emptyTitle')"
          :description="t('activities.heatmap.emptyDescription')"
        >
          <template #icon>
            <Flame class="size-8" />
          </template>
        </EmptyState>
      </div>

      <!-- Top-left map controls -->
      <div
        class="absolute top-3 left-3 z-20 flex max-w-[calc(100%-5rem)] flex-wrap items-center gap-1.5"
      >
        <div
          class="inline-flex h-8 items-center rounded-full border border-border bg-card/90 p-0.5 shadow-sm backdrop-blur"
        >
          <button
            v-for="mode in RENDER_MODES"
            :key="mode.value"
            type="button"
            class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors"
            :class="
              renderMode === mode.value
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="renderMode = mode.value"
          >
            <Flame v-if="mode.value === 'heatmap'" class="size-3" />
            <Route v-else-if="mode.value === 'lines'" class="size-3" />
            <span>{{ t(mode.labelKey) }}</span>
          </button>
        </div>

        <button
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium shadow-sm backdrop-blur transition-colors"
          :class="
            is3D ? 'bg-primary text-primary-foreground' : 'bg-card/90 text-foreground hover:bg-card'
          "
          @click="toggle3D"
        >
          <Mountain class="size-3.5" />
          <span>{{ is3D ? t('activities.map3d.mode3d') : t('activities.map3d.mode2d') }}</span>
        </button>

        <div
          class="inline-flex h-8 items-center rounded-full border border-border bg-card/90 p-0.5 shadow-sm backdrop-blur"
        >
          <Layers class="ms-2 me-1 size-3.5 text-muted-foreground" aria-hidden="true" />
          <button
            v-for="preset in BASEMAP_PRESETS"
            :key="preset.id"
            type="button"
            class="rounded-full px-2 py-1 text-xs font-medium transition-colors"
            :class="
              basemap === preset.id
                ? 'bg-secondary text-secondary-foreground'
                : 'text-muted-foreground hover:text-foreground'
            "
            @click="setBasemap(preset.id)"
          >
            {{ t(preset.labelKey) }}
          </button>
        </div>
      </div>

      <!-- Top-right recenter button -->
      <button
        v-if="tracks.length > 0"
        type="button"
        class="absolute top-3 right-3 z-20 flex size-8 items-center justify-center rounded-full border border-border bg-card/90 text-foreground shadow-sm backdrop-blur hover:bg-card"
        :title="t('activities.map.recenter')"
        :aria-label="t('activities.map.recenter')"
        @click="fitAllTracks(tracks, false)"
      >
        <LocateFixed class="size-4" />
      </button>

      <!-- Bottom-left heat tuning sliders -->
      <div
        v-if="renderMode !== 'lines' && tracks.length > 0"
        class="absolute bottom-3 left-3 z-20 hidden items-center gap-3 rounded-card border border-border bg-card/90 px-3 py-2 text-xs shadow-sm backdrop-blur sm:flex"
      >
        <label class="flex items-center gap-2">
          <span class="text-muted-foreground">{{ t('activities.heatmap.intensity') }}</span>
          <input
            v-model.number="heatIntensity"
            type="range"
            min="0.4"
            max="3"
            step="0.1"
            class="w-20 accent-primary"
          />
        </label>
        <label class="flex items-center gap-2">
          <span class="text-muted-foreground">{{ t('activities.heatmap.radius') }}</span>
          <input
            v-model.number="heatRadius"
            type="range"
            min="6"
            max="30"
            step="1"
            class="w-20 accent-primary"
          />
        </label>
      </div>

      <!-- Selected activity floating detail card -->
      <div
        v-if="selectedTrack"
        class="absolute top-14 right-3 z-20 w-72 rounded-card border border-border bg-card/95 p-3 shadow-lg backdrop-blur"
      >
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
            class="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            :aria-label="t('activities.gallery.close')"
            @click="
              () => {
                selectedTrackId = null
                syncSelectedLayer()
              }
            "
          >
            <X class="size-4" />
          </button>
        </div>

        <div class="mt-2.5 grid grid-cols-3 gap-2 text-xs">
          <div>
            <p class="text-caption">{{ t('activities.metrics.distance') }}</p>
            <p class="font-semibold tabular-nums text-foreground">
              {{ formatSummaryDistance(selectedTrack.distance, units).value }}
              {{
                formatSummaryDistance(selectedTrack.distance, units).unit
                  ? unitLabel(formatSummaryDistance(selectedTrack.distance, units).unit!)
                  : ''
              }}
            </p>
          </div>
          <div>
            <p class="text-caption">{{ t('activities.metrics.elevationGain') }}</p>
            <p class="font-semibold tabular-nums text-foreground">
              {{
                selectedTrack.elevationGain !== null
                  ? `${Math.round(selectedTrack.elevationGain)} m`
                  : '—'
              }}
            </p>
          </div>
          <div>
            <p class="text-caption">{{ t('activities.metrics.avgSpeed') }}</p>
            <p class="font-semibold tabular-nums text-foreground">
              {{
                selectedTrack.averageSpeed !== null
                  ? `${(selectedTrack.averageSpeed * 3.6).toFixed(1)} km/h`
                  : '—'
              }}
            </p>
          </div>
        </div>

        <Button as-child size="sm" class="mt-3 w-full">
          <RouterLink :to="{ name: 'activity', params: { id: selectedTrack.id } }">
            <span>{{ t('activities.heatmap.openActivity') }}</span>
            <ExternalLink class="ms-1.5 size-3.5" />
          </RouterLink>
        </Button>
      </div>
    </div>

    <!-- Quick track switcher list -->
    <Card v-if="tracks.length > 0" class="flex flex-col gap-2">
      <div class="flex items-center justify-between">
        <h2 class="text-item-title">{{ t('activities.heatmap.recentTracks') }}</h2>
        <span class="text-hint tabular-nums">
          {{ t('activities.heatmap.pointsCount', { count: formatNumber(data?.totalPoints ?? 0) }) }}
        </span>
      </div>
      <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <button
          v-for="tr in tracks.slice(0, 12)"
          :key="tr.id"
          type="button"
          class="flex items-center justify-between gap-2 rounded-input border px-3 py-2 text-left transition-colors"
          :class="
            selectedTrackId === tr.id
              ? 'border-primary bg-secondary/50'
              : 'border-border bg-card hover:bg-muted/60'
          "
          @click="focusTrack(tr)"
        >
          <div class="min-w-0">
            <p class="truncate text-meta font-medium text-foreground">{{ tr.name }}</p>
            <p class="text-caption">
              {{ formatTrackDate(tr.startTime) }} ·
              {{ t(presentActivityType(tr.activityType).labelKey) }}
            </p>
          </div>
          <span class="shrink-0 text-xs font-semibold tabular-nums text-foreground">
            {{ formatSummaryDistance(tr.distance, units).value }}
            {{
              formatSummaryDistance(tr.distance, units).unit
                ? unitLabel(formatSummaryDistance(tr.distance, units).unit!)
                : ''
            }}
          </span>
        </button>
      </div>
    </Card>
  </section>
</template>
