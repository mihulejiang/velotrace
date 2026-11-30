<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Music,
  Pause,
  Play,
  RotateCcw,
  X,
} from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { resolveImageSource } from '@/components/ui/image/imageSource'
import { useToasts } from '@/composables/useToasts'
import { useDisplayUnits } from '@/features/activities/composables/useActivityDetail'
import {
  BASEMAP_PRESETS,
  getBasemapPreset,
  type BasemapId,
} from '@/features/activities/utils/map3d'
import { formatHmsDuration } from '@/features/activities/utils/format'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  useFootprintPhotosQuery,
  useHeatmapQuery,
} from '@/features/heatmap/composables/useHeatmapQuery'

import { useFilmMusic } from '../composables/useFilmMusic'
import type { FilmCamera } from '../utils/filmCamera'
import { rideStartMs } from '../utils/filmContent'
import { exportFilm, FilmExportError } from '../utils/filmExport'
import { formatFilmDistance, formatFilmElevation, type FilmUnitKey } from '../utils/filmHud'
import { FILM_PIXEL_RATIO } from '../utils/filmRenderer'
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

// --- Period ---
const thisYear = new Date().getFullYear()
const year = computed(() => {
  const y = Number(route.query.year)
  return Number.isInteger(y) && y > 1990 && y <= thisYear ? y : thisYear
})
function goYear(delta: number): void {
  void router.replace({ query: { ...route.query, year: String(year.value + delta) } })
}
const range = computed(() => ({ startDate: `${year.value}-01-01`, endDate: `${year.value}-12-31` }))
const { data: heatmap, isLoading } = useHeatmapQuery(
  computed(() => ({ ...range.value, activityType: null, sport: 'bike' as const })),
)
const { data: photoData } = useFootprintPhotosQuery(range, true)

// --- Rides ---
function localParts(ms: number, zone: string | null): { month: number; day: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone ?? undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(ms))
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
    return { month: Number(get('month')) - 1, day: `${get('year')}-${get('month')}-${get('day')}` }
  } catch {
    const d = new Date(ms)
    return { month: d.getUTCMonth(), day: d.toISOString().slice(0, 10) }
  }
}
const rides = computed<RecapRide[]>(() =>
  (heatmap.value?.tracks ?? []).flatMap((track) => {
    const startMs = rideStartMs(track.startTime)
    if (startMs === null || track.points.length < 2) return []
    return [
      {
        id: track.id,
        name: track.name,
        startMs,
        ...localParts(startMs, track.timezone),
        distance: track.distance,
        gain: track.elevationGain,
        timerS: track.totalTimerTime,
        points: track.points,
      },
    ]
  }),
)

// --- Options ---
const durationS = ref<30 | 60>(30)
const aspect = ref<'landscape' | 'portrait'>('landscape')
const basemap = ref<BasemapId>('satellite')
const size = computed(() =>
  aspect.value === 'landscape' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 },
)
const script = computed(() => buildRecapScript(rides.value, durationS.value, FPS))
const sortedRides = computed(() => script.value.slots.map((s) => s.ride))

// --- Content ---
const fmt = computed(() => ({
  units: units.value,
  unit: (key: FilmUnitKey) => t(`units.${key}`),
}))
const monthNames = computed(() =>
  Array.from({ length: 12 }, (_, m) =>
    new Intl.DateTimeFormat(locale.value, { month: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, m, 1)),
    ),
  ),
)
const totals = computed(() => recapStateAt(script.value, script.value.durationS).totals)
const highlights = computed(() => recapHighlights(sortedRides.value))
const fontFamily = ref('sans-serif')
const photos = shallowRef<HTMLImageElement[]>([])
watch(
  photoData,
  (data) => {
    const list = data?.photos ?? []
    const step = Math.max(1, Math.floor(list.length / 6))
    const picks = list.filter((_, i) => i % step === 0).slice(0, 6)
    photos.value = []
    for (const p of picks) {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => (photos.value = [...photos.value, img])
      img.src = resolveImageSource(p.thumbUrl)
    }
  },
  { immediate: true },
)

