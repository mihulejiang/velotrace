<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * Power and heart-rate outline for an activity card with no route to draw (an indoor ride, say).
 * Plain SVG like the route preview, so a feed of cards costs nothing to paint. Each series is scaled
 * to its own range, power from zero and heart rate from its lowest reading, and a gap in the
 * readings breaks the line instead of bridging it.
 */
const props = defineProps<{
  power: (number | null)[]
  heartRate: (number | null)[]
}>()

const { t } = useI18n()

const WIDTH = 100
const HEIGHT = 40

/** SVG path data for one series, or `null` when it has fewer than two readings. */
function outline(values: (number | null)[], fromZero: boolean): string | null {
  const readings = values.filter((value): value is number => value !== null)
  if (readings.length < 2) return null
  const max = Math.max(...readings)
  const min = fromZero ? 0 : Math.min(...readings)
  const span = max - min || 1
  const step = values.length > 1 ? WIDTH / (values.length - 1) : 0
  let path = ''
  let drawing = false
  values.forEach((value, index) => {
    if (value === null) {
      drawing = false
      return
    }
    const x = (index * step).toFixed(2)
    // Keep a little headroom so the peak never touches the card edge.
    const y = (HEIGHT - ((value - min) / span) * HEIGHT * 0.9).toFixed(2)
    path += `${drawing ? 'L' : 'M'}${x} ${y}`
    drawing = true
  })
  return path
}

const powerPath = computed(() => outline(props.power, true))
const heartRatePath = computed(() => outline(props.heartRate, false))
const label = computed(() =>
  [
    powerPath.value && t('activities.streams.power'),
    heartRatePath.value && t('activities.streams.heartRate'),
  ]
    .filter(Boolean)
    .join(' · '),
)
</script>

<template>
  <div class="flex h-full flex-col justify-center gap-1 p-3 @lg:p-4">
    <svg
      :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
      preserveAspectRatio="none"
      class="h-3/5 w-full overflow-visible"
      role="img"
      :aria-label="label"
    >
      <path
        v-if="heartRatePath"
        :d="heartRatePath"
        fill="none"
        class="stroke-hr"
        stroke-width="1.25"
        stroke-dasharray="3 3"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
        opacity="0.8"
      />
      <path
        v-if="powerPath"
        :d="powerPath"
        fill="none"
        class="stroke-effort"
        stroke-width="1.75"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
      />
    </svg>
    <!-- On a narrow card the metrics sit right under the outline: the legend is left to the label. -->
    <p
      class="hidden items-center justify-end gap-3 text-micro text-muted-foreground @min-[46rem]:flex"
      aria-hidden="true"
    >
      <span v-if="powerPath" class="flex items-center gap-1">
        <span class="h-0.5 w-3 rounded-full bg-effort" />{{ t('activities.streams.power') }}
      </span>
      <span v-if="heartRatePath" class="flex items-center gap-1">
        <span class="h-0.5 w-3 rounded-full bg-hr" />{{ t('activities.streams.heartRate') }}
      </span>
    </p>
  </div>
</template>
