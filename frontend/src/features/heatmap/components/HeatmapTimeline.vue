<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pause, Play, RotateCcw } from '@lucide/vue'

import MapProgress from '@/components/map/MapProgress.vue'
import { formatZonedDateTime } from '@/utils/datetime'
import type { HeatmapTrack } from '../types'
import { rideDay } from '../utils/mapSelection'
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
  formatDistance?: (meters: number) => string
}>()

const emit = defineEmits<{
  'update:index': [value: number | null]
  seek: [value: number]
  toggle: []
  begin: []
  end: []
}>()

const { t, locale } = useI18n()
const slider = ref<InstanceType<typeof MapProgress>>()
const current = computed(() => props.index ?? props.rides.length - 1)
const distance = computed(() => {
  const ride = props.rides[current.value]?.ride
  return ride && props.formatDistance?.(ride.distance)
})
const date = computed(() => {
  const ride = props.rides[current.value]?.ride
  if (!ride) return ''
  return formatZonedDateTime(rideDay(ride), 'UTC', locale.value, {
    dateStyle: props.compact ? 'short' : 'medium',
  })
})

// Each equal interval is a ride, including rides on the same day. Combine
// adjacent intervals on long histories to bound the number of DOM nodes.
const ruler = computed(() => {
  const count = Math.min(120, props.rides.length)
  const lengths = Array<number>(count).fill(0)
  const ticks: number[] = []
  let previousMonth = ''
  let previousBin = -1
  props.rides.forEach(({ ride }, i) => {
    const bin = Math.floor((i * count) / props.rides.length)
    lengths[bin] = Math.max(lengths[bin]!, ride.distance)
    // Compare the first ride of each visible bin in its recorded time zone.
    if (bin === previousBin) return
    previousBin = bin
    const month = rideDay(ride)?.slice(0, 7) ?? ''
    if (i && month !== previousMonth) ticks.push(i)
    previousMonth = month
  })
  const max = Math.max(1, ...lengths)
  const bars = count > 1 ? lengths.map((m) => 14 + 86 * Math.sqrt(m / max)) : []
  return { bars, ticks }
})

const unit = computed(() => bucketRideTimes(props.rides.map((r) => r.time)).unit)
function edgeLabel(i: number) {
  const ride = props.rides[i]?.ride
  return ride
    ? formatZonedDateTime(
        rideDay(ride),
        'UTC',
        locale.value,
        unit.value === 'week'
          ? { month: 'numeric', day: 'numeric' }
          : { year: '2-digit', month: 'numeric' },
      )
    : ''
}
const firstLabel = computed(() => edgeLabel(0))
const lastLabel = computed(() => edgeLabel(props.rides.length - 1))
const shortDate = computed(() => edgeLabel(current.value))

defineExpose({ setPosition: (value: number) => slider.value?.setPosition(value) })

function onKey(event: KeyboardEvent) {
  // With no adjacent rides, let the native range seek within this one.
  if (props.rides.length === 1) return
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
  <div
    class="@container grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 lg:grid-cols-[auto_auto_minmax(0,1fr)_auto] lg:gap-x-2 xl:gap-x-3"
  >
    <button
      type="button"
      class="inline-flex size-11 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform hover:brightness-105 focus-visible:ring-2 focus-visible:ring-ring active:scale-95 motion-reduce:transition-none lg:size-9"
      :aria-label="
        playing ? t('activities.heatmap.replay.pause') : t('activities.heatmap.replay.play')
      "
      @click="emit('toggle')"
    >
      <Pause v-if="playing" class="size-4 fill-current" aria-hidden="true" />
      <Play v-else class="size-4 translate-x-px fill-current" aria-hidden="true" />
    </button>

    <div
      class="flex min-w-0 items-center justify-between gap-2 tabular-nums max-lg:col-span-3 max-lg:row-start-1 lg:w-32 lg:flex-col lg:items-start lg:gap-0 lg:@max-sm:w-16"
    >
      <span
        class="max-w-full truncate leading-4 font-medium lg:@max-sm:hidden"
        :class="compact ? 'text-hint' : 'text-meta'"
        >{{ date }}</span
      >
      <span class="hidden text-meta leading-4 font-medium lg:@max-sm:block" :title="date">{{
        shortDate
      }}</span>
      <span
        class="inline-flex min-w-0 items-center gap-2 text-micro leading-4 whitespace-nowrap text-muted-foreground lg:w-full"
      >
        <span class="shrink-0">{{ current + 1 }} / {{ rides.length }}</span>
        <span
          v-if="distance && !compact"
          class="truncate border-s border-border ps-2 text-foreground lg:@max-sm:hidden"
          >{{ distance }}</span
        >
      </span>
    </div>
    <MapProgress
      ref="slider"
      :bars="ruler.bars"
      :ticks="ruler.ticks"
      :max="rides.length"
      step="any"
      :label="t('activities.heatmap.replay.scrub')"
      :reading="distance ? label + ' · ' + distance : label"
      @begin="emit('begin')"
      @end="emit('end')"
      @keydown="onKey"
      @input="emit('seek', ($event.target as HTMLInputElement).valueAsNumber)"
    />
    <button
      class="inline-flex size-11 items-center justify-center rounded-full text-muted-foreground transition-colors enabled:hover:bg-muted enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 lg:size-8"
      :disabled="index === null"
      :aria-label="t('activities.heatmap.showAll')"
      :title="t('activities.heatmap.showAll')"
      type="button"
      @click="emit('update:index', null)"
    >
      <RotateCcw class="size-4" aria-hidden="true" />
    </button>
    <div
      v-if="rides.length > 1"
      class="col-start-2 flex justify-between text-micro leading-4 text-muted-foreground tabular-nums lg:hidden"
      aria-hidden="true"
    >
      <span>{{ firstLabel }}</span><span>{{ lastLabel }}</span>
    </div>
  </div>
</template>