const content = computed<RecapHudContent>(() => {
  const f = fmt.value
  const dist = (m: number) => formatFilmDistance(m, f, 0)
  const tot = totals.value
  const h = highlights.value
  const hours = (s: number) => ({ value: (s / 3600).toFixed(0), unit: t('film.recap.hours') })
  const highlightLines: string[] = []
  if (h.longest) {
    const d = formatFilmDistance(h.longest.distance, f, 1)
    highlightLines.push(
      t('film.recap.longest', { name: h.longest.name, value: `${d.value} ${d.unit}` }),
    )
  }
  if (h.biggestClimb?.gain) {
    const g = formatFilmElevation(h.biggestClimb.gain, f)
    highlightLines.push(
      t('film.recap.climb', { name: h.biggestClimb.name, value: `${g.value} ${g.unit}` }),
    )
  }
  if (h.topMonth !== null) {
    highlightLines.push(
      t('film.recap.days', { n: h.activeDays, month: monthNames.value[h.topMonth] ?? '' }),
    )
  }
  const d = dist(tot.distance)
  return {
    title: String(year.value),
    subtitle: t('film.recap.subtitle'),
    introLine: t('film.recap.introLine', { n: tot.rides, distance: `${d.value} ${d.unit}` }),
    monthNames: monthNames.value,
    counters: [
      {
        label: t('film.recap.rides'),
        value: (s: RecapState) => ({ value: String(s.totals.rides), unit: '' }),
      },
      { label: t('film.recap.distance'), value: (s: RecapState) => dist(s.totals.distance) },
      {
        label: t('film.recap.gain'),
        value: (s: RecapState) => formatFilmElevation(s.totals.gain, f),
      },
      { label: t('film.recap.time'), value: (s: RecapState) => hours(s.totals.timerS) },
    ],
    summary: [
      { label: t('film.recap.rides'), value: String(tot.rides), unit: '' },
      { label: t('film.recap.distance'), ...dist(tot.distance) },
      { label: t('film.recap.gain'), ...formatFilmElevation(tot.gain, f) },
      { label: t('film.recap.time'), value: formatHmsDuration(tot.timerS), unit: '' },
      { label: t('film.recap.activeDays'), value: String(h.activeDays), unit: '' },
      {
        label: t('film.recap.average'),
        ...formatFilmDistance(tot.rides > 0 ? tot.distance / tot.rides : 0, f, 1),
      },
    ],
    highlights: highlightLines,
    photos: photos.value,
    fontFamily: fontFamily.value,
    accent: ACCENT,
    attribution: getBasemapPreset(basemap.value).attribution.replace(/&copy;/g, '©'),
    brand: config.value.branding.appName,
  }
})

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
  })
  recapMap = instance
  try {
    await instance.init(sortedRides.value)
    if (recapMap !== instance) return
    const list = sortedRides.value
    const home = homeRides(list)
    const away = new Map<number, FilmCamera>()
    list.forEach((r, i) => {
      if (!home.has(i)) away.set(i, instance.cameraFor([r]))
    })
    plan.value = { home: instance.cameraFor(list.filter((_, i) => home.has(i))), away }
    mapReady.value = true
    renderPreview()
  } catch {
    if (recapMap === instance) toasts.error(t('film.mapError'))
  }
}
watch([size, basemap, sortedRides], () => void setupMap(), { flush: 'post' })

function hudState(tt: number) {
  const s = script.value
  const recap = recapStateAt(s, tt)
  const outroStart = s.durationS - s.outroS
  const dashboardAlpha = Math.min(
    1,
    Math.max(0, (tt - (s.introS - 0.5)) / 0.5),
    1 - Math.min(1, Math.max(0, (tt - outroStart) / 0.5)),
  )
  const introAlpha = 1 - Math.min(1, Math.max(0, (tt - (s.introS - 0.6)) / 0.6))
  const monthStart = [...s.months].reverse().find((m) => tt >= m.t)
  const sinceMonth = monthStart ? tt - monthStart.t : Infinity
  const monthAlpha = sinceMonth < 1.2 ? Math.min(sinceMonth / 0.25, (1.2 - sinceMonth) / 0.4, 1) : 0
  let head = null
  let activeLabel = null
  if (recap.active) {
    const ride = s.slots[recap.active.index]!.ride
    const p =
      ride.points[
        Math.min(
          ride.points.length - 1,
          Math.floor(recap.active.progress * (ride.points.length - 1)),
        )
      ]!
    head = recapMap?.project(p[0], p[1]) ?? null
    activeLabel = `${ride.day} · ${ride.name}`
  } else if (recap.done > 0) {
    const ride = s.slots[recap.done - 1]!.ride
    activeLabel = `${ride.day} · ${ride.name}`
  }
  return {
    recap,
    hud: {
      t: tt,
      recap,
      dashboardAlpha,
      introAlpha,
      outro:
        tt >= outroStart + 0.3
          ? { alpha: Math.min(1, (tt - outroStart - 0.3) / 0.5), localT: tt - outroStart - 0.3 }
          : null,
      monthCard:
        monthStart && monthAlpha > 0 && tt >= s.introS
          ? { label: monthNames.value[monthStart.month] ?? '', alpha: monthAlpha }
          : null,
      activeLabel,
      head,
    },
  }
}

