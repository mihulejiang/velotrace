<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, onBeforeRouteLeave, useRoute } from 'vue-router'
import {
  ArrowLeft,
  Camera,
  Clapperboard,
  Download,
  Gauge,
  HeartPulse,
  Mountain,
  MountainSnow,
  Music,
  Pause,
  Play,
  Send,
  RotateCcw,
  Shuffle,
  Swords,
  Video,
  X,
  Zap,
} from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorState } from '@/components/ui/error-state'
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
import { downloadBlob } from '@/lib/download'
import { themeColor } from '@/lib/themeColor'
import { formatHmsDuration } from '@/features/activities/utils/format'
import { useVelocutInstalled, useVelocutUrl, wakeVelocutAndWait } from '@/services/runtime'
import {
  createZonedDateTimeFormatter,
  formatZonedDateTime,
  rideLocalDay,
  rideStartMs,
} from '@/utils/datetime'
import { isUuid } from '@/utils/validation'

import FilmTimeline from '../components/FilmTimeline.vue'
import VelocutImportDialog from '../components/VelocutImportDialog.vue'
import VelocutSendDialog from '../components/VelocutSendDialog.vue'
import { useFilmClips } from '../composables/useFilmClips'
import { useFilmMusic, useFilmMusicExport } from '../composables/useFilmMusic'
import { useRoutePlaces } from '@/features/activities/composables/useRoutePlaces'
import { buildFilmFrames, frameAtTime, type FilmCamera, type FilmFrame } from '../utils/filmCamera'
import { hookSuggestions, titleSuggestions, type CopySuggestion } from '../utils/filmCopy'
import { clampHold, loadFilmEdits, saveFilmEdits, type FilmEdits } from '../utils/filmEdits'
import { distanceAtRideTime, type HighlightManifest } from '../utils/filmClips'
import { buildFilmPlaces, distinctPlaces, placeAtDistance } from '../utils/filmPlaces'
import { FILM_TEMPLATE_IDS, FILM_TEMPLATES, HOLD_RANGE_S } from '../utils/filmStyle'
import {
  buildFilmSummary,
  buildIntroLine,
  downsampleProfile,
  filmChannels,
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

const DURATIONS = [15, 30, 60] as const
const FRAME_RATES = [30, 60] as const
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
const { data: activity, isLoading, isError, refetch } = useActivityQuery(activityId)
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
const fps = computed(() => edits.value.fps)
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

// --- Action-camera clips (picked from this device, never uploaded) ---
const clipEdits = computed(() => ({
  offsetS: edits.value.clipOffsetS,
  picks: edits.value.clipPicks,
  inPoints: edits.value.clipIn,
  audio: edits.value.clipAudio,
}))
/** Seconds the clips have by default: the hold budget left after the summit. */
const clipBudgetS = computed(() => {
  const st = style.value
  const introOutro = durationS.value <= 15 ? 4.5 : 6.2
  const summit = selectedEvents.value.some((e) => e.kind === 'summit') ? st.holdS.summit : 0
  return Math.max(0, durationS.value * (1 - st.minRideShare) - introOutro - summit)
})
const clips = useFilmClips({
  activityId,
  track,
  rideStartMs: computed(() => rideStart.value),
  timezone: computed(() => activity.value?.timezone ?? null),
  edits: clipEdits,
  lengthS: computed(() => style.value.holdS.clip),
  budgetS: clipBudgetS,
  lengthOverrides: computed(() => edits.value.holds),
  frameSize: size,
})
const clipInput = ref<HTMLInputElement | null>(null)
async function onClipFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  if (!input.files?.length) return
  pause()
  const files = Array.from(input.files)
  input.value = ''
  // A VeloCut manifest brings hand-picked shots: let the film pick again, preferring them.
  if (files.some((f) => /\.json$/i.test(f.name))) edits.value.clipPicks = null
  await clips.add(files)
}
watch(clips.storeFailed, (failed) => {
  if (failed) toasts.warning(t('film.clips.notKept'))
})
const confirmResetOpen = ref(false)
const confirmClearClipsOpen = ref(false)

