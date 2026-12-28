<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Pause,
  Play,
  RotateCcw,
  Send,
  X,
} from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { setPhotoSource } from '@/features/heatmap/utils/photoSource'
import { parseActivityTypeFilterQuery, parseIsoDateQuery } from '@/composables/useRouteQuery'
import { useToasts } from '@/composables/useToasts'
import {
  insideProtectedArea,
  shareHistoryTrack,
  shareRadius,
} from '@/features/activities/utils/sharePrivacy'
import { useDisplayUnits } from '@/features/activities/composables/useActivityDetail'
import {
  BASEMAP_PRESETS,
  getBasemapPreset,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import {
  activityTypeIsCycling,
  presentActivityType,
} from '@/features/activities/utils/activityType'
import { formatHmsDuration } from '@/features/activities/utils/format'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import type { HeatmapFilters } from '@/features/heatmap/types'
import { toLocalDateString } from '@/local/compute/metrics'
import { useVelocutInstalled, useVelocutUrl, wakeVelocutAndWait } from '@/services/runtime'
import { parseIsoDate, rideStartMs, todayIsoDate, toIsoDate } from '@/utils/datetime'
import {
  useFootprintPhotosQuery,
  useHeatmapQuery,
} from '@/features/heatmap/composables/useHeatmapQuery'

import FilmMusicPicker from '../components/FilmMusicPicker.vue'
import VelocutSendDialog from '../components/VelocutSendDialog.vue'
import { useExportedFilm } from '../composables/useExportedFilm'
import { useFilmMusic, useFilmMusicExport } from '../composables/useFilmMusic'
import type { FilmCamera } from '../utils/filmCamera'
import { exportFilm, FilmExportError } from '../utils/filmExport'
import { formatFilmDistance, formatFilmElevation, type FilmUnitKey } from '../utils/filmHud'
import { FILM_PIXEL_RATIO, filmBasemapAttribution } from '../utils/filmRenderer'
import { drawRecapHud, type RecapHudContent } from '../utils/recapHud'
import { recapCameraAt, RecapMap, type RecapCameraPlan } from '../utils/recapRenderer'
import {
  buildRecapScript,
  homeRides,
  recapHighlights,
  recapStateAt,
  type RecapRide,
  type RecapState,
} from '../utils/recapScript'

const FPS = 30
const ACCENT = '#2dd4a7'
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const toasts = useToasts()
const { config } = useAppConfig()
const units = useDisplayUnits()

// --- Period: a year, a date range, or the days of a trip ---
type RecapMode = 'year' | 'range' | 'trip'
const minYear = 1900
const thisYear = new Date().getFullYear()
const today = todayIsoDate()
const mode = computed<RecapMode>(() =>
  route.query.mode === 'range' || route.query.mode === 'trip' ? route.query.mode : 'year',
)
const year = computed(() => {
  const raw = route.query.year
  const y = typeof raw === 'string' && /^\d{4}$/.test(raw) ? Number(raw) : thisYear
  return y >= minYear && y <= thisYear ? y : thisYear
})
const activityType = computed(() => {
  const type = parseActivityTypeFilterQuery(route.query.type)
  return type && activityTypeIsCycling(type) ? type : null
})
const typeLabel = computed(() =>
  activityType.value ? t(presentActivityType(activityType.value).labelKey) : '',
)
function calendarDate(value: unknown): string {
  const date = parseIsoDateQuery(value)
  // A week beginning on December 31 can extend through January 6.
  if (!date || date < `${minYear}-01-01` || date > `${thisYear + 1}-01-06`) return ''
  return toIsoDate(parseIsoDate(date)) === date ? date : ''
}
const toDate = computed(() => calendarDate(route.query.to) || today)
const fromDate = computed(() => {
  const from = calendarDate(route.query.from)
  if (from && from <= toDate.value) return from
  const d = parseIsoDate(toDate.value)
  d.setUTCDate(d.getUTCDate() - (mode.value === 'trip' ? 6 : 29))
  return d.getUTCFullYear() < minYear ? `${minYear}-01-01` : toIsoDate(d)
})
function backToSummary(): void {
  const back = window.history.state?.back
  const summary = { name: 'summary' }
  if (typeof back === 'string' && back.split(/[?#]/, 1)[0] === router.resolve(summary).path) {
    router.back()
  } else {
    void router.push(summary)
  }
}
function setQuery(patch: Record<string, string | undefined>): void {
  void router.replace({ query: { ...route.query, ...patch } })
}
function setMode(next: RecapMode): void {
  excluded.value = new Set()
  setQuery({ mode: next === 'year' ? undefined : next })
}
function goYear(delta: number): void {
  setQuery({ year: String(year.value + delta) })
}
const range = computed(() =>
  mode.value === 'year'
    ? { startDate: `${year.value}-01-01`, endDate: `${year.value}-12-31` }
    : { startDate: fromDate.value, endDate: toDate.value },
)
const {
  data: heatmap,
  isLoading,
  isError,
  refetch,
} = useHeatmapQuery(
  computed<HeatmapFilters>(() => ({
    ...range.value,
    activityType: activityType.value,
    sport: activityType.value ? '' : 'bike',
  })),
  'recap',
)
const {
  data: photoData,
  isFetching: fetchingPhotos,
  isError: photoError,
} = useFootprintPhotosQuery(range)

// --- Rides ---
function localParts(ms: number, zone: string | null): { y: number; m: number; day: string } {
  const day = toLocalDateString(new Date(ms).toISOString(), zone ?? 'UTC')
  return { day, y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)) - 1 }
}
/** Every ride of the period, before the user's selection and chapters. */
const periodRides = computed(() =>
  (heatmap.value?.tracks ?? [])
    .flatMap((original) => {
      const track = shareHistoryTrack(original, shareRadius())
      if (!track) return []
      const startMs = rideStartMs(track.startTime)
      if (startMs === null || track.points.length < 2) return []
      return [{ track, original, startMs, ...localParts(startMs, track.timezone) }]
    })
    .sort((a, b) => a.startMs - b.startMs),
)
/** Rides the user left out of a range or trip film (this visit only). */
const excluded = ref<Set<string>>(new Set())
function toggleRide(id: string): void {
  const next = new Set(excluded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  excluded.value = next
}
const chosen = computed(() =>
  mode.value === 'year'
    ? periodRides.value
    : periodRides.value.filter((r) => !excluded.value.has(r.track.id)),
)

const hideDates = computed(() =>
  chosen.value.some((r) => r.track.hiddenFields?.includes('hide_start_time')),
)
const hideElevation = computed(() =>
  chosen.value.some((r) => r.track.hiddenFields?.includes('hide_elevation')),
)
function monthLabel(y: number, m: number, withYear: boolean): string {
  return new Intl.DateTimeFormat(locale.value, {
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m, 1)))
}
/** Chapters: months of the year, the months a range spans, or the days of a trip. */
const chapters = computed(() => {
  const list = chosen.value
  if (mode.value === 'trip') {
    const days = [...new Set(list.map((r) => r.day))]
    return {
      of: (r: (typeof list)[number]) => days.indexOf(r.day),
      names: days.map((_, i) => t('film.recap.dayN', { n: i + 1 })),
      days,
    }
  }
  if (mode.value === 'range') {
    const [fy, fm] = fromDate.value.split('-').map(Number) as [number, number]
    const [ty, tm] = toDate.value.split('-').map(Number) as [number, number]
    const start = fy * 12 + fm - 1
    const count = Math.max(1, ty * 12 + tm - 1 - start + 1)
    return {
      of: (r: (typeof list)[number]) => r.y * 12 + r.m - start,
      names: Array.from({ length: count }, (_, i) =>
        monthLabel(Math.floor((start + i) / 12), (start + i) % 12, fy !== ty),
      ),
      days: [],
    }
  }
  return {
    of: (r: (typeof list)[number]) => r.m,
    names: Array.from({ length: 12 }, (_, m) => monthLabel(2026, m, false)),
    days: [],
  }
})
const rides = computed<RecapRide[]>(() =>
  chosen.value.map((r) => ({
    id: r.track.id,
    name: hideDates.value ? '' : r.track.name,
    startMs: r.startMs,
    chapter: chapters.value.of(r),
    day: r.day,
    distance: r.track.distance,
    gain: r.track.elevationGain,
    timerS: r.track.totalTimerTime,
    points: r.track.points,
    breaks: r.track.breaks,
  })),
)

// --- Options ---
const durationS = ref<30 | 60>(30)
const aspect = ref<'landscape' | 'portrait'>('landscape')
const basemap = ref<BasemapId>('satellite')
const tripTitle = ref('')
const size = computed(() =>
  aspect.value === 'landscape' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 },
)
const script = computed(() =>
  buildRecapScript(rides.value, durationS.value, FPS, {
    pacing: mode.value === 'trip' ? 'distance' : 'calendar',
    chapterCount: chapters.value.names.length,
  }),
)
const sortedRides = computed(() => script.value.slots.map((s) => s.ride))

