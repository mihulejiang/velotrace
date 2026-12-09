<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pause, Play } from '@lucide/vue'

import { bucketRideTimes, indexAtBucket } from '../utils/timelineBuckets'

/**
 * Phone timeline: one bar per month (per week for short ranges) sized by the rides in it.
 * Dragging across the bars replays the rides up to that point; bars light up as they are
 * reached, so the scrubber doubles as the riding calendar.
 */
const props = defineProps<{
  /** Ride start times (epoch ms), oldest first. */
  times: readonly number[]
  /** Replay position (index into `times`); `null` shows every ride. */
  index: number | null
  playing: boolean
  /** Readout under the bars, e.g. "Up to 2 Dec 2026 · 22 rides". */
  label: string
}>()

const emit = defineEmits<{
  'update:index': [value: number | null]
  toggle: []
}>()

const { t, locale } = useI18n()

const buckets = computed(() => bucketRideTimes(props.times))
const maxCount = computed(() => Math.max(1, ...buckets.value.list.map((b) => b.count)))

/** Rides shown so far: everything when the replay is idle. */
const cutoff = computed(() =>
  props.index === null ? Infinity : (props.times[props.index] ?? Infinity),
)

const edgeFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { year: '2-digit', month: 'numeric' }),
)
const firstLabel = computed(() => {
  const first = buckets.value.list[0]
  return first ? edgeFormat.value.format(first.start) : ''
})
const lastLabel = computed(() => {
  const last = buckets.value.list[buckets.value.list.length - 1]
  return last ? edgeFormat.value.format(last.start) : ''
})

const track = ref<HTMLElement | null>(null)
let dragging = false

function scrubTo(clientX: number): void {
  const el = track.value
  const count = buckets.value.list.length
  if (!el || count === 0) return
  const rect = el.getBoundingClientRect()
  const ratio = Math.min(0.9999, Math.max(0, (clientX - rect.left) / rect.width))
  const bucket = Math.floor(ratio * count)
  emit('update:index', indexAtBucket(props.times, buckets.value.list, bucket))
}

function onPointerDown(event: PointerEvent): void {
  dragging = true
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  scrubTo(event.clientX)
}
function onPointerMove(event: PointerEvent): void {
  if (dragging) scrubTo(event.clientX)
}
function onPointerEnd(): void {
  dragging = false
}
</script>

<template>
  <div class="flex items-center gap-3">
    <button
      type="button"
      class="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform active:scale-95"
      :aria-label="
        playing ? t('activities.heatmap.replay.pause') : t('activities.heatmap.replay.play')
      "
      @click="emit('toggle')"
    >
      <Pause v-if="playing" class="size-4" aria-hidden="true" />
      <Play v-else class="size-4 translate-x-px" aria-hidden="true" />
    </button>

    <div class="flex min-w-0 flex-1 flex-col gap-1.5">
      <p class="truncate text-meta text-foreground tabular-nums" aria-hidden="true">{{ label }}</p>
      <div
        ref="track"
        class="flex h-9 touch-none items-end justify-between gap-[3px]"
        role="slider"
        :aria-label="t('activities.heatmap.replay.scrub')"
        :aria-valuemin="0"
        :aria-valuemax="times.length"
        :aria-valuenow="index === null ? times.length : index + 1"
        :aria-valuetext="label"
        tabindex="0"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerEnd"
        @pointercancel="onPointerEnd"
      >
        <span
          v-for="(bucket, i) in buckets.list"
          :key="i"
          class="max-w-2 min-w-0 flex-1 rounded-full transition-colors duration-150"
          :class="
            bucket.count === 0
              ? 'h-1 bg-foreground/10'
              : bucket.start <= cutoff
                ? 'bg-primary'
                : 'bg-foreground/15'
          "
          :style="
            bucket.count > 0
              ? { height: `${Math.max(18, (bucket.count / maxCount) * 100)}%` }
              : undefined
          "
        />
      </div>
      <div
        class="flex justify-between gap-2 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums"
        aria-hidden="true"
      >
        <span>{{ firstLabel }}</span>
        <span>{{ lastLabel }}</span>
      </div>
    </div>
  </div>
</template>
