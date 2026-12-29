<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { ArrowLeft, Download, Pause, Play, RotateCcw, Send, X } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { useCreationBack } from '@/composables/useCreationBack'
import { useToasts } from '@/composables/useToasts'
import {
  useActivityQuery,
  useActivityStreamsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import {
  BASEMAP_PRESETS,
  getBasemapPreset,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import {
  shareTrack,
  shareActivity,
  shareHistoryTrack,
  shareRadius,
} from '@/features/activities/utils/sharePrivacy'
import { type AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import type { Activity } from '@/features/activities/types'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import { useHeatmapQuery } from '@/features/heatmap/composables/useHeatmapQuery'
import { useVelocutInstalled, useVelocutUrl, wakeVelocutAndWait } from '@/services/runtime'
import { formatZonedDateTime, rideLocalDay } from '@/utils/datetime'
import { isUuid } from '@/utils/validation'

import FilmMusicPicker from '../components/FilmMusicPicker.vue'
import VelocutSendDialog from '../components/VelocutSendDialog.vue'
import { useExportedFilm } from '../composables/useExportedFilm'
import { useFilmMusic, useFilmMusicExport } from '../composables/useFilmMusic'
import { buildCompareFrames, buildCompareScript, type CompareFrame } from '../utils/compareFilm'
import { drawCompareHud, type CompareHudContent, type CompareHudState } from '../utils/compareHud'
import {
  buildRace,
  compareRoutes,
  comparisonTrack,
  gapAt,
  riderAt,
  type RaceClockMode,
} from '../utils/compareRace'
import { CompareMap, RIDER_COLORS } from '../utils/compareRenderer'
import type { FilmCamera } from '../utils/filmCamera'
import { exportFilm, FilmExportError } from '../utils/filmExport'
import {
  formatFilmDistance,
  formatFilmElevation,
  formatFilmSpeed,
  type FilmUnitKey,
} from '../utils/filmHud'
import { FILM_PIXEL_RATIO, filmBasemapAttribution } from '../utils/filmRenderer'

const FPS = 30
const route = useRoute()
const goBack = useCreationBack()
const fromStudio = computed(() => route.query.studio === '1')
const router = useRouter()
const { t, locale } = useI18n()
const toasts = useToasts()
const { config } = useAppConfig()
const units = useDisplayUnits()

const idOf = (raw: unknown) => (typeof raw === 'string' && isUuid(raw) ? raw.toLowerCase() : null)
const aId = computed(() => idOf(route.params.id))
const bId = computed(() => idOf(route.query.with))
const { data: sourceA, isLoading, isError, refetch } = useActivityQuery(aId)
const opponent = useActivityQuery(bId)
const { data: sourceB } = opponent
const activityA = computed(() => sourceA.value && shareActivity(sourceA.value))
const activityB = computed(() => sourceB.value && shareActivity(sourceB.value))
const streamQueryA = useActivityStreamsQuery(
  aId,
  computed(() => !!activityA.value),
)
const streamQueryB = useActivityStreamsQuery(
  bId,
  computed(() => !!activityB.value),
)

function trackOf(a: Activity | null | undefined, streams: unknown) {
  if (!a || a.isHidden || !Array.isArray(streams)) return []
  return shareTrack(a, streams)
}
const trackA = computed(() => trackOf(activityA.value, streamQueryA.data.value))
const trackB = computed(() => trackOf(activityB.value, streamQueryB.data.value))

// --- Opponents: rides that share most of this route, both ways ---
const opponents = useHeatmapQuery(
  computed(() => ({
    startDate: null,
    endDate: null,
    activityType: null,
    sport: 'bike' as const,
    compareDistance: activityA.value?.distance || trackA.value.at(-1)?.distanceM || 0,
  })),
  'compare',
)
const loadingCandidates = computed(
  () => opponents.isLoading?.value || streamQueryA.isLoading?.value,
)
const candidateError = computed(() => opponents.isError?.value || streamQueryA.isError?.value)
function retryCandidates() {
  if (streamQueryA.isError?.value) void streamQueryA.refetch()
  if (opponents.isError?.value) void opponents.refetch()
}
const candidates = computed(() => {
  if (loadingCandidates.value || candidateError.value || trackA.value.length < 2) return []
  const radius = shareRadius()
  const tracks = (opponents.data.value?.tracks ?? []).flatMap(
    (t) => shareHistoryTrack(t, radius) ?? [],
  )
  const me = tracks.find((x) => x.id === aId.value)
  // The base can be outside the search window. Keep segment boundaries when
  // reducing the full track for the initial scan of all candidates.
  const stride = Math.ceil(trackA.value.length / 600)
  const base = me?.points.length
    ? comparisonTrack(me.points, me.distance, me.breaks)
    : trackA.value.filter(
        (p, i, points) =>
          i % stride === 0 ||
          i === points.length - 1 ||
          p.breakBefore ||
          points[i + 1]?.breakBefore,
      )
  return tracks
    .flatMap((track) => {
      if (track.id === aId.value) return []
      const result = compareRoutes(
        base,
        comparisonTrack(track.points, track.distance, track.breaks),
      )
      return result ? [{ track, score: result.score, partial: result.partial }] : []
    })
    .sort((a, b) => Number(a.partial) - Number(b.partial) || b.score - a.score)
})
function pickOpponent(id: string): void {
  void router.replace({ query: { ...route.query, with: id } })
}
watch(
  [candidates, () => route.query.with],
  ([list, selected]) => {
    // Only a real repeat of the route is picked for the user; a partial match is their call.
    const best = list[0]
    if (selected === undefined && best && !best.partial) pickOpponent(best.track.id)
  },
  { immediate: true },
)

// --- Options and race ---
const clockMode = ref<RaceClockMode>('moving')
const durationS = ref<15 | 30 | 60>(30)
const aspect = ref<'landscape' | 'portrait'>('landscape')
const basemap = ref<BasemapId>('satellite')
const size = computed(() =>
  aspect.value === 'landscape' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 },
)
// Never trust the sampled match or a URL for a verdict. Check the original GPS data.
const match = computed(() =>
  bId.value && bId.value !== aId.value ? compareRoutes(trackA.value, trackB.value) : null,
)
const race = computed(() =>
  match.value ? buildRace(trackA.value, trackB.value, clockMode.value, match.value) : null,
)
const opponentError = computed(() => opponent.isError?.value || streamQueryB.isError?.value)
function retryOpponent() {
  if (opponent.isError?.value) void opponent.refetch()
  if (streamQueryB.isError?.value) void streamQueryB.refetch()
}
const previewMessage = computed(() => {
  if (streamQueryA.isError?.value || opponentError.value) return t('activities.error.title')
  if (streamQueryA.isLoading?.value || opponent.isLoading?.value || streamQueryB.isLoading?.value)
    return t('film.loading')
  if (trackA.value.length < 2) return t('film.compare.unmatched')
  if (route.query.with === undefined) {
    if (candidateError.value) return t('activities.error.title')
    if (loadingCandidates.value) return t('film.loading')
    return t(candidates.value.length ? 'film.compare.pick' : 'film.compare.noCandidates')
  }
  if (!match.value) return t('film.compare.unmatched')
  if (!race.value) return t('film.compare.noTime')
  return t('film.loading')
})
const script = computed(() =>
  race.value ? buildCompareScript(race.value, durationS.value, FPS) : null,
)
/** Signed time gap (rider 0 ahead positive) at 200 points across the race, for the sparkline. */
const gapSeries = computed(() => {
  const r = race.value
  const s = script.value
  if (!r || !s) return []
  return Array.from({ length: 201 }, (_, i) => {
    const g = gapAt(r, (i / 200) * s.raceS)
    return g.leader === null ? 0 : g.leader === 0 ? g.timeS : -g.timeS
  })
})

// --- Content ---
const fmt = computed(() => ({ units: units.value, unit: (k: FilmUnitKey) => t(`units.${k}`) }))
function dateLabel(a: Activity | null | undefined): string {
  if (!a) return ''
  return (
    formatZonedDateTime(a.startTime, a.timezone, locale.value, {
      month: 'short',
      day: 'numeric',
    }) || ''
  )
}
function clock(seconds: number): string {
  const s = Math.round(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`
}
const fontFamily = ref('sans-serif')
const content = computed<CompareHudContent | null>(() => {
  const r = race.value
  const a = activityA.value
  const b = activityB.value
  if (!r || !a || !b) return null
  const f = fmt.value
  const labels: [string, string] = [
    [t('film.compare.this'), dateLabel(a)].filter(Boolean).join(' · '),
    !dateLabel(b) || dateLabel(b) === dateLabel(a)
      ? [t('film.compare.other'), dateLabel(b)].filter(Boolean).join(' · ')
      : dateLabel(b),
  ]
  const mean = (
    pts: readonly AlignedTrackPoint[],
    pick: (p: AlignedTrackPoint) => number | null,
  ) => {
    const v = pts.map(pick).filter((x): x is number => x !== null)
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null
  }
  const totalM = (pts: readonly AlignedTrackPoint[]) => pts[pts.length - 1]?.distanceM ?? 0
  const speeds = r.map((x) => (x.finishS > 0 ? (totalM(x.points) / x.finishS) * 3.6 : 0)) as [
    number,
    number,
  ]
  const hrs = r.map((x) => mean(x.points, (p) => p.hr)) as [number | null, number | null]
  const pows = r.map((x) => mean(x.points, (p) => p.power)) as [number | null, number | null]
  const better = (va: number | null, vb: number | null, higher: boolean): 0 | 1 | null =>
    va === null || vb === null || Math.abs(va - vb) < 1e-6 ? null : va > vb === higher ? 0 : 1
  const winner = better(Math.round(r[0].finishS), Math.round(r[1].finishS), false)
  const shared = match.value?.partial
  const results: CompareHudContent['results'] = [
    {
      label: t('film.compare.time'),
      values: [clock(r[0].finishS), clock(r[1].finishS)],
      better: winner,
    },
  ]
  if (!a.privacy.hideSpeed && !b.privacy.hideSpeed)
    results.push({
      label: t('film.compare.avgSpeed'),
      values: speeds.map((v) => {
        const x = formatFilmSpeed(v, f)
        return `${x.value} ${x.unit}`
      }) as [string, string],
      better: better(speeds[0], speeds[1], true),
    })
  if (hrs[0] !== null && hrs[1] !== null) {
    results.push({
      label: t('film.compare.avgHr'),
      values: hrs.map((v) => `${Math.round(v!)}`) as [string, string],
      better: null,
    })
  }
  if (pows[0] !== null && pows[1] !== null) {
    results.push({
      label: t('film.compare.avgPower'),
      values: pows.map((v) => `${Math.round(v!)} W`) as [string, string],
      better: better(pows[0], pows[1], true),
    })
  }
  const dist = formatFilmDistance(totalM(r[0].points), f, 1)
  return {
    title: t(shared ? 'film.compare.sharedSection' : 'film.compare.title'),
    introLine: `${activityA.value?.name ?? ''} · ${dist.value} ${dist.unit}`,
    riders: [
      { label: labels[0], color: RIDER_COLORS[0] },
      { label: labels[1], color: RIDER_COLORS[1] },
    ],
    speed: (s) =>
      s.speedKmh === null || a.privacy.hideSpeed || b.privacy.hideSpeed
        ? { value: '', unit: '' }
        : formatFilmSpeed(s.speedKmh, f),
    metrics: (s) => {
      const d = formatFilmDistance(s.distanceM, f, 1)
      const out = [{ label: t('film.hud.distance'), value: d.value, unit: d.unit }]
      if (s.hr !== null)
        out.push({ label: t('film.hud.hr'), value: String(Math.round(s.hr)), unit: t('units.bpm') })
      if (s.power !== null)
        out.push({ label: t('film.hud.power'), value: String(Math.round(s.power)), unit: 'W' })
      if (s.elevationM !== null && out.length < 3) {
        const e = formatFilmElevation(s.elevationM, f)
        out.push({ label: t('film.hud.elevation'), value: e.value, unit: e.unit })
      }
      return out
    },
    labels: {
      gapAhead: t('film.compare.ahead'),
      level: t('film.compare.level'),
      overtake: t('film.compare.overtake'),
      vs: 'VS',
      raceClock: t(
        clockMode.value === 'moving' ? 'film.compare.movingClock' : 'film.compare.elapsedClock',
      ),
    },
    results,
    winnerLine:
      (shared ? t('film.compare.sharedSection') + ' · ' : '') +
      (winner === null
        ? t('film.compare.tie')
        : t('film.compare.winner', {
            name: labels[winner],
            gap: clock(Math.abs(Math.round(r[0].finishS) - Math.round(r[1].finishS))),
          })),
    fontFamily: fontFamily.value,
    attribution: filmBasemapAttribution(
      basemap.value,
      getBasemapPreset(basemap.value).attribution,
      config.value.map.tileUrl,
    ),
    brand: config.value.branding.appName,
  }
})

// --- Map, frames, preview ---
const stage = ref<HTMLElement | null>(null)
const mapContainer = ref<HTMLElement | null>(null)
const overlay = ref<HTMLCanvasElement | null>(null)
const stageScale = ref(0.5)
const mapReady = ref(false)
const overview = shallowRef<FilmCamera | null>(null)
let compareMap: CompareMap | null = null
let resizeObserver: ResizeObserver | null = null

async function setupMap(): Promise<void> {
  compareMap?.destroy()
  compareMap = null
  mapReady.value = false
  overview.value = null
  overlay.value?.getContext('2d')?.clearRect(0, 0, size.value.width, size.value.height)
  const pair = race.value
  if (!mapContainer.value || !pair) return
  const instance = new CompareMap(mapContainer.value, {
    ...size.value,
    basemap: basemap.value,
    tileUrl: config.value.map.tileUrl,
  })
  compareMap = instance
  try {
    await instance.init([pair[0].points, pair[1].points])
    if (compareMap !== instance) return
    overview.value = instance.overviewCamera()
    mapReady.value = true
    renderPreview()
  } catch {
    if (compareMap === instance) toasts.error(t('film.mapError'))
  }
}
watch(race, () => {
  pause()
  currentT.value = 0
  if (exporting.value) exportAbort?.abort()
})
watch([size, basemap, race, mapContainer], () => void setupMap(), { flush: 'post' })

const frames = computed<CompareFrame[]>(() =>
  script.value && race.value && overview.value
    ? buildCompareFrames(script.value, race.value, overview.value, aspect.value === 'portrait')
    : [],
)

function hudState(frame: CompareFrame): CompareHudState | null {
  const r = race.value
  const s = script.value
  if (!r || !s || !compareMap) return null
  const tt = frame.t
  const outroStart = s.durationS - s.outroS
  const dashboardAlpha = Math.min(
    1,
    Math.max(0, (tt - (s.introS - 0.5)) / 0.5),
    1 - Math.min(1, Math.max(0, (tt - outroStart) / 0.5)),
  )
  const riders = r.map((x) => {
    const at = riderAt(x, frame.raceT)
    return { sample: at.sample, marker: compareMap!.project(at.sample.lng, at.sample.lat) }
  }) as CompareHudState['riders']
  const g = gapAt(r, frame.raceT)
  const dist = formatFilmDistance(g.distanceM, fmt.value, g.distanceM >= 1000 ? 1 : 0)
  const distText =
    g.distanceM >= 1000
      ? `${dist.value} ${dist.unit}`
      : `${Math.round(g.distanceM)} ${t('units.m')}`
  const card = s.cards.find((c) => tt >= c.t0 && tt <= c.t1)
  const progress = s.raceS > 0 ? frame.raceT / s.raceS : 0
  return {
    t: tt,
    dashboardAlpha,
    raceClock: clock(frame.raceT),
    riders,
    gap: { leader: g.leader, text: `${clock(g.timeS)} · ${distText}` },
    gapHistory: gapSeries.value.slice(0, Math.max(1, Math.round(progress * 200) + 1)),
    leadCard: card
      ? { leader: card.leader, alpha: Math.min(1, (tt - card.t0) / 0.3, (card.t1 - tt) / 0.3) }
      : null,
    introAlpha: 1 - Math.min(1, Math.max(0, (tt - (s.introS - 0.6)) / 0.6)),
    outro:
      tt >= outroStart + 0.3
        ? { alpha: Math.min(1, (tt - outroStart - 0.3) / 0.5), localT: tt - outroStart - 0.3 }
        : null,
  }
}

function applyFrame(index: number): CompareFrame | null {
  const frame = frames.value[index]
  const r = race.value
  if (!frame || !r || !compareMap) return null
  const progress = r.map((x) => {
    const own = riderAt(x, frame.raceT).sample.distanceM
    const total = x.points[x.points.length - 1]?.distanceM ?? 0
    return total > 0 ? own / total : 0
  }) as [number, number]
  compareMap.setFrame(frame.camera, progress)
  return frame
}

function drawOverlay(frame: CompareFrame, ctx: CanvasRenderingContext2D): void {
  const c = content.value
  const st = hudState(frame)
  if (c && st) drawCompareHud(ctx, size.value.width, size.value.height, c, st)
}

const currentT = ref(0)
const playing = ref(false)
let rafId: number | null = null
let lastTs = 0
function renderPreview(): void {
  if (!mapReady.value || exporting.value || frames.value.length === 0) return
  const frame = applyFrame(Math.min(frames.value.length - 1, Math.floor(currentT.value * FPS)))
  const ctx = overlay.value?.getContext('2d')
  if (!frame || !ctx) return
  ctx.clearRect(0, 0, size.value.width, size.value.height)
  drawOverlay(frame, ctx)
}
watch([frames, content], renderPreview)
function tick(ts: number): void {
  if (!playing.value) return
  if (lastTs === 0) lastTs = ts
  currentT.value += Math.min(0.1, (ts - lastTs) / 1000)
  lastTs = ts
  if (currentT.value >= (script.value?.durationS ?? 0)) {
    currentT.value = script.value?.durationS ?? 0
    pause()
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
function seek(event: Event): void {
  currentT.value = Number((event.target as HTMLInputElement).value)
  if (playing.value) music.playFrom(currentT.value)
  renderPreview()
}

// --- Music ---
const music = useFilmMusic(
  computed(() => durationS.value),
  ref(0),
  ref(0.8),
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

watch([content, script, aspect, basemap, () => music.mixed.value], clearExportedFilm)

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
  if (!compareMap || !mapReady.value || exporting.value || !script.value) return
  pause()
  exporting.value = true
  exportProgress.value = 0
  exportAbort = new AbortController()
  const map = compareMap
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
      frameCount: frames.value.length,
      signal: exportAbort.signal,
      audio: music.mixed.value,
      onProgress: (done, total) => (exportProgress.value = done / total),
      drawFrame: async (index, ctx) => {
        const frame = applyFrame(index)!
        const complete = await map.waitForTiles()
        if (map.canvas) ctx.drawImage(map.canvas, 0, 0, width, height)
        drawOverlay(frame, ctx)
        return complete
      },
    })
    const day = (a: Activity | null | undefined) =>
      rideLocalDay(a?.startTime ?? null, a?.timezone ?? null)
    const filename = `velotrace-compare-${day(activityA.value)}-vs-${day(activityB.value)}.mp4`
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
  renderPreview()
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('keydown', onKeyDown)
  pause()
  exportAbort?.abort()
  resizeObserver?.disconnect()
  compareMap?.destroy()
  compareMap = null
})

const chip = (active: boolean) =>
  active
    ? 'border-transparent bg-primary text-primary-foreground'
    : 'border-border bg-card text-muted-foreground hover:text-foreground'
const percent = (x: number) => `${Math.round(x * 100)}%`
</script>

<template>
  <section class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-col gap-1">
        <Button v-if="aId" as-child variant="ghost" size="sm" class="self-start">
          <RouterLink
            :to="{ name: fromStudio ? 'activity-create' : 'activity', params: { id: aId } }"
            replace
            @click.capture="goBack"
          >
            <ArrowLeft class="size-4" />
            {{ t(fromStudio ? 'home.creation.title' : 'film.back') }}
          </RouterLink>
        </Button>
        <h1 class="text-page-title">{{ t('film.compare.title') }}</h1>
        <p class="text-body">{{ t('film.compare.subtitle') }}</p>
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
        <Button :disabled="!mapReady || exporting || music.decoding.value" @click="startExport">
          <Download class="size-4" />
          {{
            exporting
              ? t('film.export.running', { percent: Math.round(exportProgress * 100) })
              : t(canRetryShare ? 'film.export.retryShare' : 'film.export.start')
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
    <Card v-else-if="!activityA" class="py-12 text-center text-body">{{ t('film.notFound') }}</Card>
    <div
      v-else
      class="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start"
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
              <div
                :key="`${aspect}-${basemap}-${bId}`"
                ref="mapContainer"
                class="absolute inset-0"
              />
              <canvas
                ref="overlay"
                :width="size.width"
                :height="size.height"
                class="pointer-events-none absolute inset-0 size-full"
              />
            </div>
            <div
              v-if="!mapReady"
              class="absolute inset-0 grid place-items-center px-6 text-center text-sm text-white/80"
            >
              <div role="status">
                {{ previewMessage }}
                <Button
                  v-if="opponentError"
                  class="ml-2"
                  variant="outline"
                  size="sm"
                  @click="retryOpponent"
                  >{{ t('activities.error.retry') }}</Button
                >
              </div>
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
            :max="script?.durationS ?? 0"
            step="0.033"
            :value="currentT"
            :disabled="!mapReady || exporting"
            :aria-label="t('film.recap.position')"
            @input="seek"
          />
          <span class="w-20 text-right text-xs tabular-nums text-muted-foreground">
            {{ currentT.toFixed(1) }} / {{ script?.durationS ?? 0 }} s
          </span>
        </Card>
      </div>

      <Card class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <Label>{{ t('film.compare.opponent') }}</Label>
          <p class="text-hint">{{ t('film.compare.opponentHint') }}</p>
          <div
            v-if="candidateError"
            class="flex items-center justify-between gap-2 text-hint"
            role="alert"
          >
            {{ t('film.compare.loadFailed') }}
            <Button variant="outline" size="sm" @click="retryCandidates">{{
              t('activities.error.retry')
            }}</Button>
          </div>
          <p v-else-if="loadingCandidates" class="text-hint" role="status">
            {{ t('film.loading') }}
          </p>
          <p v-else-if="!candidates.length && !bId" class="text-hint">
            {{ t('film.compare.noCandidates') }}
          </p>
          <p v-if="match?.partial && race" class="text-hint">{{ t('film.compare.partial') }}</p>
          <ul class="flex max-h-64 flex-col gap-1 overflow-y-auto">
            <li v-for="c in candidates" :key="c.track.id">
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-input border px-2 py-1.5 text-left text-xs"
                :class="bId === c.track.id ? 'border-primary bg-primary/10' : 'border-border'"
                :disabled="exporting"
                @click="pickOpponent(c.track.id)"
              >
                <span class="tabular-nums">{{
                  formatZonedDateTime(c.track.startTime, c.track.timezone, locale, {
                    dateStyle: 'medium',
                  })
                }}</span>
                <span class="flex-1 truncate">{{ c.track.name }}</span>
                <span class="tabular-nums text-muted-foreground">{{
                  `${formatFilmDistance(c.track.distance, fmt, 1).value} ${formatFilmDistance(c.track.distance, fmt, 1).unit}`
                }}</span>
                <span
                  class="shrink-0 text-right tabular-nums"
                  :class="
                    c.partial ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'
                  "
                  :title="c.partial ? t('film.compare.partial') : undefined"
                  ><span v-if="c.partial">{{ t('film.compare.partialLabel') }} · </span
                  >{{ percent(c.score) }}</span
                >
              </button>
            </li>
          </ul>
        </div>
        <div class="flex flex-col gap-2">
          <Label>{{ t('film.compare.clock') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="m in ['moving', 'elapsed'] as const"
              :key="m"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(clockMode === m)"
              :disabled="exporting"
              @click="clockMode = m"
            >
              {{ t(`film.compare.${m}`) }}
            </button>
          </div>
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
              v-for="d in [15, 30, 60] as const"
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
        <FilmMusicPicker :music="music" :exporting="exporting" @before-load="pause" />
      </Card>
    </div>
    <VelocutSendDialog
      v-if="velocutUrl && exportedFilm"
      v-model:open="velocutSendOpen"
      :base="velocutUrl"
      :activity-id="aId"
      :film="exportedFilm"
    />
  </section>
</template>
