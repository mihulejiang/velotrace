<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { PowerBest } from '@/features/training/types'
import { curveGeometry, curveX, durationParts } from '@/features/training/utils/trainingCharts'

const props = defineProps<{
  /** The curves to draw on one scale; the first is drawn strongest and gets dots. */
  curves: PowerBest[][]
}>()

const { t } = useI18n()

const W = 640
const H = 200
const TICKS = [1, 10, 60, 600, 3600]
const geometry = computed(() => curveGeometry(props.curves, W, H))
const yTicks = computed(() =>
  [0.25, 0.5, 0.75, 1].map((share) => Math.round(geometry.value.maxWatts * share)),
)

function durationLabel(seconds: number): string {
  const [n, unit] = durationParts(seconds)
  return t(`training.duration.${unit}`, { n })
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <svg
      :viewBox="`0 0 ${W} ${H}`"
      preserveAspectRatio="none"
      class="h-52 w-full overflow-visible"
      role="img"
      :aria-label="t('training.curve.chartLabel')"
    >
      <line
        v-for="watts in yTicks"
        :key="watts"
        x1="0"
        :x2="W"
        :y1="H - (watts / geometry.maxWatts) * H"
        :y2="H - (watts / geometry.maxWatts) * H"
        class="stroke-border"
        stroke-dasharray="3 4"
        vector-effect="non-scaling-stroke"
      />
      <path
        v-for="(path, i) in geometry.paths.slice(1)"
        :key="`other-${i}`"
        :d="path"
        fill="none"
        class="stroke-muted-foreground/50"
        stroke-width="1.5"
        stroke-dasharray="5 4"
        vector-effect="non-scaling-stroke"
      />
      <path
        v-if="geometry.paths[0]"
        :d="geometry.paths[0]"
        fill="none"
        class="stroke-effort"
        stroke-width="2.5"
        vector-effect="non-scaling-stroke"
      />
      <circle
        v-for="dot in geometry.dots"
        :key="dot.point.durationSeconds"
        :cx="dot.x"
        :cy="dot.y"
        r="3.5"
        class="fill-effort"
      >
        <title>{{ durationLabel(dot.point.durationSeconds) }} · {{ dot.point.watts }} W</title>
      </circle>
    </svg>
    <div class="relative h-4 text-caption tabular-nums">
      <span
        v-for="seconds in TICKS"
        :key="seconds"
        class="absolute -translate-x-1/2 whitespace-nowrap first:translate-x-0 last:-translate-x-full"
        :style="{ left: `${curveX(seconds) * 100}%` }"
      >
        {{ durationLabel(seconds) }}
      </span>
    </div>
    <p class="text-hint tabular-nums">
      {{ yTicks.map((w) => `${w} W`).join(' · ') }}
    </p>
  </div>
</template>