// --- Content ---
const fmt = computed(() => ({
  units: units.value,
  unit: (key: FilmUnitKey) => t(`units.${key}`),
}))
const totals = computed(() => recapStateAt(script.value, script.value.durationS).totals)
const highlights = computed(() => recapHighlights(sortedRides.value))
const fontFamily = ref('sans-serif')
const photos = shallowRef<HTMLImageElement[]>([])
const recapPhotos = computed(() => {
  const list = photoData.value?.photos ?? []
  // The photo endpoint only accepts dates. Match photos to the selected rides here.
  const included = new Map(chosen.value.map((r) => [r.track.id, r.original]))
  const radius = shareRadius()
  return list.filter((p) => {
    const ride = p.activityId && included.get(p.activityId)
    return (
      ride &&
      !ride.hiddenFields?.includes('hide_location') &&
      !insideProtectedArea(ride.points, p.longitude, p.latitude, radius)
    )
  })
})
const loadingThumbs = ref(false)
const missingThumbs = ref(false)
const photosPending = computed(() => fetchingPhotos.value || loadingThumbs.value)
watch(
  recapPhotos,
  async (list, _, onCleanup) => {
    let active = true
    onCleanup(() => {
      active = false
    })
    const picks =
      list.length <= 6
        ? list
        : Array.from({ length: 6 }, (_, i) => list[Math.round((i * (list.length - 1)) / 5)]!)
    photos.value = []
    missingThumbs.value = false
    loadingThumbs.value = picks.length > 0
    const loaded = await Promise.all(
      picks.map(
        (p) =>
          new Promise<HTMLImageElement | null>((resolve) => {
            const img = new Image()
            img.crossOrigin = 'anonymous'
            img.onload = () => resolve(img)
            img.onerror = () => resolve(null)
            setPhotoSource(img, p.thumbUrl)
          }),
      ),
    )
    if (!active) return
    photos.value = loaded.filter((img) => img !== null)
    missingThumbs.value = photos.value.length !== picks.length
    loadingThumbs.value = false
  },
  { immediate: true },
)
function shortDate(day: string): string {
  return new Intl.DateTimeFormat(locale.value, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`))
}
/** Distance ridden on each chapter, for the trip's day cards and highlights. */
const chapterDistance = computed(
  () => recapStateAt(script.value, script.value.durationS).chapterDistance,
)

const content = computed<RecapHudContent>(() => {
  const f = fmt.value
  const dist = (m: number) => formatFilmDistance(m, f, 0)
  const tot = totals.value
  const h = highlights.value
  const names = hideDates.value && mode.value !== 'trip' ? [] : chapters.value.names
  const highlightLines: string[] = []
  if (h.longest) {
    const d = formatFilmDistance(h.longest.distance, f, 1)
    highlightLines.push(
      t('film.recap.longest', {
        value: [h.longest.name, `${d.value} ${d.unit}`].filter(Boolean).join(' · '),
      }),
    )
  }
  if (h.biggestClimb?.gain) {
    const g = formatFilmElevation(h.biggestClimb.gain, f)
    highlightLines.push(
      t('film.recap.climb', {
        value: [h.biggestClimb.name, `${g.value} ${g.unit}`].filter(Boolean).join(' · '),
      }),
    )
  }
  if (names.length && h.topChapter !== null) {
    if (mode.value === 'trip') {
      const d = formatFilmDistance(chapterDistance.value[h.topChapter] ?? 0, f, 1)
      highlightLines.push(
        t('film.recap.longestDay', {
          day: names[h.topChapter] ?? '',
          value: `${d.value} ${d.unit}`,
        }),
      )
    } else {
      highlightLines.push(
        t('film.recap.days', { n: h.activeDays, month: names[h.topChapter] ?? '' }),
      )
    }
  }
  const d = dist(tot.distance)
  const days = chapters.value.days
  const title =
    mode.value === 'year'
      ? String(year.value)
      : mode.value === 'trip'
        ? tripTitle.value.trim() || t('film.recap.tripTitle')
        : `${shortDate(fromDate.value)} – ${shortDate(toDate.value)}`
  const subtitle =
    mode.value === 'year'
      ? t('film.recap.subtitle')
      : mode.value === 'trip'
        ? days.length > 0
          ? t('film.recap.tripSubtitle', {
              n: days.length,
              from: shortDate(days[0]!),
              to: shortDate(days[days.length - 1]!),
            })
          : ''
        : t('film.recap.rangeSubtitle')
  return {
    title: hideDates.value ? t('film.recap.openRange') : title,
    subtitle: hideDates.value ? '' : subtitle,
    introLine: t('film.recap.introLine', { n: tot.rides, distance: `${d.value} ${d.unit}` }),
    chapterNames: names,
    counters: [
      mode.value === 'trip'
        ? {
            label: t('film.recap.dayCount'),
            value: (s: RecapState) => ({
              value: String(s.chapter === null ? 0 : s.chapter + 1),
              unit: '',
            }),
          }
        : {
            label: t('film.recap.rides'),
            value: (s: RecapState) => ({ value: String(s.totals.rides), unit: '' }),
          },
      { label: t('film.recap.distance'), value: (s: RecapState) => dist(s.totals.distance) },
      ...(hideElevation.value
        ? []
        : [
            {
              label: t('film.recap.gain'),
              value: (s: RecapState) => formatFilmElevation(s.totals.gain, f),
            },
          ]),
      {
        label: t('film.recap.time'),
        value: (s: RecapState) => ({ value: formatHmsDuration(s.totals.timerS), unit: '' }),
      },
    ],
    summary: [
      mode.value === 'trip'
        ? { label: t('film.recap.dayCount'), value: String(days.length), unit: '' }
        : { label: t('film.recap.rides'), value: String(tot.rides), unit: '' },
      { label: t('film.recap.distance'), ...dist(tot.distance) },
      ...(hideElevation.value
        ? []
        : [{ label: t('film.recap.gain'), ...formatFilmElevation(tot.gain, f) }]),
      { label: t('film.recap.time'), value: formatHmsDuration(tot.timerS), unit: '' },
      mode.value === 'trip'
        ? { label: t('film.recap.rides'), value: String(tot.rides), unit: '' }
        : { label: t('film.recap.activeDays'), value: String(h.activeDays), unit: '' },
      {
        label: t(mode.value === 'trip' ? 'film.recap.perDay' : 'film.recap.average'),
        ...formatFilmDistance(
          mode.value === 'trip'
            ? tot.distance / Math.max(1, days.length)
            : tot.rides > 0
              ? tot.distance / tot.rides
              : 0,
          f,
          1,
        ),
      },
    ],
    highlights: highlightLines,
    photos: photos.value,
    fontFamily: fontFamily.value,
    accent: ACCENT,
    attribution: filmBasemapAttribution(
      basemap.value,
      getBasemapPreset(basemap.value).attribution,
      config.value.map.tileUrl,
    ),
    brand: config.value.branding.appName,
  }
})

/** Label and sub-label of a chapter card: the month, or `第 N 天` with that day's date and distance. */
function chapterCardText(chapter: number): { label: string; sublabel?: string } {
  const label = content.value.chapterNames[chapter] ?? ''
  if (mode.value !== 'trip' || hideDates.value) return { label }
  const day = chapters.value.days[chapter]
  const d = formatFilmDistance(chapterDistance.value[chapter] ?? 0, fmt.value, 1)
  return { label, sublabel: day ? `${shortDate(day)} · ${d.value} ${d.unit}` : undefined }
}

// --- Map and frames ---
const stage = ref<HTMLElement | null>(null)
const mapContainer = ref<HTMLElement | null>(null)
const overlay = ref<HTMLCanvasElement | null>(null)
const stageScale = ref(0.5)
const mapReady = ref(false)
const plan = shallowRef<RecapCameraPlan | null>(null)
let recapMap: RecapMap | null = null
let resizeObserver: ResizeObserver | null = null

async function setupMap(): Promise<void> {
  recapMap?.destroy()
  recapMap = null
  mapReady.value = false
  plan.value = null
  if (!mapContainer.value || sortedRides.value.length === 0) return
  const instance = new RecapMap(mapContainer.value, {
    ...size.value,
    basemap: basemap.value,
    tileUrl: config.value.map.tileUrl,
    accent: ACCENT,
    connectGaps: mode.value === 'trip' && !shareRadius(),
  })
  recapMap = instance
  try {
    await instance.init(sortedRides.value)
    if (recapMap !== instance) return
    const list = sortedRides.value
    const away = new Map<number, FilmCamera>()
    if (mode.value === 'trip') {
      // A trip moves on every day: each ride gets its own shot, the whole trip opens and closes it.
      list.forEach((r, i) => away.set(i, instance.cameraFor([r])))
      plan.value = { home: instance.cameraFor(list), away }
    } else {
      const home = homeRides(list)
      list.forEach((r, i) => {
        if (!home.has(i)) away.set(i, instance.cameraFor([r]))
      })
      plan.value = { home: instance.cameraFor(list.filter((_, i) => home.has(i))), away }
    }
    mapReady.value = true
    renderPreview()
  } catch {
    if (recapMap === instance) toasts.error(t('film.mapError'))
  }
}
watch([size, basemap, sortedRides, mode, mapContainer], () => void setupMap(), { flush: 'post' })

function setFrame(map: RecapMap, camera: RecapCameraPlan, tt: number) {
  const s = script.value
  const recap = recapStateAt(s, tt)
  const outroStart = s.durationS - s.outroS
  const dashboardAlpha = Math.min(
    1,
    Math.max(0, (tt - (s.introS - 0.5)) / 0.5),
    1 - Math.min(1, Math.max(0, (tt - outroStart) / 0.5)),
  )
  const introAlpha = 1 - Math.min(1, Math.max(0, (tt - (s.introS - 0.6)) / 0.6))
  const chapterStart = [...s.chapters].reverse().find((c) => tt >= c.t)
  const since = chapterStart ? tt - chapterStart.t : Infinity
  const hold = mode.value === 'trip' ? 1.8 : 1.2
  const chapterAlpha = since < hold ? Math.min(since / 0.25, (hold - since) / 0.4, 1) : 0
  const ride = s.slots[recap.active?.index ?? recap.done - 1]?.ride
  const head = map.setFrame(recapCameraAt(camera, s, tt), recap)
  return {
    t: tt,
    recap,
    dashboardAlpha,
    introAlpha,
    outro:
      tt >= outroStart + 0.3
        ? { alpha: Math.min(1, (tt - outroStart - 0.3) / 0.5), localT: tt - outroStart - 0.3 }
        : null,
    chapterCard:
      content.value.chapterNames.length && chapterStart && chapterAlpha > 0 && tt >= s.introS
        ? { ...chapterCardText(chapterStart.chapter), alpha: chapterAlpha }
        : null,
    activeLabel:
      ride && !hideDates.value ? [ride.day, ride.name].filter(Boolean).join(' · ') : null,
    head,
  }
}

function drawFrame(tt: number, ctx: CanvasRenderingContext2D): void {
  if (!recapMap || !plan.value) return
  const hud = setFrame(recapMap, plan.value, tt)
  drawRecapHud(ctx, size.value.width, size.value.height, content.value, hud)
}

const currentT = ref(0)
const playing = ref(false)
let rafId: number | null = null
let lastTs = 0

function renderPreview(): void {
  if (!mapReady.value || exporting.value) return
  const ctx = overlay.value?.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, size.value.width, size.value.height)
  drawFrame(currentT.value, ctx)
}
watch([content, script], renderPreview)

function tick(ts: number): void {
  if (!playing.value) return
  if (lastTs === 0) lastTs = ts
  currentT.value += Math.min(0.1, (ts - lastTs) / 1000)
  lastTs = ts
  if (currentT.value >= script.value.durationS) {
    currentT.value = script.value.durationS
    pause()
  }
  renderPreview()
  if (playing.value) rafId = requestAnimationFrame(tick)
}
function play(): void {
  if (!mapReady.value) return
  if (currentT.value >= script.value.durationS - 0.05) currentT.value = 0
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
function seek(event: Event): void {
  currentT.value = Number((event.target as HTMLInputElement).value)
  if (playing.value) music.playFrom(currentT.value)
  renderPreview()
}

// --- Music ---
const musicOffset = ref(0)
const musicVolume = ref(0.8)
const music = useFilmMusic(
  computed(() => durationS.value),
  musicOffset,
  musicVolume,
)

// --- Export ---
const exporting = ref(false)
const prepareMusic = useFilmMusicExport(music, exporting)
const exportProgress = ref(0)
let exportAbort: AbortController | null = null

// --- VeloCut bridge ---
const velocutUrl = useVelocutUrl()
const velocutInstalled = useVelocutInstalled()
const canUseVelocut = computed(() => Boolean(velocutUrl.value || velocutInstalled.value))
const { exportedFilm, clearExportedFilm, downloadFilm, canRetryShare, retryShare } =
  useExportedFilm(canUseVelocut)
const launchingVelocut = ref(false)
const velocutSendOpen = ref(false)

async function openVelocutSend(): Promise<void> {
  if (velocutUrl.value) {
    velocutSendOpen.value = true
    return
  }
  if (!velocutInstalled.value || launchingVelocut.value) return
  launchingVelocut.value = true
  try {
    const resolved = await wakeVelocutAndWait('/')
    if (!resolved) {
      toasts.error(t('film.velocut.errors.launchFailed'))
      return
    }
    velocutSendOpen.value = true
  } finally {
    launchingVelocut.value = false
  }
}

watch([script, content, aspect, basemap, () => music.mixed.value], clearExportedFilm)
watch(chosen, () => exportAbort?.abort())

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
  if (!mapReady.value || exporting.value || velocutSendOpen.value) return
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
  if (!recapMap || !mapReady.value || exporting.value) return
  pause()
  exporting.value = true
  exportProgress.value = 0
  exportAbort = new AbortController()
  const map = recapMap
  const { width, height } = size.value
  try {
    if (canRetryShare.value) {
      exportProgress.value = 1
      await retryShare(exportAbort.signal)
      return
    }
    await document.fonts.ready
    if (!(await prepareMusic()) || exportAbort.signal.aborted) return
    const result = await exportFilm({
      width,
      height,
      fps: FPS,
      frameCount: script.value.frameCount,
      signal: exportAbort.signal,
      audio: music.mixed.value,
      onProgress: (done, total) => (exportProgress.value = done / total),
      drawFrame: async (index, ctx) => {
        const hud = setFrame(map, plan.value!, index / FPS)
        const complete = await map.waitForTiles()
        if (map.canvas) ctx.drawImage(map.canvas, 0, 0, width, height)
        drawRecapHud(ctx, width, height, content.value, hud)
        return complete
      },
    })
    const period = hideDates.value
      ? 'rides'
      : mode.value === 'year'
        ? String(year.value)
        : `${fromDate.value}_${toDate.value}`
    const filename = `velotrace-${mode.value === 'trip' ? 'trip' : 'recap'}-${period}-${aspect.value}-${durationS.value}s.mp4`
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

function updateStageScale(): void {
  const w = stage.value?.clientWidth ?? 0
  if (w > 0) stageScale.value = w / (size.value.width / FILM_PIXEL_RATIO)
}
watch(size, updateStageScale, { flush: 'post' })
watch(stage, (el, old) => {
  if (old) resizeObserver?.unobserve(old)
  if (el) {
    resizeObserver?.observe(el)
    updateStageScale()
  }
})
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
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('keydown', onKeyDown)
  pause()
  exportAbort?.abort()
  resizeObserver?.disconnect()
  recapMap?.destroy()
  recapMap = null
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
        <Button variant="ghost" size="sm" class="self-start" @click="backToSummary">
          <ArrowLeft class="size-4" />
          {{ t('film.recap.back') }}
        </Button>
        <div class="flex flex-wrap items-center gap-2">
          <h1 class="text-page-title">{{ t('film.recap.title') }}</h1>
          <Button
            v-if="activityType"
            variant="outline"
            size="sm"
            class="rounded-full max-lg:min-h-11"
            :disabled="exporting"
            :aria-label="t('film.recap.clearType', { type: typeLabel })"
            @click="setQuery({ type: undefined })"
          >
            {{ typeLabel }}
            <X class="size-4" aria-hidden="true" />
          </Button>
        </div>
        <p class="text-body">{{ t('film.recap.pageSubtitle') }}</p>
      </div>
      <div class="flex items-center gap-2">
        <Button
          v-if="canUseVelocut && exportedFilm && !exporting"
          variant="outline"
          :disabled="launchingVelocut"
          @click="openVelocutSend"
        >
          <Send class="size-4" />
          {{ launchingVelocut ? t('film.velocut.launching') : t('film.velocut.send') }}
        </Button>
        <Button v-if="exporting" variant="outline" @click="exportAbort?.abort()">
          <X class="size-4" />
          {{ t('film.export.cancel') }}
        </Button>
        <Button
          :disabled="!mapReady || exporting || music.decoding.value || photosPending"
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
    </div>

    <ErrorState
      v-if="isError"
      :title="t('activities.heatmap.errorTitle')"
      :description="t('activities.heatmap.errorDescription')"
      @retry="refetch"
    >
      <template #action="{ retry }">
        <Button variant="outline" size="sm" @click="retry">{{
          t('activities.error.retry')
        }}</Button>
      </template>
    </ErrorState>

    <div
      v-else
      class="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start"
    >
      <div class="flex flex-col gap-2 lg:sticky lg:top-[4.25rem]">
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
              {{
                isLoading
                  ? t('film.loading')
                  : sortedRides.length === 0
                    ? t('film.recap.empty')
                    : t('film.loading')
              }}
            </div>
            <div
              v-if="exporting"
              class="absolute inset-x-0 bottom-0 bg-black/60 px-3 py-2 text-xs text-white"
            >
              {{ t('film.export.keepVisible') }}
            </div>
          </div>
        </div>
        <Card class="flex flex-row items-center gap-2 py-3">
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
            @click="(pause(), (currentT = 0), renderPreview())"
          >
            <RotateCcw class="size-4" />
          </Button>
          <input
            type="range"
            class="flex-1 accent-primary"
            min="0"
            :max="script.durationS"
            step="0.033"
            :value="currentT"
            :disabled="!mapReady || exporting"
            :aria-label="t('film.recap.position')"
            @input="seek"
          />
          <span class="w-20 text-right text-xs tabular-nums text-muted-foreground">
            {{ currentT.toFixed(1) }} / {{ script.durationS }} s
          </span>
        </Card>
      </div>

      <Card class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <Label>{{ t('film.recap.mode') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="m in ['year', 'range', 'trip'] as const"
              :key="m"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(mode === m)"
              :disabled="exporting"
              @click="setMode(m)"
            >
              {{ t(`film.recap.modes.${m}`) }}
            </button>
          </div>
          <p class="text-hint">{{ t(`film.recap.modes.${mode}Hint`) }}</p>

          <div v-if="mode === 'year'" class="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              :disabled="exporting || year <= minYear"
              :aria-label="t('film.recap.previousYear')"
              @click="goYear(-1)"
            >
              <ChevronLeft class="size-4" />
            </Button>
            <span class="w-14 text-center font-semibold tabular-nums">{{ year }}</span>
            <Button
              variant="ghost"
              size="icon"
              :disabled="exporting || year >= thisYear"
              :aria-label="t('film.recap.nextYear')"
              @click="goYear(1)"
            >
              <ChevronRight class="size-4" />
            </Button>
          </div>
          <div v-else class="flex items-center gap-2 text-xs">
            <input
              type="date"
              class="min-w-0 flex-1 rounded-input border border-border bg-transparent px-2 py-1"
              :value="fromDate"
              :min="`${minYear}-01-01`"
              :max="toDate"
              :aria-label="t('film.recap.from')"
              :disabled="exporting"
              @change="setQuery({ from: ($event.target as HTMLInputElement).value || undefined })"
            />
            <span>–</span>
            <input
              type="date"
              class="min-w-0 flex-1 rounded-input border border-border bg-transparent px-2 py-1"
              :value="toDate"
              :min="fromDate"
              :max="toDate > today ? toDate : today"
              :aria-label="t('film.recap.to')"
              :disabled="exporting"
              @change="setQuery({ to: ($event.target as HTMLInputElement).value || undefined })"
            />
          </div>
          <Input
            v-if="mode === 'trip'"
            v-model="tripTitle"
            :placeholder="t('film.recap.tripTitle')"
            :aria-label="t('film.recap.tripTitleLabel')"
            :disabled="exporting"
          />
          <p class="text-hint">
            {{ t('film.recap.count', { n: sortedRides.length }) }}
          </p>
          <p v-if="photosPending" class="text-hint" role="status">
            {{ t('film.recap.photosLoading') }}
          </p>
          <p
            v-else-if="photoError || photoData?.truncated || missingThumbs"
            class="text-hint"
            role="status"
          >
            {{ t('film.recap.photosIncomplete') }}
          </p>
          <ul v-if="mode !== 'year'" class="flex max-h-56 flex-col gap-1 overflow-y-auto">
            <li v-for="r in periodRides" :key="r.track.id">
              <label
                class="flex cursor-pointer items-center gap-2 rounded-input border border-border px-2 py-1 text-xs"
                :class="excluded.has(r.track.id) ? 'opacity-50' : ''"
              >
                <input
                  type="checkbox"
                  class="accent-primary"
                  :checked="!excluded.has(r.track.id)"
                  :disabled="exporting"
                  @change="toggleRide(r.track.id)"
                />
                <span class="tabular-nums">{{ shortDate(r.day) }}</span>
                <span class="flex-1 truncate">{{ r.track.name }}</span>
                <span class="tabular-nums text-muted-foreground">{{
                  `${formatFilmDistance(r.track.distance, fmt, 1).value} ${formatFilmDistance(r.track.distance, fmt, 1).unit}`
                }}</span>
              </label>
            </li>
          </ul>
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
              @click="aspect = a"
            >
              {{ t(`film.aspect.${a}`) }}
            </button>
          </div>
        </div>
        <div class="flex flex-col gap-2">
          <Label>{{ t('film.duration') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="d in [30, 60] as const"
              :key="d"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(durationS === d)"
              :disabled="exporting"
              @click="durationS = d"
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
        <FilmMusicPicker :music="music" :exporting="exporting" @before-load="pause">
          <p class="text-hint">{{ t('film.music.hint') }}</p>
        </FilmMusicPicker>
      </Card>
    </div>
    <VelocutSendDialog
      v-if="velocutUrl && exportedFilm"
      v-model:open="velocutSendOpen"
      :base="velocutUrl"
      :activity-id="null"
      :film="exportedFilm"
    />
  </section>
</template>
