<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import {
  ArrowLeft,
  Camera,
  Download,
  Gauge,
  HeartPulse,
  Mountain,
  MountainSnow,
  Music,
  Pause,
  Play,
  RotateCcw,
  Shuffle,
  X,
  Zap,
} from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { resolveImageSource } from '@/components/ui/image/imageSource'
import { useToasts } from '@/composables/useToasts'
import { useAuthStore } from '@/features/auth/stores/auth'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  useActivityQuery,
  useActivityStreamsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import {
  buildMetricVisibility,
  canViewField,
  streamMetricVisibility,
} from '@/features/activities/utils/privacy'
import { withVisibleMetrics } from '@/features/activities/utils/trackSegment'
import {
  availableColorModes,
  buildAlignedTrack,
  computeGradeSummary,
  type TrackColorMode,
} from '@/features/activities/utils/trackTelemetry'
import {
  BASEMAP_PRESETS,
  getBasemapPreset,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import { useFootprintPhotosQuery } from '@/features/heatmap/composables/useHeatmapQuery'
import { themeColor } from '@/lib/themeColor'
import { formatHmsDuration } from '@/features/activities/utils/format'
import { formatZonedDateTime } from '@/utils/datetime'
import { isUuid } from '@/utils/validation'

import FilmTimeline from '../components/FilmTimeline.vue'
import { useFilmMusic } from '../composables/useFilmMusic'
import { useRoutePlaces } from '../composables/useRoutePlaces'
import { buildFilmFrames, type FilmCamera, type FilmFrame } from '../utils/filmCamera'
import { hookSuggestions, titleSuggestions, type CopySuggestion } from '../utils/filmCopy'
import { clampHold, loadFilmEdits, saveFilmEdits, type FilmEdits } from '../utils/filmEdits'
import { buildFilmPlaces, distinctPlaces, placeAtDistance } from '../utils/filmPlaces'
import { FILM_TEMPLATE_IDS, FILM_TEMPLATES, HOLD_RANGE_S } from '../utils/filmStyle'
import {
  buildFilmSummary,
  buildIntroLine,
  downsampleProfile,
  filmChannels,
  rideStartMs,
} from '../utils/filmContent'
import {
  detectFilmEvents,
  type FilmEvent,
  type FilmEventKind,
  type FilmPhoto,
} from '../utils/filmEvents'
import { exportFilm, FilmExportError } from '../utils/filmExport'
import {
  drawFilmHud,
  formatFilmDistance,
  formatFilmElevation,
  formatFilmSpeed,
  type FilmHudContent,
  type FilmUnitKey,
} from '../utils/filmHud'
import { routeColorStops } from '../utils/filmLayers'
import { FILM_PIXEL_RATIO, FilmMap } from '../utils/filmRenderer'
import { activeCards, buildFilmScript, type FilmScript } from '../utils/filmScript'
import { prepareFilmTrack, sampleAtDistance } from '../utils/filmTrack'

const FPS = 30
const DURATIONS = [15, 30, 60] as const
const ACCENT = '#2dd4a7'

const route = useRoute()
const { t, locale } = useI18n()
const toasts = useToasts()
const auth = useAuthStore()
const { data: currentUser } = useCurrentUser()
const { config } = useAppConfig()
const units = useDisplayUnits()

const activityId = computed(() => {
  const raw = route.params.id
  return typeof raw === 'string' && isUuid(raw) ? raw.toLowerCase() : null
})
const { data: activity, isLoading } = useActivityQuery(activityId)
const activityLoaded = computed(() => !!activity.value)
const { data: streams } = useActivityStreamsQuery(activityId, activityLoaded)
const currentUserId = computed(() => currentUser.value?.id ?? null)

// Samples as recorded (for peak values that match the activity's own maxima), and a copy with
// speed, heart rate, power and cadence smoothed for the dashboard.
const rawTrack = computed(() =>
  activity.value
    ? prepareFilmTrack(
        withVisibleMetrics(
          buildAlignedTrack(streams.value ?? [], activity.value),
          streamMetricVisibility(activity.value, currentUserId.value),
        ),
        0,
      )
    : [],
)
const track = computed(() => prepareFilmTrack(rawTrack.value))
const canShowRoute = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideMap', currentUserId.value) &&
    track.value.length > 1,
)
const visibility = computed(() =>
  activity.value ? buildMetricVisibility(activity.value, currentUserId.value) : null,
)

