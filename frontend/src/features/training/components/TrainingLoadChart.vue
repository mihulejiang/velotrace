<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { TrainingLoadDay } from '@/features/training/types'
import { dayIndexAt, loadGeometry } from '@/features/training/utils/trainingCharts'
import { formatMediumDate } from '@/utils/datetime'

const props = defineProps<{ days: TrainingLoadDay[]; index: number; missingLoad: boolean }>()
const emit = defineEmits<{ preview: [index: number | null]; select: [day: string] }>()
const metrics = [
  { id: 'load', swatch: 'size-2.5 rounded-sm bg-effort/60' },
  { id: 'fitness', swatch: 'h-0.5 w-3 bg-info' },
  { id: 'fatigue', swatch: 'h-0.5 w-3 bg-hr' },
  { id: 'form', swatch: 'h-0.5 w-3 bg-brand' },
] as const
const metric = defineModel<(typeof metrics)[number]['id'] | null>('metric', { required: true })
const { t, locale } = useI18n()
const W = 720
const H = 150
const FORM_H = 56
const geometry = computed(() => loadGeometry(props.days, W, H, FORM_H))
const last = computed(() => props.days.length - 1)
const index = computed(() => (props.index < 0 ? last.value : Math.min(props.index, last.value)))
const cursor = computed(() => ((index.value + 0.5) / props.days.length) * W)
const whole = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 0 }))
const decimal = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }))
const readout = computed(() => {
  const day = props.days[index.value]!
  return t('training.load.readout', {
    date: formatMediumDate(day.date, locale.value, 'UTC'),
    load: props.missingLoad ? '—' : whole.value.format(day.load),
    fitness: decimal.value.format(day.fitness),
    fatigue: decimal.value.format(day.fatigue),
    form: decimal.value.format(day.form),
  })
})

function onPointer(event: PointerEvent): void {
  if (event.button > 0) return
  const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const day = dayIndexAt(event.clientX - rect.left, rect.width, props.days.length)
  if (day < 0) return
  if (event.type === 'pointerup') {
    emit('preview', null)
    emit('select', props.days[day]!.date)
  } else emit('preview', day)
}

function onKey(event: KeyboardEvent): void {
  switch (event.key) {
    case 'Home':
      emit('preview', 0)
      break
    case 'End':
      emit('preview', last.value)
      break
    case 'ArrowLeft':
    case 'ArrowDown':
      emit('preview', Math.max(0, index.value - 1))
      break
    case 'ArrowRight':
    case 'ArrowUp':
      emit('preview', Math.min(last.value, index.value + 1))
      break
    case 'Enter':
    case ' ':
      emit('select', props.days[index.value]!.date)
      emit('preview', null)
      break
    case 'Escape':
      emit('preview', null)
      emit('select', '')
      break
    default:
      return
  }
  event.preventDefault()
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-center gap-1 text-hint max-sm:justify-between">
      <button
        v-for="item in metrics"
        :key="item.id"
        type="button"
        class="inline-flex min-h-9 items-center gap-1 rounded-input px-1 hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11 sm:gap-1.5 sm:px-2"
        :aria-pressed="metric === item.id"
        @click="metric = metric === item.id ? null : item.id"
      >
        <span :class="item.swatch" aria-hidden="true" />{{ t(`training.load.${item.id}`) }}
      </button>
    </div>
    <svg
      :viewBox="`0 0 ${W} ${H + FORM_H}`"
      preserveAspectRatio="none"
      class="h-48 w-full cursor-crosshair touch-pan-y rounded-input focus-visible:ring-2 focus-visible:ring-ring sm:h-56"
      role="slider"
      tabindex="0"
      :aria-label="t('training.load.chartLabel')"
      :aria-valuemin="1"
      :aria-valuemax="days.length"
      :aria-valuenow="index + 1"
      :aria-valuetext="readout"
      @pointerdown="onPointer"
      @pointermove="onPointer"
      @pointerup="onPointer"
      @pointerleave="$event.pointerType !== 'touch' && emit('preview', null)"
      @pointercancel="emit('preview', null)"
      @keydown="onKey"
      @blur="emit('preview', null)"
    >
      <g
        v-memo="[geometry, metric]"
        class="fill-effort/45 transition-opacity"
        :class="metric && metric !== 'load' && 'opacity-25'"
      >
        <rect
          v-for="(bar, i) in geometry.bars"
          :key="i"
          :x="bar.x"
          :y="bar.y"
          :width="bar.w"
          :height="bar.h"
          rx="1.5"
        />
      </g>
      <path
        :d="geometry.fitness"
        fill="none"
        class="stroke-info transition-opacity"
        :class="metric && metric !== 'fitness' && 'opacity-25'"
        stroke-width="2"
        vector-effect="non-scaling-stroke"
      />
      <path
        :d="geometry.fatigue"
        fill="none"
        class="stroke-hr transition-opacity"
        :class="metric && metric !== 'fatigue' && 'opacity-25'"
        stroke-width="1.5"
        vector-effect="non-scaling-stroke"
      />
      <line
        x1="0"
        :x2="W"
        :y1="H"
        :y2="H"
        class="stroke-border"
        vector-effect="non-scaling-stroke"
      />
      <line
        x1="0"
        :x2="W"
        :y1="geometry.formZeroY"
        :y2="geometry.formZeroY"
        class="stroke-muted-foreground/40"
        stroke-dasharray="4 4"
        vector-effect="non-scaling-stroke"
      />
      <path
        :d="geometry.form"
        fill="none"
        class="stroke-brand transition-opacity"
        :class="metric && metric !== 'form' && 'opacity-25'"
        stroke-width="1.5"
        vector-effect="non-scaling-stroke"
      />
      <line
        v-if="props.index >= 0"
        :x1="cursor"
        :x2="cursor"
        y1="0"
        :y2="H + FORM_H"
        class="stroke-foreground/50"
        vector-effect="non-scaling-stroke"
      />
    </svg>
    <div
      class="flex min-h-9 flex-wrap items-start justify-between gap-x-2 text-hint tabular-nums sm:min-h-5"
    >
      <span>{{ formatMediumDate(days[0]!.date, locale, 'UTC') }}</span>
      <span class="order-last w-full sm:order-none sm:w-auto">
        {{
          t('training.load.scale', {
            load: whole.format(geometry.maxLoad),
            trend: whole.format(geometry.maxTrend),
          })
        }}
      </span>
      <span>{{ formatMediumDate(days[last]!.date, locale, 'UTC') }}</span>
    </div>
  </div>
</template>