async function clearClips(): Promise<void> {
  confirmClearClipsOpen.value = false
  pause()
  await clips.clear()
  edits.value.clipPicks = null
  edits.value.clipIn = {}
}

// --- VeloCut (the user's local vlog editor): import its highlight clips, send it the film ---
const velocutUrl = useVelocutUrl()
const velocutInstalled = useVelocutInstalled()
const canUseVelocut = computed(() => Boolean(velocutUrl.value || velocutInstalled.value))
const launchingVelocut = ref(false)
const velocutImportOpen = ref(false)
const velocutSendOpen = ref(false)
async function ensureVelocutOnline(): Promise<boolean> {
  if (velocutUrl.value) return true
  if (!velocutInstalled.value || launchingVelocut.value) return false
  launchingVelocut.value = true
  try {
    const resolved = await wakeVelocutAndWait('/')
    if (!resolved) {
      toasts.error(t('film.velocut.errors.launchFailed'))
      return false
    }
    return true
  } finally {
    launchingVelocut.value = false
  }
}
async function openVelocutImport(): Promise<void> {
  if (await ensureVelocutOnline()) velocutImportOpen.value = true
}
async function openVelocutSend(): Promise<void> {
  if (await ensureVelocutOnline()) velocutSendOpen.value = true
}
async function onVelocutImport(files: File[], manifest: HighlightManifest): Promise<void> {
  pause()
  edits.value.clipPicks = null
  await clips.add(files, manifest)
  toasts.success(t('film.velocut.imported', { n: files.length }))
}

function toggleClip(id: string): void {
  const current = edits.value.clipPicks ?? [...clips.chosenIds.value]
  edits.value.clipPicks = current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
}
function clipClock(startMs: number | null): string {
  if (startMs === null) return '–'
  try {
    return createZonedDateTimeFormatter(locale.value, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZone: activity.value?.timezone ?? undefined,
    }).format(startMs)
  } catch {
    return '–'
  }
}
/** Everything the film can feature: detected moments the user kept, and the chosen clips. */
const filmEvents = computed(() => [...selectedEvents.value, ...clips.events.value])
const eventsById = computed(
  () => new Map([...events.value, ...clips.events.value].map((e) => [e.id, e])),
)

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
  clips.sounds,
)
const musicInput = ref<HTMLInputElement | null>(null)
async function onMusicFile(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  pause()
  await music.load(file)
  ;(event.target as HTMLInputElement).value = ''
}

const script = computed<FilmScript | null>(() =>
  canShowRoute.value
    ? buildFilmScript(track.value, filmEvents.value, {
        durationS: durationS.value,
        fps: fps.value,
        style: style.value,
        holdOverrides: { ...clips.holdDefaults.value, ...edits.value.holds },
        cardShifts: edits.value.shifts,
        beats: music.beats.value,
        places: filmPlaces.value,
        rideDistanceAt: (timeS) => distanceAtRideTime(track.value, timeS),
      })
    : null,
)

// The clips' own sound follows where the script puts them (debounced while dragging).
let soundTimer: ReturnType<typeof setTimeout> | null = null
watch([script, () => edits.value.clipAudio], () => {
  if (soundTimer) clearTimeout(soundTimer)
  soundTimer = setTimeout(() => void clips.updateSounds(script.value, clips.events.value), 400)
})