// --- Photos taken during this ride (the owner's geotagged footprint photos) ---
function shiftDay(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}
const photoRange = computed(() => {
  const day = activity.value?.startTime?.slice(0, 10)
  return day
    ? { startDate: shiftDay(day, -1), endDate: shiftDay(day, 1) }
    : { startDate: null, endDate: null }
})
const isOwner = computed(
  () => !!activity.value && !!currentUserId.value && activity.value.userId === currentUserId.value,
)
const { data: photoData } = useFootprintPhotosQuery(
  photoRange,
  computed(() => auth.isAuthenticated && isOwner.value && !!photoRange.value.startDate),
)
const photos = computed<FilmPhoto[]>(() =>
  (photoData.value?.photos ?? [])
    .filter((p) => p.activityId === activityId.value)
    .map((p) => ({
      id: p.id,
      lat: p.latitude,
      lng: p.longitude,
      url: p.url,
      thumbUrl: p.thumbUrl,
      takenAt: p.takenAt,
    })),
)

// --- Options and the user's edits (kept per activity in this browser) ---
const edits = ref<FilmEdits>(loadFilmEdits(''))
watch(
  activityId,
  (id) => {
    if (id) edits.value = loadFilmEdits(id)
  },
  { immediate: true },
)
let saveTimer: ReturnType<typeof setTimeout> | null = null
watch(
  edits,
  (value) => {
    const id = activityId.value
    if (!id) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => saveFilmEdits(id, value), 300)
  },
  { deep: true },
)
const aspect = computed(() => edits.value.aspect)
const durationS = computed(() => edits.value.durationS)
const showDashboard = computed(() => edits.value.showDashboard)
const style = computed(() => FILM_TEMPLATES[edits.value.template])
const basemap = ref<BasemapId>('satellite')
const colorMode = ref<TrackColorMode>('grade')
watch(
  activity,
  (a) => {
    if (a && !edits.value.title) edits.value.title = a.name
  },
  { immediate: true },
)
const size = computed(() =>
  aspect.value === 'landscape' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 },
)
const colorModes = computed(() => availableColorModes(track.value))
// Grade by default once the track has it; a mode the user picked stays unless the ride lacks it.
const colorPicked = ref(false)
watch(colorModes, (modes) => {
  if (!colorPicked.value || !modes.includes(colorMode.value)) {
    colorMode.value = modes.includes('grade') ? 'grade' : 'solid'
  }
})
function pickColor(mode: TrackColorMode): void {
  colorMode.value = mode
  colorPicked.value = true
}

// --- Moments ---
const rideStart = computed(() => rideStartMs(activity.value?.startTime ?? null))
const events = computed<FilmEvent[]>(() =>
  canShowRoute.value && activity.value && visibility.value
    ? detectFilmEvents(rawTrack.value, photos.value, rideStart.value, {
        maxSpeedKmh:
          visibility.value.speed && activity.value.maxSpeed !== null
            ? activity.value.maxSpeed * 3.6
            : null,
        maxPower: visibility.value.power ? activity.value.maxPower : null,
        maxHr: visibility.value.hr ? activity.value.maxHr : null,
      })
    : [],
)
const excluded = computed(() => new Set(edits.value.excluded))
function toggleEvent(id: string): void {
  const list = edits.value.excluded
  edits.value.excluded = list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
}
const selectedEvents = computed(() => events.value.filter((e) => !excluded.value.has(e.id)))
const eventsById = computed(() => new Map(events.value.map((e) => [e.id, e])))

// --- Places along the route (reverse-geocoded on the server, owner only) ---
const routePlaces = useRoutePlaces(activityId, () => isOwner.value && edits.value.showPlaces)
const filmPlaces = computed(() =>
  edits.value.showPlaces ? buildFilmPlaces(routePlaces.places.value) : [],
)

// --- Music ---
const music = useFilmMusic(
  computed(() => durationS.value),
  computed(() => edits.value.musicOffsetS),
  computed(() => edits.value.musicVolume),
)
const musicInput = ref<HTMLInputElement | null>(null)
async function onMusicFile(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  pause()
  await music.load(file)
  if (music.error.value) toasts.error(t('film.music.error'))
  ;(event.target as HTMLInputElement).value = ''
}

const script = computed<FilmScript | null>(() =>
  canShowRoute.value
    ? buildFilmScript(track.value, selectedEvents.value, {
        durationS: durationS.value,
        fps: FPS,
        style: style.value,
        holdOverrides: edits.value.holds,
        cardShifts: edits.value.shifts,
        beats: music.beats.value,
        places: filmPlaces.value,
      })
    : null,
)