function drawFrame(tt: number, ctx: CanvasRenderingContext2D): void {
  if (!recapMap || !plan.value) return
  const s = script.value
  recapMap.setFrame(recapCameraAt(plan.value, s, tt), recapStateAt(s, tt))
  // The head is projected after the camera moved, so it sits on this frame's map.
  drawRecapHud(ctx, size.value.width, size.value.height, content.value, hudState(tt).hud)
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
const musicInput = ref<HTMLInputElement | null>(null)
async function onMusicFile(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  pause()
  await music.load(file)
  if (music.error.value) toasts.error(t('film.music.error'))
  ;(event.target as HTMLInputElement).value = ''
}

// --- Export ---
const exporting = ref(false)
const exportProgress = ref(0)
let exportAbort: AbortController | null = null
async function startExport(): Promise<void> {
  if (!recapMap || !mapReady.value || exporting.value) return
  pause()
  exporting.value = true
  exportProgress.value = 0
  exportAbort = new AbortController()
  await document.fonts.ready
  const map = recapMap
  const { width, height } = size.value
  try {
    const result = await exportFilm({
      width,
      height,
      fps: FPS,
      frameCount: script.value.frameCount,
      signal: exportAbort.signal,
      audio: music.mixed.value,
      onProgress: (done, total) => (exportProgress.value = done / total),
      drawFrame: async (index, ctx) => {
        const tt = index / FPS
        const s = script.value
        map.setFrame(recapCameraAt(plan.value!, s, tt), recapStateAt(s, tt))
        const complete = await map.waitForTiles()
        if (map.canvas) ctx.drawImage(map.canvas, 0, 0, width, height)
        drawRecapHud(ctx, width, height, content.value, hudState(tt).hud)
        return complete
      },
    })
    const url = URL.createObjectURL(result.blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `velotrace-recap-${year.value}-${aspect.value}-${durationS.value}s.mp4`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    if (result.incompleteFrames > 0)
      toasts.warning(t('film.export.incomplete', { n: result.incompleteFrames }))
    else toasts.success(t('film.export.done'))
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
  fontFamily.value =
    getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() ||
    'sans-serif'
  resizeObserver = new ResizeObserver(updateStageScale)
  if (stage.value) resizeObserver.observe(stage.value)
  await document.fonts.ready
  await setupMap()
})
onBeforeUnmount(() => {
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
        <Button as-child variant="ghost" size="sm" class="self-start">
          <RouterLink :to="{ name: 'summary', query: { viewType: 'year', year: String(year) } }">
            <ArrowLeft class="size-4" />
            {{ t('film.recap.back') }}
          </RouterLink>
        </Button>
        <h1 class="text-page-title">{{ t('film.recap.title') }}</h1>
        <p class="text-body">{{ t('film.recap.pageSubtitle') }}</p>
      </div>
      <div class="flex items-center gap-2">
        <Button v-if="exporting" variant="outline" @click="exportAbort?.abort()">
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

    <div class="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
      <div class="flex flex-col gap-2">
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
                    ? t('film.recap.empty', { year })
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
          <Label>{{ t('film.recap.year') }}</Label>
          <div class="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              :disabled="exporting"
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
          <p class="text-hint">
            {{ t('film.recap.count', { n: sortedRides.length }) }}
            <template v-if="heatmap?.truncated"> · {{ t('film.recap.truncated') }}</template>
          </p>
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
              {{ music.fileName.value ? t('film.music.change') : t('film.music.pick') }}
            </Button>
            <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{
              music.fileName.value
            }}</span>
          </div>
          <p class="text-hint">{{ t('film.music.hint') }}</p>
          <input
            ref="musicInput"
            type="file"
            accept="audio/*"
            class="hidden"
            @change="onMusicFile"
          />
        </div>
      </Card>
    </div>
  </section>
</template>
