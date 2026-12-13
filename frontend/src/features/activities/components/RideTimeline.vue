<script setup lang="ts">
import { computed } from 'vue'
import MapProgress from '@/components/map/MapProgress.vue'
import type { AlignedTrackPoint } from '../utils/trackTelemetry'

const props = defineProps<{
  points: readonly Pick<AlignedTrackPoint, 'elevationM'>[]
  progress: number
  label: string
  reading?: string
  photoIndices?: readonly number[]
}>()

const emit = defineEmits<{
  begin: [event: PointerEvent | KeyboardEvent]
  end: []
  input: [event: Event]
}>()

const last = computed(() => Math.max(1, props.points.length - 1))
const ticks = computed(() => [last.value / 4, last.value / 2, (3 * last.value) / 4])
const photos = computed(() =>
  [...new Set(props.photoIndices)].filter(
    (index) => Number.isInteger(index) && index >= 0 && index < props.points.length,
  ),
)

// Match the replay clock's sample indices. Empty intervals stay blank.
const bars = computed(() => {
  const count = Math.min(120, props.points.length)
  const peaks = Array<number>(count).fill(-Infinity)
  let low = Infinity
  let high = -Infinity
  props.points.forEach(({ elevationM }, index) => {
    if (elevationM === null || !Number.isFinite(elevationM)) return
    const bin = Math.floor((index * count) / props.points.length)
    peaks[bin] = Math.max(peaks[bin]!, elevationM)
    low = Math.min(low, elevationM)
    high = Math.max(high, elevationM)
  })
  if (low === Infinity) return []
  const span = high - low || 1
  return peaks.map((peak) => (peak === -Infinity ? 0 : 14 + (86 * (peak - low)) / span))
})
</script>

<template>
  <MapProgress
    class="flex-1"
    :bars="bars"
    :max="last"
    :ticks="ticks"
    :photo-indices="photos"
    :step="1"
    :progress="progress"
    :label="label"
    :reading="reading"
    @begin="emit('begin', $event)"
    @end="emit('end')"
    @input="emit('input', $event)"
  />
</template>