// --- Timeline selection and edits ---
const selectedId = ref<string | null>(null)
const selectedEvent = computed(() =>
  selectedId.value ? (eventsById.value.get(selectedId.value) ?? null) : null,
)
const selectedHold = computed(() => {
  const id = selectedId.value
  const seg = script.value?.segments.find((x) => x.kind === 'hold' && x.eventId === id)
  return seg ? seg.t1 - seg.t0 : null
})
const selectedPlace = computed(
  () => script.value?.cards.find((c) => c.kind === 'place' && c.id === selectedId.value) ?? null,
)
function setHold(id: string, seconds: number): void {
  edits.value.holds = { ...edits.value.holds, [id]: clampHold(seconds) }
}
function setShift(id: string, seconds: number): void {
  edits.value.shifts = { ...edits.value.shifts, [id]: seconds }
}
function resetSelected(): void {
  const id = selectedId.value
  if (!id) return
  const holds = { ...edits.value.holds }
  const shifts = { ...edits.value.shifts }
  delete holds[id]
  delete shifts[id]
  edits.value.holds = holds
  edits.value.shifts = shifts
}
function resetEdits(): void {
  edits.value.holds = {}
  edits.value.shifts = {}
  edits.value.excluded = []
}
function seekTo(t: number): void {
  currentT.value = Math.min(script.value?.durationS ?? 0, Math.max(0, t))
  if (playing.value) music.playFrom(currentT.value)
  renderPreview()
}
const usedIds = computed(() => new Set(script.value?.usedEventIds ?? []))

const EVENT_ICONS: Record<FilmEventKind, unknown> = {
  photo: Camera,
  climb: Mountain,
  summit: MountainSnow,
  maxSpeed: Gauge,
  maxPower: Zap,
  maxHr: HeartPulse,
}
function eventPosition(e: FilmEvent): string {
  const d = formatFilmDistance(e.distanceM, hudFormatting.value, 1)
  return `${d.value} ${d.unit}`
}

// --- Title and opening line, written by rules from the ride (nothing leaves the browser) ---
function translateCopy(s: CopySuggestion): string {
  const params = Object.fromEntries(
    Object.entries(s.params).map(([k, v]) => [
      k,
      typeof v === 'string' && v.startsWith('film.copy.') ? t(v) : v,
    ]),
  )
  return t(s.key, params)
}
const copyFacts = computed(() => {
  const a = activity.value
  const vis = visibility.value
  if (!a || !vis) return null
  const fmt = hudFormatting.value
  const dist = formatFilmDistance(a.distance, fmt, 1)
  const gain =
    vis.elevation && a.elevationGain !== null ? formatFilmElevation(a.elevationGain, fmt) : null
  const summit = events.value.find((e) => e.kind === 'summit')
  const startParts = clockFormatter.value?.formatToParts(new Date(rideStart.value ?? 0))
  const hour =
    startParts && rideStart.value !== null
      ? Number(startParts.find((p) => p.type === 'hour')?.value)
      : NaN
  const month = a.startTime ? Number(a.startTime.slice(5, 7)) : NaN
  const places = routePlaces.places.value
  return {
    distance: `${dist.value} ${dist.unit}`,
    gain: gain ? `${gain.value} ${gain.unit}` : null,
    gainM: vis.elevation ? a.elevationGain : null,
    maxGradePct: vis.elevation ? (computeGradeSummary(track.value)?.maxGradePct ?? null) : null,
    maxSpeed:
      vis.speed && a.maxSpeed !== null
        ? (({ value, unit }) => `${value} ${unit}`)(formatFilmSpeed(a.maxSpeed * 3.6, fmt))
        : null,
    duration: a.totalTimerTime ? formatHmsDuration(a.totalTimerTime) : null,
    place: placeAtDistance(places, 0) ?? a.town ?? a.city ?? null,
    summitPlace: summit ? placeAtDistance(places, summit.distanceM) : null,
    placeCount: distinctPlaces(places).length,
    photoCount: photos.value.length,
    startHour: Number.isFinite(hour) ? hour % 24 : null,
    month: Number.isFinite(month) ? month : null,
    southern: (track.value[0]?.lat ?? 1) < 0,
  }
})
const titleOptions = computed(() =>
  copyFacts.value ? titleSuggestions(copyFacts.value).map(translateCopy) : [],
)
const hookOptions = computed(() =>
  copyFacts.value ? hookSuggestions(copyFacts.value).map(translateCopy) : [],
)
function nextOption(options: string[], current: string): string {
  if (options.length === 0) return current
  const i = options.indexOf(current)
  return options[(i + 1) % options.length]!
}

