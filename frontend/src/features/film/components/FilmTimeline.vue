<script setup lang="ts">
import { Minus, Plus, StepBack, StepForward } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import type { FilmEvent } from '../utils/filmEvents'
import type { FilmCard, FilmScript } from '../utils/filmScript'
import { clampHold, clampShift } from '../utils/filmEdits'
import { HOLD_RANGE_S } from '../utils/filmStyle'

/**
 * The film's timeline: segments on the upper track (holds can be stretched from their right edge),
 * highlight and place cards on the lower track (highlight cards can be dragged), music beats as
 * ticks, and a playhead. Clicking anywhere seeks; clicking a block also selects it.
 */
const props = defineProps<{
  script: FilmScript
  currentT: number
  selectedId: string | null
  events: ReadonlyMap<string, FilmEvent>
  shifts: Readonly<Record<string, number>>
  beats: readonly number[]
  disabled?: boolean
}>()

const emit = defineEmits<{
  seek: [t: number]
  select: [id: string | null]
  resizeHold: [id: string, seconds: number]
  shiftCard: [id: string, seconds: number]
}>()

const { t } = useI18n()
const root = ref<HTMLElement | null>(null)

const viewport = ref<HTMLElement | null>(null)
const zoom = ref(1)
function followPlayhead(center: boolean) {
  const el = viewport.value
  if (!el || zoom.value === 1 || drag || !el.clientWidth) return
  const x = (props.currentT / props.script.durationS) * el.scrollWidth
  if (center || x < el.scrollLeft || x > el.scrollLeft + el.clientWidth)
    el.scrollLeft = x - el.clientWidth / 2
}
watch(
  viewport,
  (el, _, onCleanup) => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => followPlayhead(true))
    observer.observe(el)
    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)
watch(
  [zoom, () => props.script.durationS, () => props.currentT],
  ([factor, duration], [previous, priorDuration]) =>
    followPlayhead(factor !== previous || duration !== priorDuration),
  { flush: 'post' },
)

const pct = (seconds: number) => `${(seconds / props.script.durationS) * 100}%`

const ticks = computed(() => {
  const d = props.script.durationS
  const span = d / zoom.value
  // At most six intervals even on a narrow screen. Each step divides all supported lengths.
  const step = [0.25, 0.5, 1, 1.5, 3, 5, 10].find((s) => s >= span / 6) ?? 10
  return Array.from({ length: Math.floor(d / step) + 1 }, (_, i) => i * step)
})

const holdSegments = computed(() =>
  props.script.segments.flatMap((s) => (s.kind === 'hold' || s.kind === 'clip' ? [s] : [])),
)
const otherSegments = computed(() =>
  props.script.segments.filter((s) => s.kind !== 'hold' && s.kind !== 'clip'),
)
const cardBlocks = computed(() =>
  props.script.cards.filter(
    (c) => !['intro', 'outro', 'photo', 'summit', 'clip', 'place'].includes(c.kind),
  ),
)
const shortcuts = computed(() =>
  props.script.cards
    .filter((c) => c.kind !== 'intro' && c.kind !== 'outro')
    .sort((a, b) => a.t0 - b.t0),
)
const placeBlocks = computed(() => props.script.cards.filter((c) => c.kind === 'place'))

function label(id: string, card?: FilmCard): string {
  if (card?.kind === 'place') return card.label ?? ''
  const e = props.events.get(id)
  return e ? t(`film.events.kind.${e.kind}`) : ''
}

const SEGMENT_CLASS: Record<string, string> = {
  intro: 'bg-muted-foreground/35',
  ride: 'bg-primary/60',
  outro: 'bg-muted-foreground/35',
}

type Drag = {
  kind: 'hold' | 'card'
  id: string
  pointerId: number
  x0: number
  base: number
  moved: boolean
}
let drag: Drag | null = null
let dragged = false
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      drag = null
      dragged = false
    }
  },
)

function secondsPerPixel(): number {
  const w = root.value?.clientWidth ?? 1
  return props.script.durationS / w
}

function seekAt(event: MouseEvent): void {
  if (props.disabled || drag) return
  const box = root.value?.getBoundingClientRect()
  if (!box) return
  const f = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
  emit('seek', f * props.script.durationS)
}

