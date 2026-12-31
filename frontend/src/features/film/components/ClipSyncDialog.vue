<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Minus, Plus, Repeat, Pause } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { formatHmsDuration } from '@/features/activities/utils/format'
import { cameraOffset, type AlignedClip } from '../utils/filmClips'
import { downsampleMiniRoute } from '../utils/filmContent'
import { sampleAtDistance, sampleAtRideTime } from '../utils/filmTrack'
import { formatFilmDistance, formatFilmSpeed, type FilmUnits } from '../utils/filmHud'
import { TELEMETRY_SYMBOLS } from '../utils/filmHudDrawing'

const props = defineProps<{
  file: File
  clip: AlignedClip
  startMs: number
  track: AlignedTrackPoint[]
  units: FilmUnits
}>()
const emit = defineEmits<{ close: []; apply: [seconds: number] }>()
const { t } = useI18n()
const player = ref<HTMLVideoElement | null>(null)
const url = URL.createObjectURL(props.file)
const loaded = ref(false)
const failed = ref(false)
const looping = ref(false)
const current = ref(0)
const duration = props.track.at(-1)?.timeS ?? 0
const lastFrame = Math.max(0, props.clip.source.durationS - 0.04)
const frame = ref(Math.min(lastFrame, Math.max(0, -props.clip.rideStartS)))
const ride = ref(Math.min(duration, Math.max(0, props.clip.rideStartS + frame.value)))
const offset = computed(() =>
  cameraOffset(props.clip.source, props.startMs, frame.value, ride.value),
)
const route = computed(() => downsampleMiniRoute(props.track, 1000))
const path = computed(() => {
  const r = route.value
  if (!r) return ''
  const breaks = new Set(r.breaks)
  return r.x
    .map((x, i) => (!i || breaks.has(i) ? 'M' : 'L') + x * 100 + ' ' + r.y[i]! * 100)
    .join(' ')
})
const liveTime = computed(() =>
  looping.value ? ride.value + current.value - frame.value : ride.value,
)
const live = computed(() => {
  if (liveTime.value < 0 || liveTime.value > duration) return null
  const sample = sampleAtRideTime(props.track, liveTime.value)
  if (!sample) return null
  const distance = sample.distanceM
  const fmt = {
    units: props.units,
    unit: (key: keyof typeof TELEMETRY_SYMBOLS) => TELEMETRY_SYMBOLS[key],
  }
  const d = formatFilmDistance(distance, fmt, 2)
  const v = sample.speedKmh === null ? null : formatFilmSpeed(sample.speedKmh, fmt)
  const r = route.value
  let x = 0,
    y = 0
  if (r) {
    let i = 0
    while (i + 1 < r.d.length && r.d[i + 1]! <= distance) i++
    const j = r.breaks.includes(i + 1) ? i : Math.min(i + 1, r.d.length - 1)
    const f = (distance - r.d[i]!) / (r.d[j]! - r.d[i]! || 1)
    x = (r.x[i]! + (r.x[j]! - r.x[i]!) * f) * 100
    y = (r.y[i]! + (r.y[j]! - r.y[i]!) * f) * 100
  }
  return {
    x,
    y,
    text: [
      formatHmsDuration(Math.round(liveTime.value)),
      d.value + ' ' + d.unit,
      v ? v.value + ' ' + v.unit : null,
    ]
      .filter(Boolean)
      .join(' · '),
  }
})

function onReady() {
  loaded.value = true
  setFrame(frame.value)
}
function stop() {
  looping.value = false
  player.value?.pause()
  if (player.value) player.value.currentTime = frame.value
}
function setFrame(seconds: number) {
  frame.value = Math.max(0, Math.min(lastFrame, seconds))
  stop()
}
function setRide(seconds: number) {
  ride.value = Math.max(0, Math.min(duration, seconds))
  stop()
}
function pickPoint(event: MouseEvent) {
  const r = route.value
  const svg = event.currentTarget as SVGSVGElement
  const transform = svg.getScreenCTM()
  if (!r || !transform) return
  const pt = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
  let best = Infinity
  let at: number | null = null
  const breaks = new Set(r.breaks)
  // Project the tap onto a visible leg, never across a gap in GPS reception.
  for (let i = 1; i < r.x.length; i++) {
    if (breaks.has(i)) continue
    const x = r.x[i - 1]!,
      y = r.y[i - 1]!,
      dx = r.x[i]! - x,
      dy = r.y[i]! - y
    const px = pt.x / 100 - x,
      py = pt.y / 100 - y
    const f = Math.min(1, Math.max(0, (px * dx + py * dy) / (dx * dx + dy * dy || 1)))
    const gap = Math.hypot(px - dx * f, py - dy * f)
    if (gap >= best) continue
    best = gap
    at = sampleAtDistance(props.track, r.d[i - 1]! + (r.d[i]! - r.d[i - 1]!) * f).timeS
  }
  if (at !== null) setRide(at)
}
async function startLoop() {
  const video = player.value
  if (!video) return
  video.currentTime = Math.max(0, frame.value - Math.min(ride.value, 2))
  current.value = video.currentTime
  looping.value = true
  try {
    await video.play()
  } catch {
    if (looping.value) {
      looping.value = false
      failed.value = true
    }
  }
}
function refresh() {
  const video = player.value
  if (!video || !looping.value) return
  current.value = video.currentTime
  if (current.value >= frame.value + Math.min(2, duration - ride.value) || video.ended)
    void startLoop()
}
function apply() {
  if (offset.value === null) return
  emit('apply', offset.value)
  emit('close')
}
onBeforeUnmount(() => {
  looping.value = false
  player.value?.pause()
  URL.revokeObjectURL(url)
})
</script>