// --- HUD content ---
const hudFormatting = computed(() => ({
  units: units.value,
  unit: (key: FilmUnitKey) => t(`units.${key}`),
  label: (key: string) => t(`film.hud.${key}`),
}))
const fontFamily = ref('sans-serif')
const images = shallowRef<Map<string, HTMLImageElement>>(new Map())
watch(
  photos,
  (list) => {
    for (const p of list) {
      if (images.value.has(p.id)) continue
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        images.value = new Map(images.value).set(p.id, img)
        renderPreview()
      }
      img.src = resolveImageSource(p.url)
    }
  },
  { immediate: true },
)
const clockFormatter = computed(() => {
  const a = activity.value
  if (!a || !canViewField(a, 'hideStartTime', currentUserId.value)) return null
  try {
    return new Intl.DateTimeFormat(locale.value, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: a.timezone ?? undefined,
    })
  } catch {
    return null
  }
})
const content = computed<FilmHudContent | null>(() => {
  const a = activity.value
  const vis = visibility.value
  if (!a || !vis) return null
  const date =
    formatZonedDateTime(a.startTime, a.timezone, locale.value, { dateStyle: 'long' }) || ''
  const fmt = hudFormatting.value
  return {
    title: edits.value.title.trim() || a.name,
    hook: edits.value.hook.trim(),
    placeAt: (d) => (edits.value.showPlaces ? placeAtDistance(routePlaces.places.value, d) : null),
    subtitle: [date, a.city ?? a.town].filter(Boolean).join(' · '),
    introLine: buildIntroLine(a, vis, fmt),
    ...fmt,
    channels: filmChannels(track.value),
    hasSpeed: track.value.some((p) => p.speedKmh !== null),
    profile: downsampleProfile(track.value),
    summary: buildFilmSummary(a, vis, fmt),
    events: new Map(events.value.map((e) => [e.id, e])),
    images: images.value,
    clockAt: (timeS) => {
      const start = rideStart.value
      const f = clockFormatter.value
      return start !== null && timeS !== null && f ? f.format(new Date(start + timeS * 1000)) : null
    },
    attribution: getBasemapPreset(basemap.value).attribution.replace(/&copy;/g, '©'),
    brand: config.value.branding.appName,
    fontFamily: fontFamily.value,
    accent: ACCENT,
    showDashboard: showDashboard.value,
  }
})

// --- Map, frames and preview ---
const stage = ref<HTMLElement | null>(null)
const mapContainer = ref<HTMLElement | null>(null)
const overlay = ref<HTMLCanvasElement | null>(null)
const stageScale = ref(0.5)
const mapReady = ref(false)
const mapError = ref(false)
const overview = shallowRef<FilmCamera | null>(null)
let filmMap: FilmMap | null = null
let resizeObserver: ResizeObserver | null = null

const colorStops = computed(() =>
  routeColorStops(track.value, colorMode.value, themeColor('--color-brand') || '#1d9e75'),
)

const frames = computed<FilmFrame[]>(() =>
  script.value && overview.value
    ? buildFilmFrames(script.value, track.value, selectedEvents.value, {
        overview: overview.value,
        portrait: aspect.value === 'portrait',
        style: style.value,
      })
    : [],
)

async function setupMap(): Promise<void> {
  filmMap?.destroy()
  filmMap = null
  mapReady.value = false
  mapError.value = false
  overview.value = null
  if (!mapContainer.value || !canShowRoute.value) return
  const instance = new FilmMap(mapContainer.value, {
    ...size.value,
    basemap: basemap.value,
    exaggeration: 1.5,
    tileUrl: config.value.map.tileUrl,
    colorStops: colorStops.value,
  })
  filmMap = instance
  try {
    await instance.init(track.value)
    if (filmMap !== instance) return
    overview.value = instance.overviewCamera(track.value)
    mapReady.value = true
    renderPreview()
  } catch {
    if (filmMap === instance) mapError.value = true
  }
}

watch([size, basemap, canShowRoute], () => void setupMap(), { flush: 'post' })
watch(colorStops, (stops) => {
  filmMap?.setColorStops(stops)
  renderPreview()
})

const currentT = ref(0)
const playing = ref(false)
let rafId: number | null = null
let lastTs = 0

function frameIndexAt(t: number): number {
  return Math.min(frames.value.length - 1, Math.max(0, Math.floor(t * FPS)))
}

function dashboardAlpha(t: number): number {
  const s = script.value
  if (!s) return 0
  const intro = s.segments[0]!
  const outro = s.segments[s.segments.length - 1]!
  const fadeIn = Math.min(1, Math.max(0, (t - (intro.t1 - 0.5)) / 0.5))
  const fadeOut = 1 - Math.min(1, Math.max(0, (t - outro.t0) / 0.5))
  return Math.min(fadeIn, fadeOut)
}