function startHold(event: PointerEvent, id: string, length: number): void {
  if (props.disabled || drag || event.button !== 0) return
  event.stopPropagation()
  dragged = false
  drag = {
    kind: 'hold',
    id,
    pointerId: event.pointerId,
    x0: event.clientX,
    base: length,
    moved: false,
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  emit('select', id)
}

function startCard(event: PointerEvent, card: FilmCard): void {
  if (props.disabled || drag || event.button !== 0) return
  event.stopPropagation()
  dragged = false
  drag = {
    kind: 'card',
    pointerId: event.pointerId,
    id: card.id,
    x0: event.clientX,
    base: props.shifts[card.id] ?? 0,
    moved: false,
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  emit('select', card.id)
}

function onMove(event: PointerEvent): void {
  if (props.disabled || !drag || event.pointerId !== drag.pointerId) return
  const dx = event.clientX - drag.x0
  if (Math.abs(dx) < 3 && !drag.moved) return
  drag.moved = true
  const dt = dx * secondsPerPixel()
  const round = (x: number) => Math.round(x * 10) / 10
  if (drag.kind === 'hold') emit('resizeHold', drag.id, round(clampHold(drag.base + dt)))
  else emit('shiftCard', drag.id, round(clampShift(drag.base + dt)))
}

function resizeWithKey(event: KeyboardEvent, id: string, duration: number): void {
  if (props.disabled || event.altKey || event.ctrlKey || event.metaKey) return
  let seconds: number
  switch (event.key) {
    case 'ArrowLeft':
      seconds = (Math.round(duration * 10) - 1) / 10
      break
    case 'ArrowRight':
      seconds = (Math.round(duration * 10) + 1) / 10
      break
    case 'Home':
      seconds = HOLD_RANGE_S[0]
      break
    case 'End':
      seconds = HOLD_RANGE_S[1]
      break
    default:
      return
  }
  event.preventDefault()
  emit('select', id)
  emit('resizeHold', id, clampHold(seconds))
}

function onUp(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return
  dragged = event.type === 'pointerup' && drag.moved
  drag = null
}

/** Selects a pause or clip and shows it fully faded in (1 s in, or its middle if shorter). */
function selectBlock(event: MouseEvent, id: string, t0: number, t1: number): void {
  if (props.disabled) return
  if (dragged && event.detail > 0) {
    dragged = false
    return
  }
  // The full overview can compress a one-second card to a few pixels. Open enough
  // room to drag a selected card without changing an existing finer zoom.
  const width = viewport.value?.clientWidth
  if (width && t1 > t0) {
    const scale = (96 * props.script.durationS) / ((t1 - t0) * width)
    zoom.value = Math.min(16, Math.max(zoom.value, 2 ** Math.ceil(Math.log2(scale))))
  }
  emit('select', id)
  emit('seek', t0 + Math.min(1, (t1 - t0) / 2))
}
</script>

<template>
  <div class="flex items-center justify-between gap-1">
    <Button
      variant="ghost"
      size="icon"
      class="max-lg:size-12"
      :aria-label="t('film.timeline.previous')"
      :disabled="disabled || currentT <= 0"
      @click="emit('seek', Math.max(0, currentT - 1 / script.fps))"
      ><StepBack
    /></Button>
    <input
      type="range"
      class="min-w-0 flex-1 accent-primary max-lg:h-12"
      :aria-label="t('film.timeline.seek')"
      :min="0"
      :max="script.durationS"
      :step="1 / script.fps"
      :value="currentT"
      :disabled="disabled"
      @input="emit('seek', Number(($event.target as HTMLInputElement).value))"
    />
    <Button
      variant="ghost"
      size="icon"
      class="max-lg:size-12"
      :aria-label="t('film.timeline.next')"
      :disabled="disabled || currentT >= script.durationS"
      @click="emit('seek', Math.min(script.durationS, currentT + 1 / script.fps))"
      ><StepForward
    /></Button>
    <Button
      variant="ghost"
      size="icon"
      class="max-lg:size-12"
      :aria-label="t('film.timeline.zoomOut')"
      :disabled="disabled || zoom === 1"
      @click="zoom /= 2"
      ><Minus
    /></Button>
    <span class="text-caption tabular-nums">{{ zoom }}×</span>
    <Button
      variant="ghost"
      size="icon"
      class="max-lg:size-12"
      :aria-label="t('film.timeline.zoomIn')"
      :disabled="disabled || zoom === 16"
      @click="zoom *= 2"
      ><Plus
    /></Button>
  </div>
  <div ref="viewport" class="min-w-0 shrink-0 overflow-x-auto">
    <div
      ref="root"
      class="relative select-none"
      :style="{ width: zoom * 100 + '%' }"
      :class="disabled ? 'opacity-60' : 'cursor-pointer'"
      @click="seekAt"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @lostpointercapture="onUp"
    >
      <!-- Ruler -->
      <div class="relative h-5 text-caption tabular-nums text-muted-foreground">
        <span
          v-for="tick in ticks"
          :key="tick"
          class="absolute"
          :style="{
            left: pct(tick),
            transform:
              tick === 0
                ? ''
                : tick === script.durationS
                  ? 'translateX(-100%)'
                  : 'translateX(-50%)',
          }"
          >{{ tick }}</span
        >
      </div>

      <!-- Segments; holds stretch from their right edge -->
      <div class="relative h-12 lg:h-9 overflow-hidden rounded-md bg-muted">
        <div
          v-for="(seg, i) in otherSegments"
          :key="`seg-${i}`"
          class="absolute inset-y-0"
          :class="SEGMENT_CLASS[seg.kind]"
          :style="{ left: pct(seg.t0), width: pct(seg.t1 - seg.t0) }"
        />
        <button
          type="button"
          :disabled="disabled"
          v-for="seg in holdSegments"
          :key="seg.eventId"
          class="absolute inset-y-0 flex items-center overflow-hidden rounded-sm border px-1 text-caption font-medium"
          :class="[
            seg.kind === 'clip'
              ? 'bg-info text-primary-foreground'
              : 'bg-effort text-primary-foreground',
            selectedId === seg.eventId ? 'border-foreground' : 'border-transparent',
          ]"
          :style="{ left: pct(seg.t0), width: pct(seg.t1 - seg.t0) }"
          :title="t('film.timeline.holdHint')"
          aria-keyshortcuts="ArrowLeft ArrowRight Home End"
          :aria-pressed="selectedId === seg.eventId"
          @keydown="resizeWithKey($event, seg.eventId, seg.t1 - seg.t0)"
          @click.stop="selectBlock($event, seg.eventId, seg.t0, seg.t1)"
        >
          <span class="truncate">{{ label(seg.eventId) }}</span>
          <span
            class="absolute inset-y-0 right-0 w-4 max-w-1/3 touch-none cursor-ew-resize bg-black/25"
            @pointerdown="startHold($event, seg.eventId, seg.t1 - seg.t0)"
          />
        </button>
      </div>

      <!-- Highlight cards (draggable) and music beats -->
      <div class="relative mt-1 h-12 lg:h-9 overflow-hidden rounded-md bg-muted/60">
        <div
          v-for="(beat, i) in beats"
          :key="`beat-${i}`"
          class="absolute inset-y-0 w-px bg-foreground/15"
          :style="{ left: pct(beat) }"
        />
        <button
          type="button"
          :disabled="disabled"
          v-for="card in cardBlocks"
          :key="card.id"
          class="absolute inset-y-0.5 flex touch-pan-y cursor-grab items-center overflow-hidden rounded-sm border bg-info px-1 text-caption font-medium text-white active:cursor-grabbing"
          :class="selectedId === card.id ? 'border-foreground' : 'border-transparent'"
          :style="{ left: pct(card.t0), width: pct(card.t1 - card.t0) }"
          :title="t('film.timeline.cardHint')"
          @pointerdown="startCard($event, card)"
          @click.stop="selectBlock($event, card.id, card.t0, card.t1)"
        >
          <span class="truncate">{{ label(card.id, card) }}</span>
        </button>
      </div>

      <!-- Place cards -->
      <div
        v-if="placeBlocks.length > 0"
        class="relative mt-1 h-12 lg:h-9 overflow-hidden rounded-md bg-muted/40"
      >
        <button
          type="button"
          :disabled="disabled"
          v-for="card in placeBlocks"
          :key="card.id"
          class="absolute inset-y-0.5 flex items-center overflow-hidden rounded-sm border bg-brand px-1 text-caption font-medium text-white"
          :class="selectedId === card.id ? 'border-foreground' : 'border-transparent'"
          :style="{ left: pct(card.t0), width: pct(card.t1 - card.t0) }"
          :title="card.label"
          @click.stop="selectBlock($event, card.id, card.t0, card.t1)"
        >
          <span class="truncate">{{ card.label }}</span>
        </button>
      </div>

      <!-- Playhead -->
      <div
        class="pointer-events-none absolute bottom-0 top-5 w-0.5 bg-foreground"
        :style="{ left: pct(currentT) }"
      />
    </div>
  </div>
  <div v-if="shortcuts.length" class="mt-1 flex gap-1 overflow-x-auto lg:hidden">
    <Button
      v-for="card in shortcuts"
      :key="card.id"
      size="sm"
      class="h-12 flex-col gap-0 px-3 text-xs"
      :variant="selectedId === card.id ? 'secondary' : 'outline'"
      :aria-pressed="selectedId === card.id"
      :disabled="disabled"
      @click="selectBlock($event, card.id, card.t0, card.t1)"
    >
      {{ label(card.id, card) }}
      <span class="text-caption tabular-nums">{{
        t('film.seconds', { n: card.t0.toFixed(1) })
      }}</span>
    </Button>
  </div>
</template>