<template>
  <Dialog
    :open="true"
    @update:open="
      (open) => {
        if (!open) emit('close')
      }
    "
  >
    <DialogContent
      class="max-h-[90dvh] max-w-xl overflow-auto"
      :close-label="t('film.timeline.close')"
    >
      <DialogHeader>
        <DialogTitle>{{ t('film.sync.title') }}</DialogTitle>
        <DialogDescription>{{ t('film.sync.hint') }}</DialogDescription>
      </DialogHeader>
      <div class="grid grid-cols-2 items-center gap-2">
        <video
          ref="player"
          class="aspect-square w-full rounded-input bg-muted object-contain"
          :src="url"
          playsinline
          muted
          preload="auto"
          :aria-label="t('film.sync.frame')"
          @loadeddata="onReady"
          @error="failed = true"
          @timeupdate="refresh"
          @ended="refresh"
        />
        <svg
          v-if="route"
          viewBox="-5 -5 110 110"
          class="aspect-square w-full cursor-crosshair rounded-input bg-muted text-primary"
          :aria-label="t('film.sync.ride')"
          role="img"
          @click="pickPoint"
        >
          <path
            :d="path"
            stroke="currentColor"
            fill="none"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <circle
            v-if="live"
            :cx="live.x"
            :cy="live.y"
            r="3.5"
            class="fill-foreground stroke-background"
            stroke-width="1"
          />
        </svg>
      </div>
      <p v-if="failed" class="text-body text-destructive" role="alert">
        {{ t('film.sync.failed') }}
      </p>
      <p v-else-if="!loaded" role="status" class="text-hint">{{ t('film.clips.reading') }}</p>
      <p v-else class="text-body text-center font-medium tabular-nums">{{ live?.text }}</p>
      <div v-for="row in ['frame', 'ride'] as const" :key="row">
        <label :for="'sync-' + row" class="text-body flex justify-between gap-2"
          >{{ t(`film.sync.${row}`) }}
          <span class="tabular-nums">{{
            t('film.seconds', { n: (row === 'frame' ? frame : ride).toFixed(1) })
          }}</span></label
        >
        <div class="flex items-center gap-2">
          <Button
            class="size-12"
            variant="ghost"
            size="icon"
            :aria-label="t('film.sync.earlier', { field: t(`film.sync.${row}`) })"
            :disabled="!loaded"
            @click="row === 'frame' ? setFrame(frame - 0.1) : setRide(ride - 0.1)"
            ><Minus
          /></Button>
          <input
            :id="'sync-' + row"
            type="range"
            class="h-12 min-w-0 flex-1 accent-primary"
            :disabled="!loaded"
            min="0"
            step="0.1"
            :max="row === 'frame' ? lastFrame : duration"
            :value="row === 'frame' ? frame : ride"
            @input="
              (row === 'frame' ? setFrame : setRide)(
                Number(($event.target as HTMLInputElement).value),
              )
            "
          />
          <Button
            class="size-12"
            variant="ghost"
            size="icon"
            :aria-label="t('film.sync.later', { field: t(`film.sync.${row}`) })"
            :disabled="!loaded"
            @click="row === 'frame' ? setFrame(frame + 0.1) : setRide(ride + 0.1)"
            ><Plus
          /></Button>
        </div>
      </div>
      <p role="status" class="text-hint">
        {{
          offset === null ? t('film.sync.invalid') : t('film.sync.result', { n: offset.toFixed(2) })
        }}
      </p>
      <DialogFooter>
        <Button
          variant="outline"
          class="min-h-12"
          :disabled="!loaded || failed || offset === null"
          @click="looping ? stop() : startLoop()"
          ><Pause v-if="looping" /><Repeat v-else />{{
            t(looping ? 'film.pause' : 'film.sync.loop')
          }}</Button
        >
        <Button class="min-h-12" :disabled="!loaded || failed || offset === null" @click="apply">{{
          t('film.sync.apply')
        }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