/** Applies frame `index` to the map and draws its overlay onto `ctx`. */
function drawOverlay(index: number, ctx: CanvasRenderingContext2D): void {
  const frame = frames.value[index]
  const s = script.value
  const c = content.value
  if (!frame || !s || !c || !filmMap) return
  const sample = sampleAtDistance(track.value, frame.distanceM)
  const alpha = dashboardAlpha(frame.t)
  const pins = selectedEvents.value
    .filter((e) => e.kind === 'photo' && usedIds.value.has(e.id))
    .flatMap((e) => {
      const p = e.photo ? filmMap!.project(e.photo.lng, e.photo.lat) : null
      return p ? [p] : []
    })
  drawFilmHud(ctx, size.value.width, size.value.height, c, {
    t: frame.t,
    sample,
    totalM: s.totalM,
    dashboardAlpha: alpha,
    cards: activeCards(s, frame.t),
    cursor: alpha > 0 ? filmMap.project(sample.lng, sample.lat) : null,
    pins,
  })
}

function renderPreview(): void {
  if (!mapReady.value || !filmMap || frames.value.length === 0 || exporting.value) return
  const index = frameIndexAt(currentT.value)
  const frame = frames.value[index]!
  filmMap.setFrame(frame.camera, frame.distanceM)
  const ctx = overlay.value?.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, size.value.width, size.value.height)
  drawOverlay(index, ctx)
}

watch([frames, content], renderPreview)

function tick(ts: number): void {
  if (!playing.value) return
  if (lastTs === 0) lastTs = ts
  currentT.value += Math.min(0.1, (ts - lastTs) / 1000)
  lastTs = ts
  const end = script.value?.durationS ?? 0
  if (currentT.value >= end) {
    currentT.value = end
    playing.value = false
    music.stop()
  }
  renderPreview()
  if (playing.value) rafId = requestAnimationFrame(tick)
}

function play(): void {
  if (!mapReady.value) return
  if (currentT.value >= (script.value?.durationS ?? 0) - 0.05) currentT.value = 0
  playing.value = true
  lastTs = 0
  music.playFrom(currentT.value)
  rafId = requestAnimationFrame(tick)
}

function pause(): void {
  playing.value = false
  music.stop()
  if (rafId !== null) cancelAnimationFrame(rafId)
  rafId = null
}

function restart(): void {
  pause()
  currentT.value = 0
  renderPreview()
}

// A different script restarts the preview from the top.
watch(script, () => {
  if (currentT.value > (script.value?.durationS ?? 0)) currentT.value = 0
})

// --- Export ---
const exporting = ref(false)
const exportProgress = ref(0)
let exportAbort: AbortController | null = null

async function startExport(): Promise<void> {
  const s = script.value
  if (!s || !filmMap || !mapReady.value || exporting.value) return
  pause()
  exporting.value = true
  exportProgress.value = 0
  exportAbort = new AbortController()
  await document.fonts.ready
  const map = filmMap
  const { width, height } = size.value
  try {
    const result = await exportFilm({
      width,
      height,
      fps: FPS,
      frameCount: frames.value.length,
      signal: exportAbort.signal,
      audio: music.mixed.value,
      onProgress: (done, total) => (exportProgress.value = done / total),
      drawFrame: async (index, ctx) => {
        const frame = frames.value[index]!
        map.setFrame(frame.camera, frame.distanceM)
        const complete = await map.waitForTiles()
        if (map.canvas) ctx.drawImage(map.canvas, 0, 0, width, height)
        drawOverlay(index, ctx)
        return complete
      },
    })
    const url = URL.createObjectURL(result.blob)
    const link = document.createElement('a')
    const day = activity.value?.startTime?.slice(0, 10) ?? 'ride'
    link.href = url
    link.download = `velotrace-${day}-${aspect.value}-${s.durationS}s.mp4`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    if (result.incompleteFrames > 0) {
      toasts.warning(t('film.export.incomplete', { n: result.incompleteFrames }))
    } else {
      toasts.success(t('film.export.done'))
    }
  } catch (error) {
    if (error instanceof FilmExportError && error.code === 'aborted') return
    toasts.error(
      error instanceof FilmExportError && error.code === 'unsupported'
        ? t('film.export.unsupported')
        : t('film.export.failed'),
    )
  } finally {
    exporting.value = false
    exportAbort = null
    renderPreview()
  }
}

function cancelExport(): void {
  exportAbort?.abort()
}