// --- Timeline selection and edits ---
const selectedId = ref<string | null>(null)
const selectedEvent = computed(() =>
  selectedId.value ? (eventsById.value.get(selectedId.value) ?? null) : null,
)
const selectedHold = computed(() => {
  const id = selectedId.value
  const seg = script.value?.segments.find(
    (x) => (x.kind === 'hold' || x.kind === 'clip') && x.eventId === id,
  )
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
  confirmResetOpen.value = false
  edits.value.holds = {}
  edits.value.shifts = {}
  edits.value.excluded = []
  edits.value.clipPicks = null
  edits.value.clipIn = {}
}
/** In-point range of the selected clip, and its current in-point. */
const selectedClip = computed(() => {
  const e = selectedEvent.value
  const source = e?.clip ? clips.sources.value.find((x) => x.id === e.clip!.clipId) : undefined
  if (!e?.clip || !source || selectedHold.value === null) return null
  return {
    id: source.id,
    inS: e.clip.inS,
    maxIn: Math.max(0, source.durationS - selectedHold.value),
  }
})
function setClipIn(id: string, seconds: number): void {
  edits.value.clipIn = { ...edits.value.clipIn, [id]: Math.round(seconds * 10) / 10 }
}
function seekTo(t: number): void {
  currentT.value = Math.min(script.value?.durationS ?? 0, Math.max(0, t))
  if (playing.value) music.playFrom(currentT.value)
  renderPreview()
}
const usedIds = computed(() => new Set(script.value?.usedEventIds ?? []))

const EVENT_ICONS: Record<FilmEventKind, unknown> = {
  photo: Camera,
  clip: Video,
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
  const startParts = clockFormatter.value?.formatToParts(rideStart.value ?? 0)
  const hour =
    startParts && rideStart.value !== null
      ? Number(startParts.find((p) => p.type === 'hour')?.value)
      : NaN
  const month =
    rideStart.value !== null ? Number(rideLocalDay(a.startTime, a.timezone).slice(5, 7)) : NaN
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
    return createZonedDateTimeFormatter(locale.value, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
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
      return start !== null && timeS !== null && f ? f.format(start + timeS * 1000) : null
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
    ? buildFilmFrames(script.value, track.value, filmEvents.value, {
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

watch([size, basemap, canShowRoute, mapContainer], () => void setupMap(), { flush: 'post' })
watch(colorStops, (stops) => {
  filmMap?.setColorStops(stops)
  renderPreview()
})

const currentT = ref(0)
const playing = ref(false)
let rafId: number | null = null
let lastTs = 0

function dashboardAlpha(t: number): number {
  const s = script.value
  if (!s) return 0
  const intro = s.segments[0]!
  const outro = s.segments[s.segments.length - 1]!
  const fadeIn = Math.min(1, Math.max(0, (t - (intro.t1 - 0.5)) / 0.5))
  const fadeOut = 1 - Math.min(1, Math.max(0, (t - outro.t0) / 0.5))
  return Math.min(fadeIn, fadeOut)
}

/** The clip playing at film time `t`, with its excerpt time and fade, or `null`. */
function clipAt(t: number): { id: string; clipT: number; alpha: number } | null {
  const seg = script.value?.segments.find((x) => x.kind === 'clip' && t >= x.t0 && t < x.t1)
  if (!seg || seg.kind !== 'clip') return null
  const e = eventsById.value.get(seg.eventId)
  if (!e?.clip) return null
  const fade = 0.3
  return {
    id: e.clip.clipId,
    clipT: e.clip.inS + (t - seg.t0),
    alpha: Math.max(0, Math.min(1, (t - seg.t0) / fade, (seg.t1 - t) / fade)),
  }
}

/** Draws the overlay of `frame` (already applied to the map) onto `ctx`. */
function drawOverlay(
  frame: FilmFrame,
  ctx: CanvasRenderingContext2D,
  clipFrame: { frame: CanvasImageSource; size: { width: number; height: number } } | null = null,
): void {
  const s = script.value
  const c = content.value
  if (!s || !c || !filmMap) return
  const sample = sampleAtDistance(track.value, frame.distanceM)
  const alpha = dashboardAlpha(frame.t)
  const pins = selectedEvents.value
    .filter((e) => e.kind === 'photo' && usedIds.value.has(e.id))
    .flatMap((e) => {
      const p = e.photo ? filmMap!.project(e.photo.lng, e.photo.lat) : null
      return p ? [p] : []
    })
  const clip = clipAt(frame.t)
  drawFilmHud(ctx, size.value.width, size.value.height, c, {
    t: frame.t,
    sample,
    totalM: s.totalM,
    dashboardAlpha: alpha,
    cards: activeCards(s, frame.t),
    cursor: alpha > 0 ? filmMap.project(sample.lng, sample.lat) : null,
    pins,
    clip: clip
      ? {
          frame: clipFrame?.frame ?? null,
          frameSize: clipFrame?.size ?? null,
          map: filmMap.canvas,
          alpha: clip.alpha,
        }
      : null,
  })
}

function renderPreview(): void {
  if (!mapReady.value || !filmMap || frames.value.length === 0 || exporting.value) return
  // Between two export frames the preview blends them, so it moves at the display's own rate.
  const frame = frameAtTime(frames.value, currentT.value, fps.value)
  filmMap.setFrame(frame.camera, frame.distanceM)
  const ctx = overlay.value?.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, size.value.width, size.value.height)
  drawOverlay(frame, ctx, previewClipFrame(frame.t))
}

/** The clip frame for the preview at film time `t` (decoded at half size, redrawn when ready). */
function previewClipFrame(
  t: number,
): { frame: CanvasImageSource; size: { width: number; height: number } } | null {
  const clip = clipAt(t)
  return clip ? clips.previewFrame(clip.id, clip.clipT, renderPreview) : null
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
const prepareMusic = useFilmMusicExport(music, exporting)
const exportProgress = ref(0)
/** The last exported film, kept so it can also be sent to VeloCut. */
const exportedFilm = shallowRef<{ blob: Blob; filename: string } | null>(null)
let exportAbort: AbortController | null = null

// Any edit invalidates the previously exported MP4 so a stale file is never sent to VeloCut.
watch(
  [edits, basemap, colorMode, () => clips.sources.value, () => music.mixed.value],
  () => {
    exportedFilm.value = null
  },
  { deep: true },
)

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!exporting.value) return
  event.preventDefault()
  event.returnValue = ''
}

onBeforeRouteLeave(() => {
  if (!exporting.value) return true
  return window.confirm(t('film.export.leaveConfirm'))
})

function onKeyDown(event: KeyboardEvent): void {
  if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey) return
  if (!mapReady.value || exporting.value) return
  if (
    confirmResetOpen.value ||
    confirmClearClipsOpen.value ||
    velocutImportOpen.value ||
    velocutSendOpen.value
  ) {
    return
  }
  const target = event.target
  if (target instanceof HTMLElement) {
    const tag = target.tagName
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      tag === 'BUTTON' ||
      tag === 'A' ||
      target.isContentEditable ||
      target.closest('[role="dialog"]') !== null
    ) {
      return
    }
  }
  event.preventDefault()
  if (playing.value) pause()
  else play()
}

async function startExport(): Promise<void> {
  const s = script.value
  if (!s || !filmMap || !mapReady.value || exporting.value) return
  pause()
  exporting.value = true
  exportProgress.value = 0
  exportAbort = new AbortController()
  const map = filmMap
  const { width, height } = size.value
  try {
    await document.fonts.ready
    if (!(await prepareMusic()) || exportAbort.signal.aborted) return
    const result = await exportFilm({
      width,
      height,
      fps: fps.value,
      frameCount: frames.value.length,
      signal: exportAbort.signal,
      audio: music.mixed.value,
      onProgress: (done, total) => (exportProgress.value = done / total),
      drawFrame: async (index, ctx) => {
        const frame = frames.value[index]!
        map.setFrame(frame.camera, frame.distanceM)
        const complete = await map.waitForTiles()
        if (map.canvas) ctx.drawImage(map.canvas, 0, 0, width, height)
        const clip = clipAt(frame.t)
        const clipCanvas = clip ? await clips.exportFrames(clip.id)?.frameAt(clip.clipT) : null
        drawOverlay(frame, ctx, clipCanvas ? { frame: clipCanvas, size: { width, height } } : null)
        return complete
      },
    }).finally(() => clips.disposeExportFrames())
    const day = rideLocalDay(activity.value?.startTime ?? null, activity.value?.timezone ?? null)
    const filename = `velotrace-${day}-${aspect.value}-${s.durationS}s${fps.value === 60 ? '-60fps' : ''}.mp4`
    exportedFilm.value = { blob: result.blob, filename }
    await downloadBlob(result.blob, filename)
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
  window.addEventListener('beforeunload', onBeforeUnload)
  window.addEventListener('keydown', onKeyDown)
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
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('keydown', onKeyDown)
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
        <Button v-if="activityId && isOwner" as-child variant="outline" :disabled="exporting">
          <RouterLink :to="{ name: 'activity-compare', params: { id: activityId } }">
            <Swords class="size-4" />
            {{ t('film.compare.open') }}
          </RouterLink>
        </Button>
        <Button
          v-if="canUseVelocut && activityId && exportedFilm && !exporting"
          variant="outline"
          :disabled="launchingVelocut"
          @click="openVelocutSend"
        >
          <Send class="size-4" />
          {{ launchingVelocut ? t('film.velocut.launching') : t('film.velocut.send') }}
        </Button>
        <Button v-if="exporting" variant="outline" @click="cancelExport">
          <X class="size-4" />
          {{ t('film.export.cancel') }}
        </Button>
        <Button :disabled="!mapReady || exporting || music.decoding.value" @click="startExport">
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
    <ErrorState
      v-else-if="isError"
      :title="t('activities.error.title')"
      :description="t('activities.error.description')"
      @retry="refetch"
    >
      <template #action="{ retry }">
        <Button variant="outline" size="sm" @click="retry">{{
          t('activities.error.retry')
        }}</Button>
      </template>
    </ErrorState>
    <Card v-else-if="!activity" class="py-12 text-center text-body">{{ t('film.notFound') }}</Card>
    <Card v-else-if="!canShowRoute && streams" class="py-12 text-center text-body">{{
      t('film.noRoute')
    }}</Card>

    <div
      v-else
      class="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start"
    >
      <div class="flex flex-col gap-2 lg:sticky lg:top-[4.25rem]">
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
              @click="confirmResetOpen = true"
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
            <template v-if="selectedClip">
              <label class="flex flex-1 items-center gap-2">
                {{ t('film.clips.inPoint') }}
                <input
                  type="range"
                  class="flex-1 accent-primary"
                  min="0"
                  :max="selectedClip.maxIn"
                  step="0.1"
                  :value="selectedClip.inS"
                  :disabled="exporting"
                  @input="
                    setClipIn(selectedClip.id, Number(($event.target as HTMLInputElement).value))
                  "
                />
                <span class="w-12 tabular-nums">{{ selectedClip.inS.toFixed(1) }} s</span>
              </label>
            </template>
            <template v-else-if="selectedEvent && selectedHold === null">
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
          <Label>{{ t('film.fps.label') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="r in FRAME_RATES"
              :key="r"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(fps === r)"
              :disabled="exporting"
              @click="edits.fps = r"
            >
              {{ t('film.fps.option', { n: r }) }}
            </button>
          </div>
          <p class="text-hint">{{ t('film.fps.hint') }}</p>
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
          <Label>{{ t('film.clips.label') }}</Label>
          <div class="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              :disabled="exporting || clips.loading.value"
              @click="clipInput?.click()"
            >
              <Video class="size-4" />
              {{ clips.loading.value ? t('film.clips.reading') : t('film.clips.pick') }}
            </Button>
            <span
              v-if="clips.sources.value.length > 0"
              class="flex-1 text-xs text-muted-foreground"
            >
              {{
                t('film.clips.summary', {
                  used: clips.chosen.value.length,
                  total: clips.sources.value.length,
                })
              }}
            </span>
            <Button
              v-if="clips.sources.value.length > 0"
              variant="ghost"
              size="sm"
              :title="t('film.clips.remove')"
              :disabled="exporting || clips.loading.value"
              @click="confirmClearClipsOpen = true"
            >
              <X class="size-4" />
              {{ t('film.clips.clear') }}
            </Button>
          </div>
          <Button
            v-if="canUseVelocut && activityId"
            variant="outline"
            size="sm"
            class="self-start"
            :disabled="exporting || clips.loading.value || launchingVelocut"
            @click="openVelocutImport"
          >
            <Clapperboard class="size-4" />
            {{ launchingVelocut ? t('film.velocut.launching') : t('film.velocut.import') }}
          </Button>
          <template v-if="clips.sources.value.length > 0">
            <label class="flex items-center gap-2 text-xs">
              {{ t('film.clips.offset') }}
              <input
                v-model.number="edits.clipOffsetS"
                type="number"
                class="w-20 rounded-input border border-border bg-transparent px-2 py-1 tabular-nums"
                step="1"
                :disabled="exporting"
              />
              <span class="text-muted-foreground">{{ t('film.clips.offsetUnit') }}</span>
            </label>
            <Switch v-model="edits.clipAudio" :disabled="exporting">{{
              t('film.clips.audio')
            }}</Switch>
            <ul class="flex max-h-56 flex-col gap-1 overflow-y-auto">
              <li v-for="c in clips.aligned.value" :key="c.source.id">
                <label
                  class="flex items-center gap-2 rounded-input border border-border px-2 py-1 text-xs"
                  :class="c.status === 'ok' ? 'cursor-pointer' : 'opacity-50'"
                >
                  <input
                    type="checkbox"
                    class="accent-primary"
                    :checked="clips.chosenIds.value.has(c.source.id)"
                    :disabled="exporting || c.status !== 'ok'"
                    @change="toggleClip(c.source.id)"
                  />
                  <span class="tabular-nums">{{ clipClock(c.source.startMs) }}</span>
                  <span class="flex-1 truncate text-muted-foreground">{{ c.source.name }}</span>
                  <span class="tabular-nums text-muted-foreground"
                    >{{ c.source.durationS.toFixed(0) }} s</span
                  >
                  <span v-if="c.status !== 'ok'" class="text-amber-600 dark:text-amber-400">{{
                    t(`film.clips.status.${c.status}`)
                  }}</span>
                  <span
                    v-else-if="
                      clips.chosenIds.value.has(c.source.id) &&
                      script &&
                      !usedIds.has(`clip-${c.source.id}`)
                    "
                    class="text-amber-600 dark:text-amber-400"
                    >{{ t('film.events.notUsed') }}</span
                  >
                </label>
              </li>
            </ul>
          </template>
          <p class="text-hint">{{ t('film.clips.hint') }}</p>
          <input
            ref="clipInput"
            type="file"
            accept="video/*,.json,application/json"
            multiple
            class="hidden"
            @change="onClipFiles"
          />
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
          <p v-if="music.error.value" class="text-field-error" aria-live="polite">
            {{ t('film.music.decodeFailed') }}
          </p>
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
    <VelocutImportDialog
      v-if="velocutUrl && activityId"
      v-model:open="velocutImportOpen"
      :base="velocutUrl"
      :activity-id="activityId"
      @imported="onVelocutImport"
    />
    <VelocutSendDialog
      v-if="velocutUrl && activityId && exportedFilm"
      v-model:open="velocutSendOpen"
      :base="velocutUrl"
      :activity-id="activityId"
      :film="exportedFilm"
    />
    <ConfirmDialog
      v-model:open="confirmResetOpen"
      :title="t('film.confirm.resetTitle')"
      :description="t('film.confirm.resetDescription')"
      :confirm-label="t('film.timeline.resetAll')"
      :cancel-label="t('film.confirm.cancel')"
      :close-label="t('film.timeline.close')"
      @confirm="resetEdits"
    />
    <ConfirmDialog
      v-model:open="confirmClearClipsOpen"
      :title="t('film.confirm.clearClipsTitle')"
      :description="t('film.confirm.clearClipsDescription')"
      :confirm-label="t('film.clips.clear')"
      :cancel-label="t('film.confirm.cancel')"
      :close-label="t('film.timeline.close')"
      @confirm="clearClips"
    />
  </section>
</template>
