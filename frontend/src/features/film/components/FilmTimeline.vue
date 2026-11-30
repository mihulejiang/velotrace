<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import type { FilmEvent } from '../utils/filmEvents'
import type { FilmCard, FilmScript } from '../utils/filmScript'
import { clampHold, clampShift } from '../utils/filmEdits'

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

const pct = (seconds: number) => `${(seconds / props.script.durationS) * 100}%`

const ticks = computed(() => {
  const d = props.script.durationS
  const step = d <= 15 ? 1 : d <= 30 ? 2 : 5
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

type Drag =
  | { kind: 'hold'; id: string; x0: number; base: number; moved: boolean }
  | { kind: 'card'; id: string; x0: number; base: number; moved: boolean; t0: number }
let drag: Drag | null = null

function secondsPerPixel(): number {
  const w = root.value?.clientWidth ?? 1
  return props.script.durationS / w
}

function seekAt(event: PointerEvent): void {
  if (props.disabled || drag) return
  const box = root.value?.getBoundingClientRect()
  if (!box) return
  const f = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
  emit('seek', f * props.script.durationS)
}

function startHold(event: PointerEvent, id: string, length: number): void {
  if (props.disabled) return
  event.stopPropagation()
  drag = { kind: 'hold', id, x0: event.clientX, base: length, moved: false }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  emit('select', id)
}

function startCard(event: PointerEvent, card: FilmCard): void {
  if (props.disabled) return
  event.stopPropagation()
  if (card.kind === 'place') {
    emit('select', card.id)
    emit('seek', card.t0)
    return
  }
  drag = {
    kind: 'card',
    id: card.id,
    x0: event.clientX,
    base: props.shifts[card.id] ?? 0,
    moved: false,
    t0: card.t0,
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  emit('select', card.id)
}

function onMove(event: PointerEvent): void {
  if (!drag) return
  const dx = event.clientX - drag.x0
  if (Math.abs(dx) < 3 && !drag.moved) return
  drag.moved = true
  const dt = dx * secondsPerPixel()
  const round = (x: number) => Math.round(x * 10) / 10
  if (drag.kind === 'hold') emit('resizeHold', drag.id, round(clampHold(drag.base + dt)))
  else emit('shiftCard', drag.id, round(clampShift(drag.base + dt)))
}

function onUp(): void {
  if (drag && !drag.moved && drag.kind === 'card') emit('seek', drag.t0)
  drag = null
}

/** Selects a pause or clip and shows it fully faded in (1 s in, or its middle if shorter). */
function selectHold(id: string, t0: number, t1: number): void {
  if (props.disabled) return
  emit('select', id)
  emit('seek', t0 + Math.min(1, (t1 - t0) / 2))
}
</script>

<template>
  <div
    ref="root"
    class="relative select-none touch-none"
    :class="disabled ? 'opacity-60' : 'cursor-pointer'"
    @pointerdown="seekAt"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  >
    <!-- Ruler -->
    <div class="relative h-4 text-[10px] tabular-nums text-muted-foreground">
      <span
        v-for="tick in ticks"
        :key="tick"
        class="absolute -translate-x-1/2"
        :style="{ left: pct(tick) }"
        >{{ tick }}</span
      >
    </div>

    <!-- Segments; holds stretch from their right edge -->
    <div class="relative h-7 overflow-hidden rounded-md bg-muted">
      <div
        v-for="(seg, i) in otherSegments"
        :key="`seg-${i}`"
        class="absolute inset-y-0"
        :class="SEGMENT_CLASS[seg.kind]"
        :style="{ left: pct(seg.t0), width: pct(seg.t1 - seg.t0) }"
      />
      <div
        v-for="seg in holdSegments"
        :key="seg.eventId"
        class="absolute inset-y-0 flex items-center overflow-hidden rounded-sm border px-1 text-[10px] font-medium"
        :class="[
          seg.kind === 'clip' ? 'bg-violet-500/85 text-white' : 'bg-amber-500/85 text-black',
          selectedId === seg.eventId ? 'border-foreground' : 'border-transparent',
        ]"
        :style="{ left: pct(seg.t0), width: pct(seg.t1 - seg.t0) }"
        :title="t('film.timeline.holdHint')"
        @pointerdown.stop="selectHold(seg.eventId, seg.t0, seg.t1)"
      >
        <span class="truncate">{{ label(seg.eventId) }}</span>
        <span
          class="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-black/25"
          @pointerdown="startHold($event, seg.eventId, seg.t1 - seg.t0)"
        />
      </div>
    </div>

    <!-- Highlight cards (draggable) and music beats -->
    <div class="relative mt-1 h-6 overflow-hidden rounded-md bg-muted/60">
      <div
        v-for="(beat, i) in beats"
        :key="`beat-${i}`"
        class="absolute inset-y-0 w-px bg-foreground/15"
        :style="{ left: pct(beat) }"
      />
      <div
        v-for="card in cardBlocks"
        :key="card.id"
        class="absolute inset-y-0.5 flex cursor-grab items-center overflow-hidden rounded-sm border bg-sky-500/80 px-1 text-[10px] font-medium text-white active:cursor-grabbing"
        :class="selectedId === card.id ? 'border-foreground' : 'border-transparent'"
        :style="{ left: pct(card.t0), width: pct(card.t1 - card.t0) }"
        :title="t('film.timeline.cardHint')"
        @pointerdown="startCard($event, card)"
      >
        <span class="truncate">{{ label(card.id, card) }}</span>
      </div>
    </div>

    <!-- Place cards -->
    <div
      v-if="placeBlocks.length > 0"
      class="relative mt-1 h-5 overflow-hidden rounded-md bg-muted/40"
    >
      <div
        v-for="card in placeBlocks"
        :key="card.id"
        class="absolute inset-y-0.5 flex items-center overflow-hidden rounded-sm border bg-teal-500/70 px-1 text-[10px] font-medium text-white"
        :class="selectedId === card.id ? 'border-foreground' : 'border-transparent'"
        :style="{ left: pct(card.t0), width: pct(card.t1 - card.t0) }"
        :title="card.label"
        @pointerdown="startCard($event, card)"
      >
        <span class="truncate">{{ card.label }}</span>
      </div>
    </div>

    <!-- Playhead -->
    <div
      class="pointer-events-none absolute bottom-0 top-4 w-0.5 bg-foreground"
      :style="{ left: pct(currentT) }"
    />
  </div>
</template>