onMounted(async () => {
  fontFamily.value =
    getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() ||
    'sans-serif'
  resizeObserver = new ResizeObserver(updateStageScale)
  if (stage.value) resizeObserver.observe(stage.value)
  await document.fonts.ready
  await setupMap()
})
function updateStageScale(): void {
  const w = stage.value?.clientWidth ?? 0
  if (w > 0) stageScale.value = w / (size.value.width / FILM_PIXEL_RATIO)
}
watch(size, updateStageScale, { flush: 'post' })
// The stage appears once the activity has loaded, after mount.
watch(stage, (el, old) => {
  if (old) resizeObserver?.unobserve(old)
  if (el) {
    resizeObserver?.observe(el)
    updateStageScale()
  }
})

onBeforeUnmount(() => {
  pause()
  exportAbort?.abort()
  resizeObserver?.disconnect()
  filmMap?.destroy()
  filmMap = null
})

const chip = (active: boolean) =>
  active
    ? 'border-transparent bg-primary text-primary-foreground'
    : 'border-border bg-card text-muted-foreground hover:text-foreground'
</script>

<template>
  <section class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-col gap-1">
        <Button v-if="activityId" as-child variant="ghost" size="sm" class="self-start">
          <RouterLink :to="{ name: 'activity', params: { id: activityId } }">
            <ArrowLeft class="size-4" />
            {{ t('film.back') }}
          </RouterLink>
        </Button>
        <h1 class="text-page-title">{{ t('film.title') }}</h1>
        <p class="text-body">{{ t('film.subtitle') }}</p>
      </div>
      <div class="flex items-center gap-2">
        <Button v-if="exporting" variant="outline" @click="cancelExport">
          <X class="size-4" />
          {{ t('film.export.cancel') }}
        </Button>
        <Button :disabled="!mapReady || exporting" @click="startExport">
          <Download class="size-4" />
          {{
            exporting
              ? t('film.export.running', { percent: Math.round(exportProgress * 100) })
              : t('film.export.start')
          }}
        </Button>
      </div>
    </div>

    <Skeleton v-if="isLoading" class="h-[60dvh] w-full rounded-card" />
    <Card v-else-if="!activity" class="py-12 text-center text-body">{{ t('film.notFound') }}</Card>
    <Card v-else-if="!canShowRoute && streams" class="py-12 text-center text-body">{{
      t('film.noRoute')
    }}</Card>

    <div
      v-else
      class="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start"
    >
      <div class="flex flex-col gap-2">
        <!-- Stage: map and overlay at export resolution, scaled down to fit. -->
        <div class="flex justify-center">
          <div
            ref="stage"
            class="relative overflow-hidden rounded-card border border-border bg-black"
            :style="{
              aspectRatio: `${size.width} / ${size.height}`,
              width: `min(100%, calc(70dvh * ${size.width} / ${size.height}))`,
            }"
          >
            <div
              class="absolute left-0 top-0 origin-top-left"
              :style="{
                width: `${size.width / FILM_PIXEL_RATIO}px`,
                height: `${size.height / FILM_PIXEL_RATIO}px`,
                transform: `scale(${stageScale})`,
              }"
            >
              <div :key="`${aspect}-${basemap}`" ref="mapContainer" class="absolute inset-0" />
              <canvas
                ref="overlay"
                :width="size.width"
                :height="size.height"
                class="pointer-events-none absolute inset-0 size-full"
              />
            </div>
            <div
              v-if="!mapReady"
              class="absolute inset-0 grid place-items-center text-sm text-white/80"
            >
              {{ mapError ? t('film.mapError') : t('film.loading') }}
            </div>
            <div
              v-if="exporting"
              class="absolute inset-x-0 bottom-0 bg-black/60 px-3 py-2 text-xs text-white"
            >
              {{ t('film.export.keepVisible') }}
            </div>
          </div>
        </div>

        <!-- Transport + timeline -->
        <Card class="flex flex-col gap-2 py-3">
          <div class="flex items-center gap-2">
            <Button
              size="icon"
              variant="outline"
              :disabled="!mapReady || exporting"
              :aria-label="playing ? t('film.pause') : t('film.play')"
              @click="playing ? pause() : play()"
            >
              <Pause v-if="playing" class="size-4" />
              <Play v-else class="size-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              :disabled="!mapReady || exporting"
              :aria-label="t('film.restart')"
              @click="restart"
            >
              <RotateCcw class="size-4" />
            </Button>
            <span class="text-xs tabular-nums text-muted-foreground">
              {{ currentT.toFixed(1) }} / {{ script?.durationS ?? 0 }} s
            </span>
            <span
              v-if="music.grid.value && music.grid.value.bpm > 0"
              class="text-xs text-muted-foreground"
            >
              · {{ t('film.music.bpm', { n: Math.round(music.grid.value.bpm) }) }}
            </span>
            <Button
              variant="ghost"
              size="sm"
              class="ml-auto"
              :disabled="exporting"
              @click="resetEdits"
              >{{ t('film.timeline.resetAll') }}</Button
            >
          </div>
          <FilmTimeline
            v-if="script"
            :script="script"
            :current-t="currentT"
            :selected-id="selectedId"
            :events="eventsById"
            :shifts="edits.shifts"
            :beats="music.beats.value"
            :disabled="!mapReady || exporting"
            @seek="seekTo"
            @select="selectedId = $event"
            @resize-hold="setHold"
            @shift-card="setShift"
          />
          <!-- Inspector for the selected block -->
          <div
            v-if="selectedEvent || selectedPlace"
            class="flex flex-wrap items-center gap-3 rounded-input border border-border px-3 py-2 text-xs"
          >
            <span class="font-medium">{{
              selectedPlace ? selectedPlace.label : t(`film.events.kind.${selectedEvent!.kind}`)
            }}</span>
            <template v-if="selectedEvent && selectedHold !== null">
              <label class="flex flex-1 items-center gap-2">
                {{ t('film.timeline.holdLength') }}
                <input
                  type="range"
                  class="flex-1 accent-primary"
                  :min="HOLD_RANGE_S[0]"
                  :max="HOLD_RANGE_S[1]"
                  step="0.1"
                  :value="selectedHold"
                  :disabled="exporting"
                  @input="
                    setHold(selectedEvent.id, Number(($event.target as HTMLInputElement).value))
                  "
                />
                <span class="w-10 tabular-nums">{{ selectedHold.toFixed(1) }} s</span>
              </label>
            </template>
            <template v-else-if="selectedEvent">
              <label class="flex flex-1 items-center gap-2">
                {{ t('film.timeline.shift') }}
                <input
                  type="range"
                  class="flex-1 accent-primary"
                  min="-4"
                  max="4"
                  step="0.1"
                  :value="edits.shifts[selectedEvent.id] ?? 0"
                  :disabled="exporting"
                  @input="
                    setShift(selectedEvent.id, Number(($event.target as HTMLInputElement).value))
                  "
                />
                <span class="w-12 tabular-nums"
                  >{{ (edits.shifts[selectedEvent.id] ?? 0).toFixed(1) }} s</span
                >
              </label>
            </template>
            <Button
              v-if="selectedEvent"
              variant="ghost"
              size="sm"
              :disabled="exporting"
              @click="resetSelected"
              >{{ t('film.timeline.reset') }}</Button
            >
            <Button
              variant="ghost"
              size="icon"
              :aria-label="t('film.timeline.close')"
              @click="selectedId = null"
            >
              <X class="size-4" />
            </Button>
          </div>
          <p class="text-hint">{{ t('film.timelineHint') }}</p>
        </Card>
      </div>

      <!-- Controls -->
      <Card class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <Label>{{ t('film.template.label') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="id in FILM_TEMPLATE_IDS"
              :key="id"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(edits.template === id)"
              :disabled="exporting"
              @click="edits.template = id"
            >
              {{ t(`film.template.${id}`) }}
            </button>
          </div>
          <p class="text-hint">{{ t(`film.template.${edits.template}Hint`) }}</p>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('film.aspect.label') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="a in ['landscape', 'portrait'] as const"
              :key="a"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(aspect === a)"
              :disabled="exporting"
              @click="edits.aspect = a"
            >
              {{ t(`film.aspect.${a}`) }}
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('film.duration') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="d in DURATIONS"
              :key="d"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(durationS === d)"
              :disabled="exporting"
              @click="edits.durationS = d"
            >
              {{ t('film.seconds', { n: d }) }}
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('film.basemap') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in BASEMAP_PRESETS"
              :key="preset.id"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(basemap === preset.id)"
              :disabled="exporting"
              @click="basemap = preset.id"
            >
              {{ t(preset.labelKey) }}
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('film.color') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="mode in colorModes"
              :key="mode"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(colorMode === mode)"
              :disabled="exporting"
              @click="pickColor(mode)"
            >
              {{ t(`activities.map3d.color.${mode}`) }}
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between">
            <Label for="film-title">{{ t('film.titleLabel') }}</Label>
            <Button
              variant="ghost"
              size="sm"
              :disabled="exporting || titleOptions.length === 0"
              @click="edits.title = nextOption(titleOptions, edits.title)"
            >
              <Shuffle class="size-3.5" />
              {{ t('film.copy.next') }}
            </Button>
          </div>
          <Input id="film-title" v-model="edits.title" :disabled="exporting" />
          <div class="flex items-center justify-between">
            <Label for="film-hook">{{ t('film.hookLabel') }}</Label>
            <Button
              variant="ghost"
              size="sm"
              :disabled="exporting || hookOptions.length === 0"
              @click="edits.hook = nextOption(hookOptions, edits.hook)"
            >
              <Shuffle class="size-3.5" />
              {{ t('film.copy.next') }}
            </Button>
          </div>
          <Input
            id="film-hook"
            v-model="edits.hook"
            :placeholder="hookOptions[0] ?? ''"
            :disabled="exporting"
          />
          <p class="text-hint">{{ t('film.copy.hint') }}</p>
          <Switch v-model="edits.showDashboard" :disabled="exporting">{{
            t('film.dashboard')
          }}</Switch>
          <Switch v-if="isOwner" v-model="edits.showPlaces" :disabled="exporting">{{
            t('film.places.toggle')
          }}</Switch>
          <p v-if="isOwner && edits.showPlaces" class="text-hint">
            {{
              routePlaces.pending.value
                ? t('film.places.loading')
                : filmPlaces.length > 0
                  ? t('film.places.found', { n: filmPlaces.length })
                  : t('film.places.none')
            }}
          </p>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('film.music.label') }}</Label>
          <div class="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              :disabled="exporting || music.decoding.value"
              @click="musicInput?.click()"
            >
              <Music class="size-4" />
              {{
                music.decoding.value
                  ? t('film.music.decoding')
                  : music.fileName.value
                    ? t('film.music.change')
                    : t('film.music.pick')
              }}
            </Button>
            <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{
              music.fileName.value
            }}</span>
            <Button
              v-if="music.fileName.value"
              variant="ghost"
              size="icon"
              :aria-label="t('film.music.remove')"
              :disabled="exporting"
              @click="music.clear()"
            >
              <X class="size-4" />
            </Button>
          </div>
          <template v-if="music.fileName.value">
            <label class="flex items-center gap-2 text-xs">
              {{ t('film.music.offset') }}
              <input
                v-model.number="edits.musicOffsetS"
                type="range"
                class="flex-1 accent-primary"
                min="0"
                :max="Math.max(0, Math.floor(music.trackDurationS.value - 1))"
                step="0.5"
                :disabled="exporting"
              />
              <span class="w-12 tabular-nums">{{ edits.musicOffsetS.toFixed(1) }} s</span>
            </label>
            <label class="flex items-center gap-2 text-xs">
              {{ t('film.music.volume') }}
              <input
                v-model.number="edits.musicVolume"
                type="range"
                class="flex-1 accent-primary"
                min="0"
                max="1"
                step="0.05"
                :disabled="exporting"
              />
              <span class="w-12 tabular-nums">{{ Math.round(edits.musicVolume * 100) }}%</span>
            </label>
          </template>
          <p class="text-hint">{{ t('film.music.hint') }}</p>
          <input
            ref="musicInput"
            type="file"
            accept="audio/*"
            class="hidden"
            @change="onMusicFile"
          />
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('film.events.label') }}</Label>
          <p class="text-hint">{{ t('film.events.hint') }}</p>
          <p v-if="events.length === 0" class="text-hint">{{ t('film.events.empty') }}</p>
          <ul class="flex flex-col gap-1">
            <li v-for="e in events" :key="e.id">
              <label
                class="flex cursor-pointer items-center gap-2 rounded-input border border-border px-2 py-1.5 text-xs"
                :class="excluded.has(e.id) ? 'opacity-50' : ''"
              >
                <input
                  type="checkbox"
                  class="accent-primary"
                  :checked="!excluded.has(e.id)"
                  :disabled="exporting"
                  @change="toggleEvent(e.id)"
                />
                <img
                  v-if="e.photo"
                  :src="resolveImageSource(e.photo.thumbUrl)"
                  alt=""
                  class="size-7 rounded object-cover"
                />
                <component :is="EVENT_ICONS[e.kind]" v-else class="size-4 text-muted-foreground" />
                <span class="flex-1 font-medium">{{ t(`film.events.kind.${e.kind}`) }}</span>
                <span class="tabular-nums text-muted-foreground">{{ eventPosition(e) }}</span>
                <span
                  v-if="!excluded.has(e.id) && script && !usedIds.has(e.id)"
                  class="text-amber-600 dark:text-amber-400"
                  >{{ t('film.events.notUsed') }}</span
                >
              </label>
            </li>
          </ul>
          <p v-if="isOwner && photos.length === 0" class="text-hint">
            {{ t('film.events.noPhotos') }}
          </p>
        </div>
      </Card>
    </div>
  </section>
</template>
