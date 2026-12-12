<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pause, Play, X } from '@lucide/vue'

import { formatZonedDateTime } from '@/utils/datetime'
import type { HeatmapTrack } from '../types'
import { rideDate } from '../utils/mapSelection'
import { bucketRideTimes } from '../utils/timelineBuckets'

const props = defineProps<{
  /** Oldest first, in the same order as the replay renderer. */
  rides: readonly {
    time: number
    ride: Pick<HeatmapTrack, 'startTime' | 'timezone' | 'distance'>
  }[]
  index: number | null
  playing: boolean
  label: string
  compact?: boolean
}>()

const emit = defineEmits<{
  'update:index': [value: number | null]
  seek: [value: number]
  toggle: []
}>()

const { t, locale } = useI18n()
const slider = ref<HTMLInputElement>()
const current = computed(() => props.index ?? props.rides.length - 1)
const date = computed(() => {
  const ride = props.rides[current.value]?.ride
  if (!ride) return ''
  return props.compact
    ? formatZonedDateTime(ride.startTime, ride.timezone, locale.value, { dateStyle: 'short' })
    : rideDate(ride, locale.value)
})

// Each equal interval is a ride, including rides on the same day. Combine
// adjacent intervals on long histories to bound the number of DOM nodes.
const bars = computed(() => {
  const count = Math.min(120, props.rides.length)
  const lengths = Array<number>(count).fill(0)
  props.rides.forEach(({ ride }, i) => {
    const bin = Math.floor((i * count) / props.rides.length)
    lengths[bin] = Math.max(lengths[bin]!, ride.distance)
  })
  const max = Math.max(1, ...lengths)
  return lengths.map((m) => 14 + 86 * Math.sqrt(m / max))
})

const unit = computed(() => bucketRideTimes(props.rides.map((r) => r.time)).unit)
function edgeLabel(i: number) {
  const ride = props.rides[i]?.ride
  return ride
    ? formatZonedDateTime(
        ride.startTime,
        ride.timezone,
        locale.value,
        unit.value === 'week'
          ? { month: 'numeric', day: 'numeric' }
          : { year: '2-digit', month: 'numeric' },
      )
    : ''
}
const firstLabel = computed(() => edgeLabel(0))
const lastLabel = computed(() => edgeLabel(props.rides.length - 1))

// Only the slider and the clip move per frame. The bars and text stay mounted.
function setPosition(value: number) {
  if (!slider.value) return
  slider.value.valueAsNumber = value
  slider.value.parentElement?.style.setProperty(
    '--progress',
    (100 * value) / props.rides.length + '%',
  )
}
defineExpose({ setPosition })

function onKey(event: KeyboardEvent) {
  const last = props.rides.length - 1
  let target: number
  switch (event.key) {
    case 'Home':
      target = 0
      break
    case 'End':
      target = last
      break
    case 'ArrowLeft':
    case 'ArrowDown':
      target = current.value - 1
      break
    case 'ArrowRight':
    case 'ArrowUp':
      target = current.value + 1
      break
    default:
      return
  }
  event.preventDefault()
  emit('update:index', target >= last ? null : Math.max(0, target))
}
</script>

<template>
  <div class="flex min-w-0 items-center gap-3">
    <button
      type="button"
      class="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition hover:brightness-105 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 lg:size-9"
      :aria-label="
        playing ? t('activities.heatmap.replay.pause') : t('activities.heatmap.replay.play')
      "
      @click="emit('toggle')"
    >
      <Pause v-if="playing" class="size-4 fill-current" aria-hidden="true" />
      <Play v-else class="size-4 translate-x-px fill-current" aria-hidden="true" />
    </button>

    <div class="flex min-w-0 flex-1 flex-col gap-1 lg:flex-row lg:items-center lg:gap-3">
      <div
        class="flex items-center justify-between gap-1 tabular-nums lg:relative lg:w-36 lg:flex-col lg:items-start lg:gap-0 lg:pe-7"
      >
        <span
          class="max-w-full truncate font-medium max-lg:font-normal"
          :class="compact ? 'text-hint' : 'text-meta'"
          >{{ date }}</span
        >
        <span class="text-micro whitespace-nowrap text-muted-foreground"
          >{{ current + 1 }} / {{ rides.length }}</span
        >
        <button
          v-if="index !== null"
          class="inline-flex size-7 shrink-0 items-center justify-center rounded-input text-muted-foreground hover:bg-muted hover:text-foreground max-lg:-my-1 lg:absolute lg:end-0 lg:top-1"
          :aria-label="t('activities.heatmap.showAll')"
          :title="t('activities.heatmap.showAll')"
          type="button"
          @click="emit('update:index', null)"
        >
          <X class="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <div class="relative flex h-9 min-w-0 items-end lg:flex-1">
        <div
          v-if="rides.length > 1"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 top-1 bottom-2 flex items-end justify-between"
        >
          <span
            v-for="(height, i) in bars"
            :key="i"
            class="max-w-2 min-w-0 rounded-t-sm bg-foreground/15"
            :style="{ height: height + '%', width: 76 / bars.length + '%' }"
          />
          <div class="played-bars absolute inset-0 flex items-end justify-between">
            <span
              v-for="(height, i) in bars"
              :key="i"
              class="max-w-2 min-w-0 rounded-t-sm bg-primary/60"
              :style="{ height: height + '%', width: 76 / bars.length + '%' }"
            />
          </div>
        </div>
        <div
          class="pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-muted-foreground/30"
          :class="rides.length > 1 ? 'bottom-1' : 'top-1/2'"
        >
          <div class="played-track relative h-full rounded-full bg-primary">
            <span
              class="absolute end-0 top-1/2 size-2.5 translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary ring-1 ring-primary/60"
            />
          </div>
        </div>
        <input
          ref="slider"
          type="range"
          role="slider"
          min="0"
          :max="rides.length"
          step="any"
          class="absolute inset-0 size-full cursor-pointer touch-none appearance-none opacity-0"
          :aria-label="t('activities.heatmap.replay.scrub')"
          :aria-valuetext="label"
          @keydown="onKey"
          @input="emit('seek', ($event.target as HTMLInputElement).valueAsNumber)"
        />
      </div>
      <div
        v-if="rides.length > 1"
        class="flex justify-between text-micro text-muted-foreground tabular-nums lg:hidden"
        aria-hidden="true"
      >
        <span>{{ firstLabel }}</span><span>{{ lastLabel }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
@reference "../../../assets/main.css";
.played-bars {
  clip-path: inset(0 calc(100% - var(--progress, 100%)) 0 0);
}
.played-track {
  width: var(--progress, 100%);
}
/* Match the native hit track to the full width of the painted timeline. */
input::-webkit-slider-thumb {
  appearance: none;
  width: 1px;
}
input::-moz-range-thumb {
  border: 0;
  width: 1px;
}
div:has(> input:focus-visible) {
  @apply rounded-input ring-2 ring-ring ring-offset-2 ring-offset-card;
}
</style>
