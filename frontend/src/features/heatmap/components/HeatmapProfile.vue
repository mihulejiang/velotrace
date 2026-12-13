<script setup lang="ts">
import { computed } from 'vue'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatFixed } from '@/utils/formatNumber'
import type { Vertex } from '@/utils/rideRibbon/geometry'
import { elevationRamp, heatRgb } from '@/utils/rideRibbon/heatColor'

const props = defineProps<{
  hint: string
  reading: string
  imperial?: boolean
  distanceM: number
  paths: Vertex[][]
  heat: boolean
  position: number | null
}>()
const emit = defineEmits<{ inspect: [distance: number] }>()
const { withUnit } = useUnitFormat()
function tick(fraction: number): string {
  const distance = formatFixed((fraction * props.distanceM) / (props.imperial ? 1609.344 : 1000), 1)
  return fraction === 1 ? withUnit(distance, props.imperial ? 'mi' : 'km') : distance
}
const shapes = computed(() =>
  props.paths.map((path) => {
    const x = (d: number) => (d / props.distanceM) * 1000
    const line = path
      .map((p) => x(p.distanceM).toFixed(2) + ',' + (51 - 45 * p.level).toFixed(2))
      .join(' ')
    const polygon =
      x(path[0]!.distanceM) + ',54 ' + line + ' ' + x(path[path.length - 1]!.distanceM) + ',54'
    return { line, polygon }
  }),
)

const ink = computed(() => (props.heat ? 'url(#heat)' : 'url(#elevation)'))
const heatStops = computed(() =>
  props.heat
    ? props.paths.flat().map((p) => ({
        offset: p.distanceM / props.distanceM,
        color: 'rgb(' + heatRgb(p.level).join(' ') + ')',
      }))
    : [],
)
function inspect(event: PointerEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  emit(
    'inspect',
    Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * props.distanceM,
  )
}
</script>
<template>
  <div class="relative" :title="hint">
    <svg
      aria-hidden="true"
      class="h-14 w-full overflow-visible"
      viewBox="0 0 1000 56"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id="heat" x1="0" x2="1000" gradientUnits="userSpaceOnUse">
          <stop
            v-for="(stop, i) in heatStops"
            :key="i"
            :offset="stop.offset"
            :stop-color="stop.color"
          />
        </linearGradient>
        <linearGradient id="elevation" x1="0" x2="0" y1="54" y2="5" gradientUnits="userSpaceOnUse">
          <stop
            v-for="(color, index) in elevationRamp"
            :key="color"
            :offset="index / (elevationRamp.length - 1)"
            :stop-color="color"
          />
        </linearGradient>
      </defs>
      <path
        d="M0 54H1000 M0 30H1000 M0 6H1000"
        stroke="currentColor"
        opacity=".09"
        vector-effect="non-scaling-stroke"
      />
      <g v-for="(shape, i) in shapes" :key="i">
        <polygon :points="shape.polygon" :fill="ink" opacity=".24" />
        <polyline
          :points="shape.line"
          fill="none"
          :stroke="ink"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
        />
      </g>
    </svg>
    <div
      v-if="position !== null"
      class="pointer-events-none absolute top-0 h-14 w-px bg-foreground"
      :style="{ left: (100 * position) / distanceM + '%' }"
    ></div>
    <input
      type="range"
      min="0"
      :max="distanceM"
      step="1"
      :value="position ?? 0"
      :aria-label="reading"
      class="absolute inset-x-0 top-0 h-14 w-full cursor-crosshair touch-none opacity-0"
      @pointermove="inspect"
      @input="emit('inspect', Number(($event.target as HTMLInputElement).value))"
    />
    <div class="flex justify-between text-hint tabular-nums" dir="ltr">
      <span v-for="i in [0, 0.25, 0.5, 0.75, 1]" :key="i">{{ tick(i) }}</span>
    </div>
  </div>
</template>
