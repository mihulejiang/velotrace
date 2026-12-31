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
  Maximize2,
  Minimize2,
  Smartphone,
  StepBack,
  Timer,
  AlignCenterHorizontal,
  MessageCircle,
  Heart,
  Share2,
  HeartPulse,
  Mountain,
  MountainSnow,
  Pause,
  Play,
  Send,
  RotateCcw,
  Shuffle,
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
import { vPhotoSource, setPhotoSource } from '@/features/heatmap/utils/photoSource'
import { useCreationBack } from '@/composables/useCreationBack'
import { useToasts } from '@/composables/useToasts'
import { useAuthStore } from '@/features/auth/stores/auth'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  useActivityQuery,
  useActivityStreamsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import { buildMetricVisibility, canViewField } from '@/features/activities/utils/privacy'
import SharePrivacyControls from '@/components/SharePrivacyControls.vue'
import { useShareRide } from '@/composables/useShareRide'
import {
  availableColorModes,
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
import { registerBackHandler } from '@/lib/nativeBack'
import { formatHmsDuration } from '@/features/activities/utils/format'
import { useVelocutInstalled, useVelocutUrl, wakeVelocutAndWait } from '@/services/runtime'
import {
  createZonedDateTimeFormatter,
  formatZonedDateTime,
  rideLocalDay,
  rideStartMs,
} from '@/utils/datetime'
import { isUuid } from '@/utils/validation'

import FilmMusicPicker from '../components/FilmMusicPicker.vue'
import ClipSyncDialog from '../components/ClipSyncDialog.vue'
import FilmTimeline from '../components/FilmTimeline.vue'
import VelocutImportDialog from '../components/VelocutImportDialog.vue'
import VelocutSendDialog from '../components/VelocutSendDialog.vue'
import { useExportedFilm } from '../composables/useExportedFilm'
import { useFilmClips } from '../composables/useFilmClips'
import { useFilmMusic, useFilmMusicExport } from '../composables/useFilmMusic'
import { useRoutePlaces } from '@/features/activities/composables/useRoutePlaces'
import {
  buildFilmFrames,
  filmTopBias,
  frameAtTime,
  type FilmCamera,
  type FilmFrame,
} from '../utils/filmCamera'
import { hookSuggestions, titleSuggestions, type CopySuggestion } from '../utils/filmCopy'
import {
  clampHold,
  CLIP_OFFSET_RANGE_S,
  loadFilmEdits,
  parseFilmEdits,
  saveFilmEdits,
  visibleFilmChannels,
  type FilmEdits,
} from '../utils/filmEdits'
import { distanceAtRideTime, type HighlightManifest } from '../utils/filmClips'
import { buildFilmPlaces, distinctPlaces, placeAtDistance } from '../utils/filmPlaces'
import {
  FILM_CLIP_INSET_IDS,
  FILM_HUD_STYLE_IDS,
  FILM_TEMPLATE_IDS,
  FILM_TEMPLATES,
  HOLD_RANGE_S,
  type FilmHudStyle,
} from '../utils/filmStyle'
import {
  buildFilmSummary,
  buildIntroLine,
  dashboardChannels,
  filmAscentAt,
  downsampleMiniRoute,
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
  type FilmChannel,
  type FilmHudContent,
  type FilmUnitKey,
} from '../utils/filmHud'
import { TELEMETRY_SYMBOLS, PORTRAIT_INSETS } from '../utils/filmHudDrawing'
import { routeColorStops } from '../utils/filmLayers'
import {
  FILM_PIXEL_RATIO,
  FilmMap,
  filmBasemapAttribution,
  recommendedExaggeration,
} from '../utils/filmRenderer'
import {
  activeCards,
  buildFilmScript,
  filmHoldBudget,
  holdLimit,
  timeAtDistance,
  type FilmScript,
} from '../utils/filmScript'
import {
  prepareFilmTrack,
  projectedTrackHeading,
  sampleAtDistance,
  sampleAtRideTime,
} from '../utils/filmTrack'

const DURATIONS = [15, 30, 60] as const
const FRAME_RATES = [30, 60] as const

const route = useRoute()
const goBack = useCreationBack()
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
const { data: sourceActivity, isLoading, isError, refetch } = useActivityQuery(activityId)
const {
  data: streams,
  isError: streamsError,
  refetch: reloadStreams,
} = useActivityStreamsQuery(
  activityId,
  computed(() => !!sourceActivity.value),
)
const {
  activity,
  track: sharePoints,
  privacy,
  invalidRange,
  isSegment,
  scopeKey,
} = useShareRide(sourceActivity, streams, activityId)
const mediaAllowed = computed(
  () =>
    !!activity.value?.startTime &&
    !activity.value.privacy.hideLocation &&
    !activity.value.privacy.hideMap &&
    !invalidRange.value,
)
const backLink = computed(() => ({
  name: route.query.studio === '1' ? 'activity-create' : 'activity',
  params: { id: activityId.value! },
  query: {
    fromM: route.query.fromM,
    toM: route.query.toM,
    fromIndex: route.query.fromIndex,
    toIndex: route.query.toIndex,
  },
}))
const backLabel = computed(() =>
  t(route.query.studio === '1' ? 'home.creation.title' : 'film.back'),
)
const highlight = computed(() => route.query.highlight === '1')
const guide = ref(false)
const panels = ['style', 'timeline', 'data', 'events', 'clips', 'music'] as const
const panel = ref<(typeof panels)[number]>('style')
const settings = ref<HTMLElement | null>(null)
watch(
  panel,
  () => {
    if (settings.value) settings.value.scrollTop = 0
  },
  { flush: 'post' },
)
const currentUserId = computed(() =>
  auth.isAuthenticated ? (currentUser.value?.id ?? null) : null,
)

// Samples as recorded (for peak values that match the activity's own maxima), and a copy with
// speed, heart rate, power and cadence smoothed for the dashboard.
const rawTrack = computed(() => prepareFilmTrack(sharePoints.value, 0))
const track = computed(() => prepareFilmTrack(rawTrack.value))
const canShowRoute = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideMap', null) &&
    (track.value.at(-1)?.distanceM ?? 0) > 0,
)
const visibility = computed(() =>
  activity.value ? buildMetricVisibility(activity.value, null) : null,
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
  computed(
    () =>
      mediaAllowed.value && auth.isAuthenticated && isOwner.value && !!photoRange.value.startDate,
  ),
)
// Server-provided place distances use the full ride's origin.
const showLocations = computed(
  () =>
    isOwner.value &&
    !isSegment.value &&
    !activity.value?.privacy.hideLocation &&
    !activity.value?.privacy.hideStartTime,
)
function selectedPhoto(takenAt: string | null) {
  if (!isSegment.value) return true
  const at = rideStartMs(takenAt)
  const start = rideStartMs(activity.value?.startTime ?? null)
  const length = activity.value?.totalElapsedTime
  return at !== null && start !== null && !!length && at >= start && at <= start + length * 1000
}
const photos = computed<FilmPhoto[]>(() =>
  (photoData.value?.photos ?? [])
    .filter(
      (p) => mediaAllowed.value && p.activityId === activityId.value && selectedPhoto(p.takenAt),
    )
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
const edits = ref<FilmEdits>(parseFilmEdits(null))
const requestedDuration = computed(() => DURATIONS.find((d) => String(d) === route.query.duration))
const draftKey = computed(() => {
  if (!scopeKey.value) return ''
  // Old activity-only keys have no editor identity, even on a public ride.
  const id = (currentUserId.value ?? 'guest') + ':' + scopeKey.value
  if (highlight.value) return id + ':highlight'
  if (route.query.template === 'climb') return id + ':climb'
  return requestedDuration.value ? id + ':duration-' + requestedDuration.value : id
})
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: (() => void) | null = null
function flushDraft() {
  if (saveTimer) clearTimeout(saveTimer)
  pendingSave?.()
  pendingSave = null
  saveTimer = null
}
watch(
  draftKey,
  (id) => {
    flushDraft()
    const next = currentUserId.value && id ? loadFilmEdits(id) : parseFilmEdits(null)
    if (requestedDuration.value) next.durationS = requestedDuration.value
    if (highlight.value) {
      next.durationS = 15
      next.template = 'beat'
      next.aspect = 'portrait'
    }
    if (route.query.template === 'climb') next.template = 'climb'
    edits.value = next
  },
  { immediate: true, flush: 'sync' },
)
watch(
  edits,
  (value) => {
    const id = draftKey.value
    if (!id || !currentUserId.value || invalidRange.value) return
    if (saveTimer) clearTimeout(saveTimer)
    pendingSave = () => saveFilmEdits(id, value)
    saveTimer = setTimeout(flushDraft, 300)
  },
  { deep: true },
)
const aspect = computed(() => edits.value.aspect)
const durationS = computed(() => edits.value.durationS)
const fps = computed(() => edits.value.fps)
const style = computed(() => FILM_TEMPLATES[edits.value.template])
const resolvedHudStyle = computed<FilmHudStyle>(() => {
  if (edits.value.hudStyle !== null) return edits.value.hudStyle
  return edits.value.showDashboard ? style.value.defaultHudStyle : 'off'
})
const showDashboard = computed(() => resolvedHudStyle.value !== 'off')
function pickHudStyle(mode: FilmHudStyle | null): void {
  edits.value.hudStyle = mode
  edits.value.showDashboard = mode !== 'off'
}
const availableChannels = computed(() => filmChannels(track.value))
const ascentAt = computed(() => filmAscentAt(track.value))
const profile = computed(() => downsampleProfile(track.value))
const miniRoute = computed(() => downsampleMiniRoute(track.value))
function toggleChannel(channel: FilmChannel): void {
  const hidden = edits.value.hiddenChannels
  edits.value.hiddenChannels = hidden.includes(channel)
    ? hidden.filter((item) => item !== channel)
    : [...hidden, channel]
}
const basemap = ref<BasemapId>('satellite')
const colorMode = ref<TrackColorMode>('grade')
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
// timeS starts at the first GPS fix. A privacy mask may remove that fix but
// keeps the surviving points' original offsets.
const rideStart = computed(() => {
  const start = rideStartMs(activity.value?.startTime ?? null)
  if (start === null) return null
  const first = sharePoints.value[0]
  if (first?.timestampMs == null || first.timeS === null) return start
  const origin = first.timestampMs - first.timeS * 1000
  return Number.isFinite(new Date(origin).getTime()) ? origin : start
})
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
/** Leave room for the actual summit duration, including a saved edit from a longer film. */
const clipBudgetS = computed(() => {
  const st = style.value
  const budget = filmHoldBudget(durationS.value, st)
  const summit = selectedEvents.value.find((e) => e.kind === 'summit')
  if (!summit) return budget
  return budget - Math.min(holdLimit(budget), edits.value.holds[summit.id] ?? st.holdS.summit)
})
const syncId = ref<string | null>(null)
const clips = useFilmClips({
  accountId: currentUserId,
  activityId: computed(() => (mediaAllowed.value ? activityId.value : null)),
  track: sharePoints,
  rideStartMs: computed(() => rideStart.value),
  timezone: computed(() => activity.value?.timezone ?? null),
  edits: clipEdits,
  lengthS: computed(() => style.value.holdS.clip),
  budgetS: clipBudgetS,
  lengthOverrides: computed(() => edits.value.holds),
  frameSize: size,
})
const syncSelection = computed(() => {
  const clip = clips.aligned.value.find((c) => c.source.id === syncId.value)
  if (!clip || !mediaAllowed.value || rideStart.value === null) return null
  const file = clips.fileFor(clip.source.id)
  return file ? { file, clip, startMs: rideStart.value } : null
})
function openSync(id: string) {
  pause()
  syncId.value = id
}
function setOffset(offset: number) {
  if (!Number.isFinite(offset)) return
  pause()
  edits.value.clipOffsetS = Math.max(
    CLIP_OFFSET_RANGE_S[0],
    Math.min(CLIP_OFFSET_RANGE_S[1], offset),
  )
}
function changeOffset(event: Event): void {
  const field = event.target as HTMLInputElement
  setOffset(field.valueAsNumber)
  // A clamped or invalid edit may leave the reactive value unchanged.
  field.value = String(edits.value.clipOffsetS)
}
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
const filmEvents = computed(() => [
  ...selectedEvents.value,
  ...(mediaAllowed.value ? clips.events.value : []),
])
const eventsById = computed(
  () => new Map([...events.value, ...clips.events.value].map((e) => [e.id, e])),
)

// --- Places along the route (reverse-geocoded on the server, owner only) ---
const routePlaces = useRoutePlaces(activityId, () => showLocations.value && edits.value.showPlaces)
const filmPlaces = computed(() =>
  showLocations.value && edits.value.showPlaces ? buildFilmPlaces(routePlaces.places.value) : [],
)

// --- Music ---
const music = useFilmMusic(
  computed(() => durationS.value),
  computed(() => edits.value.musicOffsetS),
  computed(() => edits.value.musicVolume),
  clips.sounds,
)
watch(currentUserId, () => music.clear(), { flush: 'sync' })

const script = computed<FilmScript | null>(() =>
  canShowRoute.value
    ? buildFilmScript(track.value, filmEvents.value, {
        durationS: durationS.value,
        fps: fps.value,
        style: style.value,
        highlight: highlight.value,
        holdOverrides: { ...edits.value.holds, ...clips.holdDefaults.value },
        cardShifts: edits.value.shifts,
        beats: music.beats.value,
        places: filmPlaces.value,
        rideDistanceAt: (timeS) => distanceAtRideTime(sharePoints.value, timeS),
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
const inspector = ref<HTMLElement | null>(null)
function revealInspector() {
  const viewport = inspector.value?.parentElement
  if (viewport) viewport.scrollTop = 0
}
watch([selectedId, panel], revealInspector, { flush: 'post' })
function selectTimeline(id: string | null) {
  if (id === selectedId.value) revealInspector()
  selectedId.value = id
}
const selectedEvent = computed(() =>
  selectedId.value ? (eventsById.value.get(selectedId.value) ?? null) : null,
)
const selectedHold = computed(() => {
  const id = selectedId.value
  const seg = script.value?.segments.find(
    (x) => (x.kind === 'hold' || x.kind === 'clip') && x.eventId === id,
  )
  return seg ? Number((seg.t1 - seg.t0).toFixed(6)) : null
})
const selectedPlace = computed(
  () => script.value?.cards.find((c) => c.kind === 'place' && c.id === selectedId.value) ?? null,
)
function setHold(id: string, seconds: number): void {
  if (id !== selectedId.value || selectedHold.value === null || exporting.value) return
  const length = Math.min(selectedHoldLimit.value, clampHold(seconds))
  if (length === selectedHold.value) return
  edits.value.holds = { ...edits.value.holds, [id]: length }
  previewSelection(id)
}
function setShift(id: string, seconds: number): void {
  edits.value.shifts = { ...edits.value.shifts, [id]: seconds }
}
function previewSelection(id: string) {
  const card = script.value?.cards.find((item) => item.id === id)
  if (card) scrub(card.t0 + Math.min(1, (card.t1 - card.t0) / 2))
}
const canResetSelection = computed(() => {
  const id = selectedId.value
  const clip = selectedEvent.value?.clip
  return (
    !!id &&
    (edits.value.holds[id] !== undefined ||
      edits.value.shifts[id] !== undefined ||
      (!!clip && edits.value.clipIn[clip.clipId] !== undefined))
  )
})
function resetSelected(): void {
  const id = selectedId.value
  if (!id || !canResetSelection.value || exporting.value) return
  const clip = selectedEvent.value?.clip
  if (clip) {
    const clipIn = { ...edits.value.clipIn }
    delete clipIn[clip.clipId]
    edits.value.clipIn = clipIn
  }
  const holds = { ...edits.value.holds }
  const shifts = { ...edits.value.shifts }
  delete holds[id]
  delete shifts[id]
  edits.value.holds = holds
  edits.value.shifts = shifts
  previewSelection(id)
  toasts.success(t('film.timeline.restored'))
}
function resetEdits(): void {
  confirmResetOpen.value = false
  edits.value.holds = {}
  edits.value.shifts = {}
  edits.value.excluded = []
  edits.value.clipPicks = null
  edits.value.clipIn = {}
  selectedId.value = null
  toasts.success(t('film.timeline.restored'))
}
/** In-point range of the selected clip, and its current in-point. */
const selectedClip = computed(() => {
  const e = selectedEvent.value
  const source = e?.clip ? clips.sources.value.find((x) => x.id === e.clip!.clipId) : undefined
  if (!e?.clip || !source || selectedHold.value === null) return null
  const window = clips.windows.value.get(source.id)
  if (!window) return null
  return {
    id: source.id,
    inS: e.clip.inS,
    minIn: window.first,
    maxIn: Math.max(window.first, window.last - selectedHold.value),
    maxHold: window.last - window.first,
  }
})
const selectedHoldLimit = computed(() => {
  const budget = script.value?.holdLimits[selectedId.value ?? ''] ?? HOLD_RANGE_S[1]
  const available = selectedClip.value?.maxHold
  if (available === undefined) return budget
  // A source shorter than one step should never be stretched beyond its end.
  if (available < HOLD_RANGE_S[0]) return available
  return Math.min(budget, holdLimit(available))
})
function setClipIn(id: string, seconds: number): void {
  edits.value.clipIn = { ...edits.value.clipIn, [id]: Math.round(seconds * 10) / 10 }
}
function seekTo(t: number): void {
  currentT.value = Math.min(script.value?.durationS ?? 0, Math.max(0, t))
  if (playing.value) music.playFrom(currentT.value)
  renderPreview()
}
// A moved highlight can fall outside the cut. Keep its own slider and reset action
// reachable from Events, without showing a shift control for omitted pauses.
function canRecoverShift(id: string) {
  if (edits.value.shifts[id] === undefined || excluded.value.has(id)) return false
  const event = eventsById.value.get(id)
  return !!event && event.kind !== 'photo' && event.kind !== 'summit' && event.kind !== 'clip'
}
function visitEvent(id: string) {
  const event = eventsById.value.get(id),
    movie = script.value
  if (!event || !movie) return
  pause()
  const card = movie.cards.find((c) => c.id === id)
  selectedId.value = card || canRecoverShift(id) ? id : null
  if (selectedId.value && window.matchMedia?.('(max-width: 63.99rem)').matches)
    panel.value = 'timeline'
  seekTo(card ? (card.t0 + card.t1) / 2 : timeAtDistance(movie, event.distanceM))
}
function scrub(t: number) {
  pause()
  seekTo(t)
}
const usedIds = computed(() => new Set(script.value?.usedEventIds ?? []))
const usedClipCount = computed(
  () => clips.events.value.filter((e) => usedIds.value.has(e.id)).length,
)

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
  const places = showLocations.value ? routePlaces.places.value : []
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
    place: isSegment.value ? null : (placeAtDistance(places, 0) ?? a.town ?? a.city ?? null),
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
const automaticTitle = computed(() => activity.value?.name ?? '')
const automaticHook = computed(() =>
  highlight.value ? (hookOptions.value[0] ?? titleOptions.value[0] ?? '') : '',
)
const filmTitle = computed({
  get: () => {
    if (edits.value.omitTitle) return ''
    // Legacy drafts stored the automatic title. Resolve it after the privacy-safe ride loads.
    const title = edits.value.title
    return !title || title === sourceActivity.value?.name ? automaticTitle.value : title
  },
  set: (text: string) => {
    edits.value.omitTitle = !text.trim()
    edits.value.title = edits.value.omitTitle ? '' : text
  },
})
const filmHook = computed({
  get: () => (edits.value.omitHook ? '' : edits.value.hook || automaticHook.value),
  set: (text: string) => {
    edits.value.omitHook = !text.trim()
    edits.value.hook = edits.value.omitHook ? '' : text
  },
})
function suggestTitle() {
  if (edits.value.omitTitle && automaticTitle.value) edits.value.omitTitle = false
  else filmTitle.value = nextOption(titleOptions.value, filmTitle.value)
}
function suggestHook() {
  if (edits.value.omitHook && automaticHook.value) edits.value.omitHook = false
  else filmHook.value = nextOption(hookOptions.value, filmHook.value)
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
  (list, _, onCleanup) => {
    let active = true
    onCleanup(() => {
      active = false
    })
    images.value = new Map()
    for (const p of list) {
      if (images.value.has(p.id)) continue
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        if (!active) return
        images.value = new Map(images.value).set(p.id, img)
        renderPreview()
      }
      setPhotoSource(img, p.url)
    }
  },
  { immediate: true },
)
const clockFormatter = computed(() => {
  const a = activity.value
  if (!a || !canViewField(a, 'hideStartTime', null)) return null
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
  const fmt = { ...hudFormatting.value, unit: (key: FilmUnitKey) => TELEMETRY_SYMBOLS[key] }
  return {
    title: filmTitle.value.trim(),
    hook: filmHook.value.trim(),
    highlight: highlight.value,
    segment: isSegment.value,
    clipFloating: edits.value.clipFloating,
    placeAt: (d) =>
      showLocations.value && edits.value.showPlaces
        ? placeAtDistance(routePlaces.places.value, d)
        : null,
    subtitle: [
      isSegment.value ? t('film.hud.segment') : null,
      date,
      isSegment.value ? null : (a.city ?? a.town),
    ]
      .filter(Boolean)
      .join(' · '),
    introLine: buildIntroLine(a, vis, fmt),
    ...fmt,
    channels: dashboardChannels(
      visibleFilmChannels(availableChannels.value, edits.value),
      edits.value.template,
      edits.value.hudStyle,
    ),
    ascentAt: resolvedHudStyle.value === 'minimal' && vis.elevation ? ascentAt.value : undefined,
    hasSpeed: track.value.some((p) => p.speedKmh !== null),
    profile:
      resolvedHudStyle.value === 'telemetry' &&
      (edits.value.hudStyle !== null || edits.value.template !== 'beat')
        ? profile.value
        : null,
    miniRoute: edits.value.clipInset === 'route' ? miniRoute.value : null,
    summary: buildFilmSummary(a, vis, fmt),
    events: new Map(events.value.map((e) => [e.id, e])),
    images: images.value,
    clockAt: (timeS) => {
      const start = rideStart.value
      const f = clockFormatter.value
      return start !== null && timeS !== null && f ? f.format(start + timeS * 1000) : null
    },
    attribution: filmBasemapAttribution(
      basemap.value,
      getBasemapPreset(basemap.value).attribution,
      config.value.map.tileUrl,
    ),
    brand: config.value.branding.appName,
    fontFamily: fontFamily.value,
    accent: style.value.accent,
    showDashboard: showDashboard.value,
    hudStyle: resolvedHudStyle.value,
    clipInset: edits.value.clipInset,
    emphasizeProfile: style.value.emphasizeProfile,
    maxSpeedKmh: vis.speed && a.maxSpeed !== null ? a.maxSpeed * 3.6 : null,
    isLightBasemap: basemap.value === 'osm',
  }
})

// --- Map, frames and preview ---
const stage = ref<HTMLElement | null>(null)
const expanded = ref(false)
const previewToggle = ref<HTMLButtonElement | null>(null)
const previewLabel = computed(() => t(expanded.value ? 'film.collapse' : 'film.expand'))
function exitPreview(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.defaultPrevented) expanded.value = false
}
watch(
  expanded,
  (open, _, cleanup) => {
    previewToggle.value?.focus({ preventScroll: true })
    if (!open) return
    const root = document.getElementById('app')
    const overflow = document.body.style.overflow
    if (root) root.inert = true
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', exitPreview)
    const unregister = registerBackHandler(() => {
      expanded.value = false
      return true
    })
    cleanup(() => {
      unregister()
      document.removeEventListener('keydown', exitPreview)
      document.body.style.overflow = overflow
      if (root) root.inert = false
    })
  },
  { flush: 'post' },
)
watch(stage, (el) => {
  if (!el) expanded.value = false
})

const mapContainer = ref<HTMLElement | null>(null)
const overlay = ref<HTMLCanvasElement | null>(null)
const stageScale = ref(0.5)
const mapReady = ref(false)
const mapError = ref(false)
const overview = shallowRef<FilmCamera | null>(null)
const outroOverview = shallowRef<FilmCamera | null>(null)
let filmMap: FilmMap | null = null
let resizeObserver: ResizeObserver | null = null

const colorStops = computed(() =>
  routeColorStops(track.value, colorMode.value, themeColor('--color-brand') || '#1d9e75'),
)

const frames = computed<FilmFrame[]>(() =>
  script.value && overview.value
    ? buildFilmFrames(script.value, track.value, filmEvents.value, {
        overview: overview.value,
        outroOverview: outroOverview.value ?? undefined,
        portrait: aspect.value === 'portrait',
        style: style.value,
      })
    : [],
)

async function setupMap(): Promise<void> {
  filmMap?.destroy()
  filmMap = null
  previewFrame = null
  mapReady.value = false
  mapError.value = false
  overview.value = null
  outroOverview.value = null
  if (!mapContainer.value || !canShowRoute.value) return
  const instance = new FilmMap(mapContainer.value, {
    ...size.value,
    basemap: basemap.value,
    exaggeration: recommendedExaggeration(track.value),
    tileUrl: config.value.map.tileUrl,
    atmosphere: style.value.atmosphere,
    colorStops: colorStops.value,
  })
  filmMap = instance
  try {
    await instance.init(track.value)
    if (filmMap !== instance) return
    overview.value = instance.overviewCamera(track.value)
    outroOverview.value = instance.outroOverviewCamera?.(track.value) ?? overview.value
    // Sample only painted tiles. A seek can change the camera before WebGL updates its canvas.
    instance.map?.on('render', () => {
      if (filmMap === instance && previewFrame && !exporting.value) drawPreviewOverlay(previewFrame)
    })
    mapReady.value = true
    renderPreview()
  } catch {
    if (filmMap === instance) mapError.value = true
  }
}

watch([size, basemap, canShowRoute, mapContainer, track], () => void setupMap(), { flush: 'post' })
watch(colorStops, (stops) => {
  filmMap?.setColorStops(stops)
  renderPreview()
})
watch(
  () => style.value.atmosphere,
  (atmosphere) => {
    filmMap?.setAtmosphere?.(atmosphere)
    renderPreview()
  },
)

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
function clipAt(t: number): { id: string; clipT: number; alpha: number; rideS: number } | null {
  const seg = script.value?.segments.find((x) => x.kind === 'clip' && t >= x.t0 && t < x.t1)
  if (!seg || seg.kind !== 'clip') return null
  const e = eventsById.value.get(seg.eventId)
  if (!e?.clip) return null
  const fade = 0.3
  return {
    id: e.clip.clipId,
    clipT: e.clip.inS + (t - seg.t0),
    rideS: e.clip.rideTimeS + (t - seg.t0),
    alpha: Math.max(0, Math.min(1, (t - seg.t0) / fade, (seg.t1 - t) / fade)),
  }
}

/** Vertical framing bias (export px) that lowers the rider slightly so more horizon opens ahead. */
function frameTopBias(t: number): number {
  const insetAlpha = edits.value.clipInset === 'map' ? (clipAt(t)?.alpha ?? 0) : 0
  return filmTopBias(size.value.height, aspect.value === 'portrait', dashboardAlpha(t), insetAlpha)
}

/** Quick decaying 0–1 pulse right after a music beat (active on the beat template). */
function beatEnergyAt(t: number): number {
  if (!style.value.beatPulse) return 0
  const beats = music.beats.value
  if (beats.length === 0) return 0
  let best = Infinity
  for (const b of beats) {
    const dt = t - b
    if (dt >= 0 && dt < best) best = dt
    else if (dt < 0) break
  }
  return best < 0.28 ? Math.exp(-best * 11) : 0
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
  const clip = clipAt(frame.t)
  const sample =
    (clip ? sampleAtRideTime(sharePoints.value, clip.rideS) : null) ??
    sampleAtDistance(track.value, frame.distanceM)
  const alpha = dashboardAlpha(frame.t)
  const cards = activeCards(s, frame.t)
  const activePhotoIds = new Set(cards.filter((x) => x.card.kind === 'photo').map((x) => x.card.id))
  const pins = selectedEvents.value
    .filter((e) => e.kind === 'photo' && usedIds.value.has(e.id))
    .flatMap((e) => {
      const p = e.photo ? filmMap!.project(e.photo.lng, e.photo.lat) : null
      return p ? [{ id: e.id, x: p.x, y: p.y, active: activePhotoIds.has(e.id) }] : []
    })
  const cursor = alpha > 0 ? filmMap.project(sample.lng, sample.lat) : null
  const cursorHeadingRad = cursor
    ? projectedTrackHeading(track.value, sample.distanceM, (lng, lat) => filmMap!.project(lng, lat))
    : null
  const mapCursor =
    cursor && size.value.width > 0 && size.value.height > 0
      ? { x: cursor.x / size.value.width, y: cursor.y / size.value.height }
      : null
  const firstPt = track.value[0]
  const lastPt = track.value[track.value.length - 1]
  const endpointAlpha = Math.max(0, 1 - alpha)
  const endpoints =
    endpointAlpha > 0.01 && firstPt && lastPt
      ? {
          start: filmMap.project(firstPt.lng, firstPt.lat),
          finish: filmMap.project(lastPt.lng, lastPt.lat),
          alpha: endpointAlpha,
        }
      : null
  drawFilmHud(ctx, size.value.width, size.value.height, c, {
    t: frame.t,
    sample,
    totalM: s.totalM,
    dashboardAlpha: alpha,
    mapFade: frame.mapFade,
    cards,
    cursor,
    cursorHeadingRad,
    beatEnergy: beatEnergyAt(frame.t),
    pins,
    endpoints,
    map: filmMap.canvas,
    clip: clip
      ? {
          frame: clipFrame?.frame ?? null,
          frameSize: clipFrame?.size ?? null,
          mapCursor,
          alpha: clip.alpha,
        }
      : null,
  })
}

let previewFrame: FilmFrame | null = null
function renderPreview(): void {
  if (!mapReady.value || !filmMap || frames.value.length === 0 || exporting.value) return
  // Between two export frames the preview blends them, so it moves at the display's own rate.
  previewFrame = frameAtTime(frames.value, currentT.value, fps.value)
  filmMap.setFrame(previewFrame.camera, previewFrame.distanceM, frameTopBias(previewFrame.t))
  filmMap.map?.triggerRepaint()
}

function drawPreviewOverlay(frame: FilmFrame): void {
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

// Clear unavailable selections, except for a shifted highlight the rider can still move back.
watch(script, (movie) => {
  if (currentT.value > (movie?.durationS ?? 0)) currentT.value = 0
  const id = selectedId.value
  if (id && (!movie || (!movie.cards.some((card) => card.id === id) && !canRecoverShift(id)))) {
    selectedId.value = null
  }
})

// --- Export ---
const exporting = ref(false)
const prepareMusic = useFilmMusicExport(music, exporting)
const exportProgress = ref(0)
const { exportedFilm, clearExportedFilm, downloadFilm, canRetryShare, retryShare } =
  useExportedFilm(canUseVelocut)
let exportAbort: AbortController | null = null

watch(
  [activity, streams, draftKey],
  () => {
    exportAbort?.abort()
    expanded.value = false
    pause()
    syncId.value = null
    selectedId.value = null
    currentT.value = 0
    velocutSendOpen.value = false
    velocutImportOpen.value = false
  },
  { flush: 'sync' },
)
watch([content, script], clearExportedFilm)
watch(
  [edits, basemap, colorMode, () => clips.sources.value, () => music.mixed.value],
  clearExportedFilm,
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
    syncId.value ||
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
    if (canRetryShare.value) {
      exportProgress.value = 1
      await retryShare(exportAbort.signal)
      return
    }
    await document.fonts.ready
    if (soundTimer) clearTimeout(soundTimer)
    if (clips.sounds.value.length || clips.chosen.value.some((c) => c.source.hasAudio))
      await clips.updateSounds(s, clips.events.value)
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
        map.setFrame(frame.camera, frame.distanceM, frameTopBias(frame.t))
        const complete = await map.waitForTiles()
        if (map.canvas) ctx.drawImage(map.canvas, 0, 0, width, height)
        const clip = clipAt(frame.t)
        const clipCanvas = clip ? await clips.exportFrames(clip.id)?.frameAt(clip.clipT) : null
        drawOverlay(frame, ctx, clipCanvas ? { frame: clipCanvas, size: { width, height } } : null)
        return complete
      },
    }).finally(() => clips.disposeExportFrames())
    if (exportAbort.signal.aborted) return
    const day = rideLocalDay(activity.value?.startTime ?? null, activity.value?.timezone ?? null)
    const filename = `velotrace-${day}-${aspect.value}-${s.durationS}s${fps.value === 60 ? '-60fps' : ''}.mp4`
    await downloadFilm(result, filename, exportAbort.signal)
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
  flushDraft()
  if (soundTimer) clearTimeout(soundTimer)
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
  <section class="studio flex min-w-0 flex-col gap-2">
    <header class="glass flex shrink-0 items-center gap-2 rounded-card px-2 py-1">
      <Button
        v-if="activityId"
        as-child
        variant="ghost"
        size="sm"
        class="max-lg:size-12"
        :aria-label="backLabel"
      >
        <RouterLink :to="backLink" replace @click.capture="goBack">
          <ArrowLeft class="size-4" />
          <span class="hidden lg:inline">{{ backLabel }}</span>
        </RouterLink>
      </Button>
      <h1 class="text-item-title min-w-0 truncate">
        {{ t('film.title') }}<span v-if="isSegment"> · {{ t('film.hud.segment') }}</span>
      </h1>
      <div class="ms-auto flex items-center gap-2">
        <Button
          v-if="canUseVelocut && activityId && exportedFilm && !exporting"
          variant="outline"
          :disabled="launchingVelocut"
          @click="openVelocutSend"
        >
          <Send class="size-4" />
          <span class="sr-only sm:not-sr-only">{{
            launchingVelocut ? t('film.velocut.launching') : t('film.velocut.send')
          }}</span>
        </Button>
        <Button v-if="exporting" variant="outline" @click="cancelExport">
          <X class="size-4" />
          <span class="sr-only sm:not-sr-only">{{ t('film.export.cancel') }}</span>
        </Button>
        <Button
          class="max-lg:min-h-12"
          :disabled="
            !mapReady || !canShowRoute || exporting || music.decoding.value || clips.loading.value
          "
          @click="startExport"
        >
          <Download class="size-4" />
          {{
            exporting
              ? t('film.export.running', { percent: Math.round(exportProgress * 100) })
              : t(canRetryShare ? 'film.export.retryShare' : 'film.export.start')
          }}
        </Button>
      </div>
    </header>

    <Skeleton v-if="isLoading" class="h-[60dvh] w-full rounded-card" />
    <ErrorState
      v-else-if="isError || streamsError"
      :title="t('activities.error.title')"
      :description="t('activities.error.description')"
      @retry="streamsError ? reloadStreams() : refetch()"
    >
      <template #action="{ retry }">
        <Button variant="outline" size="sm" @click="retry">{{
          t('activities.error.retry')
        }}</Button>
      </template>
    </ErrorState>
    <Card v-else-if="!activity" class="py-12 text-center text-body">{{ t('film.notFound') }}</Card>
    <Card v-else-if="!canShowRoute && streams" class="overflow-auto">
      <SharePrivacyControls
        :privacy="privacy"
        :is-segment="isSegment"
        :invalid-range="invalidRange"
        :disabled="exporting"
      />
      <p v-if="!invalidRange" class="py-6 text-center text-body">{{ t('film.noRoute') }}</p>
    </Card>

    <div v-else class="workarea grid min-h-0 min-w-0 flex-1 gap-2">
      <Teleport to="body" :disabled="!expanded">
        <div
          class="preview flex min-h-0 min-w-0 flex-col gap-1"
          :class="
            expanded &&
            'fixed inset-0 z-50 bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] ps-[env(safe-area-inset-left)] pe-[env(safe-area-inset-right)]'
          "
          :role="expanded ? 'dialog' : undefined"
          :aria-modal="expanded || undefined"
          :aria-label="expanded ? t('film.title') : undefined"
        >
          <div
            class="stage relative grid min-h-0 flex-1 place-items-center overflow-hidden rounded-card border bg-muted/60"
          >
            <div
              ref="stage"
              class="relative overflow-hidden rounded-card border border-border bg-black"
              :style="{
                aspectRatio: `${size.width} / ${size.height}`,
                width: `min(100%, calc(100cqh * ${size.width} / ${size.height}))`,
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
                <div
                  :key="`${scopeKey}-${aspect}-${basemap}`"
                  ref="mapContainer"
                  class="absolute inset-0"
                />
                <canvas
                  :key="scopeKey"
                  ref="overlay"
                  :width="size.width"
                  :height="size.height"
                  class="pointer-events-none absolute inset-0 size-full"
                />
              </div>
              <div
                v-if="guide && aspect === 'portrait' && mapReady && !exporting"
                aria-hidden="true"
                class="pointer-events-none absolute inset-0 text-white/85"
              >
                <div
                  class="absolute inset-x-0 top-0 flex items-center justify-center bg-black/50"
                  :style="{ height: PORTRAIT_INSETS.top * 100 + '%' }"
                >
                  <span class="h-1 w-1/3 rounded-full bg-white/60" />
                </div>
                <div
                  class="absolute inset-x-0 bottom-0 flex flex-col justify-center gap-1 bg-black/50 px-3"
                  :style="{ height: PORTRAIT_INSETS.bottom * 100 + '%' }"
                >
                  <span
                    v-for="n in 3"
                    :key="n"
                    class="h-1 rounded-full bg-white/65"
                    :class="n === 2 ? 'w-3/4' : 'w-1/2'"
                  />
                </div>
                <div
                  class="absolute right-0 flex flex-col items-center justify-end gap-4 bg-black/45 pb-3"
                  :style="{
                    width: PORTRAIT_INSETS.right * 100 + '%',
                    top: PORTRAIT_INSETS.top * 100 + '%',
                    bottom: PORTRAIT_INSETS.bottom * 100 + '%',
                  }"
                >
                  <Heart /><MessageCircle /><Share2 />
                </div>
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
            <button
              v-if="mapReady && !exporting"
              ref="previewToggle"
              type="button"
              class="absolute inset-0 cursor-zoom-in rounded-card outline-offset-[-3px] focus-visible:outline-2 focus-visible:outline-ring"
              :class="{ 'cursor-zoom-out': expanded }"
              :title="previewLabel"
              :aria-label="previewLabel"
              :aria-expanded="expanded"
              @click="expanded = !expanded"
            >
              <span
                class="absolute top-2 right-2 grid size-8 place-items-center rounded-full bg-black/55 text-white"
              >
                <Minimize2 v-if="expanded" class="size-4" />
                <Maximize2 v-else class="size-4" />
              </span>
            </button>
          </div>

          <!-- Transport + timeline -->
          <div class="flex shrink-0 items-center gap-1">
            <Button
              size="icon"
              class="max-lg:size-12"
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
              class="max-lg:size-12"
              variant="ghost"
              :disabled="!mapReady || exporting"
              :aria-label="t('film.restart')"
              @click="restart"
            >
              <StepBack class="size-4" />
            </Button>
            <span class="text-xs tabular-nums text-muted-foreground">
              {{ currentT.toFixed(1) }} / {{ script?.durationS ?? 0 }} s
            </span>
            <span
              v-if="music.grid.value && music.grid.value.bpm > 0"
              class="hidden sm:inline text-xs text-muted-foreground"
            >
              · {{ t('film.music.bpm', { n: Math.round(music.grid.value.bpm) }) }}
            </span>
            <Button
              v-if="aspect === 'portrait'"
              variant="ghost"
              size="sm"
              class="ms-auto min-w-12 max-lg:h-12"
              :disabled="exporting"
              :class="guide ? 'bg-muted text-primary' : ''"
              :aria-label="t('film.guide')"
              :title="t('film.guide')"
              :aria-pressed="guide"
              @click="guide = !guide"
              ><Smartphone /><span class="max-[350px]:hidden">{{
                t('film.guideShort')
              }}</span></Button
            >
            <Button
              v-if="!expanded"
              variant="ghost"
              size="icon"
              class="max-lg:size-12"
              :class="aspect === 'landscape' ? 'ms-auto' : ''"
              :aria-label="t('film.timeline.resetAll')"
              :title="t('film.timeline.resetAll')"
              :disabled="exporting"
              @click="confirmResetOpen = true"
              ><RotateCcw
            /></Button>
          </div>
          <p
            v-if="guide && aspect === 'portrait'"
            class="text-caption text-center text-muted-foreground"
          >
            {{ t('film.guideHint') }}
          </p>
        </div>
      </Teleport>
      <div class="tools flex min-w-0 gap-1 overflow-x-auto">
        <Button
          v-for="item in panels"
          :key="item"
          size="sm"
          class="flex-1 px-2 max-lg:min-h-12"
          :class="{ 'lg:hidden': item === 'timeline' }"
          :aria-pressed="panel === item"
          :variant="panel === item ? 'secondary' : 'ghost'"
          @click="panel = item"
          >{{ t(`film.panels.${item}`) }}</Button
        >
      </div>
      <Card
        class="timeline min-h-0 min-w-0 overflow-auto max-lg:py-1"
        :class="{ 'max-lg:hidden': panel !== 'timeline' }"
      >
        <!-- Keep adjustments before the scrollable tracks on short touch screens. -->
        <div
          v-if="selectedEvent || selectedPlace"
          ref="inspector"
          class="mb-1 flex flex-wrap items-center gap-x-2 rounded-input border border-border px-2 text-xs lg:flex-nowrap"
        >
          <span class="min-w-0 truncate font-medium max-lg:flex-1">{{
            selectedPlace ? selectedPlace.label : t(`film.events.kind.${selectedEvent!.kind}`)
          }}</span>
          <Button
            v-if="selectedEvent"
            variant="ghost"
            size="sm"
            class="max-lg:h-11 lg:order-last"
            :disabled="exporting || !canResetSelection"
            @click="resetSelected"
            >{{ t('film.timeline.reset') }}</Button
          >
          <Button
            variant="ghost"
            size="icon"
            class="max-lg:size-11 lg:order-last"
            :aria-label="t('film.timeline.close')"
            @click="selectedId = null"
          >
            <X class="size-4" />
          </Button>
          <template v-if="selectedEvent && selectedHold !== null">
            <label class="flex w-full min-w-0 items-center gap-2 lg:flex-1">
              {{ t('film.timeline.holdLength') }}
              <input
                type="range"
                class="min-w-0 flex-1 accent-primary max-lg:h-12"
                :min="Math.min(selectedHoldLimit, HOLD_RANGE_S[0])"
                :max="selectedHoldLimit"
                step="0.1"
                :value="selectedHold"
                :disabled="exporting || selectedHoldLimit <= HOLD_RANGE_S[0]"
                @input="
                  setHold(selectedEvent.id, Number(($event.target as HTMLInputElement).value))
                "
              />
              <span
                role="status"
                class="tabular-nums"
                :class="{ 'text-primary': selectedHold >= selectedHoldLimit }"
                >{{
                  selectedHold >= selectedHoldLimit
                    ? t('film.timeline.atLimit', { n: selectedHoldLimit.toFixed(1) })
                    : t('film.seconds', { n: selectedHold.toFixed(1) })
                }}</span
              >
            </label>
          </template>
          <template v-if="selectedClip">
            <label class="flex w-full min-w-0 items-center gap-2 lg:flex-1">
              {{ t('film.clips.inPoint') }}
              <input
                type="range"
                class="min-w-0 flex-1 accent-primary max-lg:h-12"
                :min="selectedClip.minIn"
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
            <span
              v-if="!usedIds.has(selectedEvent.id)"
              class="max-lg:w-full text-muted-foreground"
              role="status"
              >{{ t('film.timeline.outside') }}</span
            >
            <label class="flex w-full min-w-0 items-center gap-2 lg:flex-1">
              {{ t('film.timeline.shift') }}
              <input
                type="range"
                class="min-w-0 flex-1 accent-primary max-lg:h-12"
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
          @seek="scrub"
          @select="selectTimeline"
          @resize-hold="setHold"
          @shift-card="setShift"
        />
        <p class="text-hint">{{ t('film.timelineHint') }}</p>
      </Card>
      <Card
        class="controls min-h-0 min-w-0 overflow-hidden"
        padding="none"
        :class="{ 'max-lg:hidden': panel === 'timeline' }"
      >
        <div ref="settings" class="h-full overflow-auto p-3">
          <div class="flex flex-col gap-3" v-show="panel === 'style' || panel === 'timeline'">
            <SharePrivacyControls
              :privacy="privacy"
              :is-segment="isSegment"
              :invalid-range="invalidRange"
              :disabled="exporting"
            />
            <div class="flex flex-col gap-2">
              <Label>{{ t('film.template.label') }}</Label>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="id in FILM_TEMPLATE_IDS"
                  :key="id"
                  type="button"
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
                  :class="chip(edits.template === id)"
                  :aria-pressed="edits.template === id"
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
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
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
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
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
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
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
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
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
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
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
                  :disabled="
                    exporting || (titleOptions.length === 0 && !(edits.omitTitle && automaticTitle))
                  "
                  @click="suggestTitle"
                >
                  <Shuffle class="size-3.5" />
                  {{ t(edits.omitTitle ? 'film.copy.restore' : 'film.copy.next') }}
                </Button>
              </div>
              <Input id="film-title" v-model="filmTitle" :disabled="exporting" />
              <div class="flex items-center justify-between">
                <Label for="film-hook">{{ t('film.hookLabel') }}</Label>
                <Button
                  variant="ghost"
                  size="sm"
                  :disabled="
                    exporting || (hookOptions.length === 0 && !(edits.omitHook && automaticHook))
                  "
                  @click="suggestHook"
                >
                  <Shuffle class="size-3.5" />
                  {{ t(edits.omitHook ? 'film.copy.restore' : 'film.copy.next') }}
                </Button>
              </div>
              <Input id="film-hook" v-model="filmHook" :disabled="exporting" />
              <p class="text-hint">{{ t('film.copy.hint') }}</p>
            </div>
          </div>
          <div class="flex flex-col gap-3" v-show="panel === 'data'">
            <div class="flex flex-col gap-1.5 pt-1">
              <Label>{{ t('film.hudStyle.label') }}</Label>
              <div class="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
                  :class="chip(edits.hudStyle === null && edits.showDashboard)"
                  :aria-pressed="edits.hudStyle === null && edits.showDashboard"
                  :disabled="exporting"
                  @click="pickHudStyle(null)"
                >
                  {{ t('film.hudStyle.auto') }}
                </button>
                <button
                  v-for="mode in FILM_HUD_STYLE_IDS"
                  :key="mode"
                  type="button"
                  class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
                  :class="chip(edits.hudStyle === mode || (mode === 'off' && !showDashboard))"
                  :aria-pressed="edits.hudStyle === mode || (mode === 'off' && !showDashboard)"
                  :disabled="exporting"
                  @click="pickHudStyle(mode)"
                >
                  {{ t(`film.hudStyle.${mode}`) }}
                </button>
              </div>
              <div
                v-if="edits.hudStyle === 'telemetry'"
                class="flex flex-wrap gap-x-3 gap-y-1.5 pt-1"
              >
                <label
                  v-for="channel in availableChannels"
                  :key="channel"
                  class="flex items-center gap-1.5 text-xs"
                >
                  <input
                    type="checkbox"
                    class="accent-primary"
                    :checked="!edits.hiddenChannels.includes(channel)"
                    :disabled="exporting"
                    @change="toggleChannel(channel)"
                  />
                  {{ t(`film.hud.${channel}`) }}
                </label>
              </div>
            </div>
            <Switch v-if="showLocations" v-model="edits.showPlaces" :disabled="exporting">{{
              t('film.places.toggle')
            }}</Switch>
            <p v-if="showLocations && edits.showPlaces" class="text-hint">
              {{
                routePlaces.pending.value
                  ? t('film.places.loading')
                  : filmPlaces.length > 0
                    ? t('film.places.found', { n: filmPlaces.length })
                    : t('film.places.none')
              }}
            </p>
          </div>

          <div class="flex flex-col gap-2" v-show="panel === 'clips'">
            <Label>{{ t('film.clips.label') }}</Label>
            <p v-if="!mediaAllowed" class="text-body">{{ t('film.clips.masked') }}</p>
            <template v-else>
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
                      used: usedClipCount,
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
                <p v-if="script && usedClipCount < clips.chosen.value.length" class="text-hint">
                  {{ t('film.clips.skipped') }}
                </p>
                <Switch
                  v-model="edits.clipFloating"
                  class="min-h-12"
                  :disabled="exporting || !showDashboard"
                  >{{ t('film.clips.floating') }}</Switch
                >
                <div class="flex flex-col gap-1.5">
                  <Label>{{ t('film.clipInset.label') }}</Label>
                  <div class="flex flex-wrap gap-1.5">
                    <button
                      v-for="mode in FILM_CLIP_INSET_IDS"
                      :key="mode"
                      type="button"
                      class="min-h-12 rounded-full border px-3 py-1 text-hint font-medium transition-colors lg:min-h-9"
                      :class="chip(edits.clipInset === mode)"
                      :aria-pressed="edits.clipInset === mode"
                      :disabled="exporting"
                      @click="edits.clipInset = mode"
                    >
                      {{ t(`film.clipInset.${mode}`) }}
                    </button>
                  </div>
                </div>
                <label class="flex items-center gap-2 text-xs">
                  {{ t('film.clips.offset') }}
                  <input
                    :value="edits.clipOffsetS"
                    :min="CLIP_OFFSET_RANGE_S[0]"
                    :max="CLIP_OFFSET_RANGE_S[1]"
                    @change="changeOffset"
                    type="number"
                    class="w-20 rounded-input border border-border bg-transparent px-2 py-1 tabular-nums"
                    step="0.1"
                    :disabled="exporting"
                  />
                  <span class="text-muted-foreground">{{ t('film.clips.offsetUnit') }}</span>
                </label>
                <Switch v-model="edits.clipAudio" :disabled="exporting">{{
                  t('film.clips.audio')
                }}</Switch>
                <ul class="flex flex-col gap-2">
                  <li
                    v-for="c in clips.aligned.value"
                    :key="c.source.id"
                    class="flex flex-wrap items-center gap-1"
                  >
                    <label
                      class="flex min-h-12 min-w-0 flex-1 basis-full items-center gap-2 rounded-input border border-border px-2 py-1 text-xs"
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
                    <Button
                      v-if="
                        !c.source.highlight &&
                        c.source.decodable &&
                        c.source.startMs !== null &&
                        clips.rideDurationS.value > 0
                      "
                      size="sm"
                      variant="outline"
                      class="max-lg:min-h-12"
                      :disabled="exporting"
                      @click="openSync(c.source.id)"
                      ><AlignCenterHorizontal />{{ t('film.sync.title') }}</Button
                    >
                    <Button
                      v-if="usedIds.has('clip-' + c.source.id)"
                      variant="ghost"
                      size="sm"
                      class="max-lg:min-h-12"
                      :disabled="exporting"
                      @click="visitEvent('clip-' + c.source.id)"
                      ><Timer />{{ t('film.events.jump') }}</Button
                    >
                  </li>
                </ul>
              </template>
              <p class="text-hint">
                {{ t(currentUserId ? 'film.clips.hint' : 'film.clips.guestHint') }}
              </p>
              <input
                ref="clipInput"
                type="file"
                accept="video/*,.json,application/json"
                multiple
                class="hidden"
                @change="onClipFiles"
              />
            </template>
          </div>
          <div v-show="panel === 'music'">
            <FilmMusicPicker :music="music" :exporting="exporting" @before-load="pause">
              <template v-if="music.fileName.value">
                <label class="flex items-center gap-2 text-xs">
                  {{ t('film.music.offset') }}
                  <input
                    v-model.number="edits.musicOffsetS"
                    type="range"
                    class="min-w-0 flex-1 accent-primary max-lg:h-12"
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
                    class="min-w-0 flex-1 accent-primary max-lg:h-12"
                    min="0"
                    max="1"
                    step="0.05"
                    :disabled="exporting"
                  />
                  <span class="w-12 tabular-nums">{{ Math.round(edits.musicVolume * 100) }}%</span>
                </label>
              </template>
              <p class="text-hint">{{ t('film.music.hint') }}</p>
            </FilmMusicPicker>
          </div>
          <div class="flex flex-col gap-2" v-show="panel === 'events'">
            <Label>{{ t('film.events.label') }}</Label>
            <p class="text-hint">{{ t('film.events.hint') }}</p>
            <p v-if="events.length === 0" class="text-hint">{{ t('film.events.empty') }}</p>
            <ul class="flex flex-col gap-1">
              <li v-for="e in events" :key="e.id" class="flex items-center gap-1">
                <label
                  class="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-input border border-border px-2 py-1.5 text-xs"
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
                    v-photo-source="e.photo.thumbUrl"
                    alt=""
                    class="size-7 rounded object-cover"
                  />
                  <component
                    :is="EVENT_ICONS[e.kind]"
                    v-else
                    class="size-4 text-muted-foreground"
                  />
                  <span class="flex-1 font-medium">{{ t(`film.events.kind.${e.kind}`) }}</span>
                  <span class="tabular-nums text-muted-foreground">{{ eventPosition(e) }}</span>
                  <span
                    v-if="!excluded.has(e.id) && script && !usedIds.has(e.id)"
                    class="text-amber-600 dark:text-amber-400"
                    >{{ t('film.events.notUsed') }}</span
                  >
                </label>
                <Button
                  variant="ghost"
                  size="icon"
                  class="max-lg:size-12"
                  :disabled="exporting || !mapReady"
                  :title="t('film.events.jump')"
                  :aria-label="t('film.events.jump') + ' · ' + t(`film.events.kind.${e.kind}`)"
                  @click="visitEvent(e.id)"
                  ><Timer
                /></Button>
              </li>
            </ul>
            <p v-if="isOwner && mediaAllowed && photos.length === 0" class="text-hint">
              {{ t('film.events.noPhotos') }}
            </p>
          </div>
        </div>
      </Card>
    </div>
    <ClipSyncDialog
      v-if="syncSelection"
      :file="syncSelection.file"
      :clip="syncSelection.clip"
      :start-ms="syncSelection.startMs"
      :track="sharePoints"
      :units="units"
      @apply="setOffset"
      @close="syncId = null"
    />
    <VelocutImportDialog
      v-if="velocutUrl && activityId && mediaAllowed"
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
      :description="
        t(currentUserId ? 'film.confirm.clearClipsDescription' : 'film.clips.guestClear')
      "
      :confirm-label="t('film.clips.clear')"
      :cancel-label="t('film.confirm.cancel')"
      :close-label="t('film.timeline.close')"
      @confirm="clearClips"
    />
  </section>
</template>

<style scoped>
.studio {
  height: calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 6.5rem);
}
.workarea {
  grid-template-rows: minmax(0, 52fr) auto minmax(0, 48fr);
  grid-template-areas: 'preview' 'tools' 'controls';
  grid-template-columns: minmax(0, 1fr);
}
.preview {
  grid-area: preview;
}
.tools {
  grid-area: tools;
}
.controls,
.timeline {
  grid-area: controls;
}
.stage {
  container-type: size;
}
@media (min-width: 64rem) {
  .studio {
    height: calc(100dvh - env(safe-area-inset-top) - 5rem);
  }
  .workarea {
    grid-template-columns: minmax(0, 1fr) minmax(23rem, 32%);
    grid-template-rows: auto minmax(0, 1fr) minmax(0, 32%);
    grid-template-areas: 'preview tools' 'preview controls' 'timeline controls';
  }
  .timeline {
    grid-area: timeline;
  }
}
@media (max-width: 63.99rem) and (orientation: landscape) and (max-height: 32rem) {
  .workarea {
    grid-template-columns: minmax(0, 1fr) minmax(19rem, 50%);
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-areas: 'preview tools' 'preview controls';
  }
}
</style>
