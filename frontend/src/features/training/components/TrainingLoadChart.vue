<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import type { TrainingLoadDay } from '@/features/training/types'
import { dayIndexAt, loadGeometry } from '@/features/training/utils/trainingCharts'
import { formatMediumDate } from '@/utils/datetime'

const props = defineProps<{ days: TrainingLoadDay[] }>()
const { t, locale } = useI18n()
const W = 720
const H = 150
const FORM_H = 56
const geometry = computed(() => loadGeometry(props.days, W, H, FORM_H))
const selected = ref<number | null>(null)
const last = computed(() => props.days.length - 1)
const index = computed(() => Math.min(selected.value ?? last.value, last.value))
const cursor = computed(() => ((index.value + 0.5) / props.days.length) * W)
const whole = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 0 }))
const decimal = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }))
const readout = computed(() => {
  const day = props.days[index.value]!
  return t('training.load.readout', {
    date: formatMediumDate(day.date, locale.value, 'UTC'),
    load: whole.value.format(day.load),
    fitness: decimal.value.format(day.fitness),
    fatigue: decimal.value.format(day.fatigue),
    form: decimal.value.format(day.form),
  })
})

function onPointer(event: PointerEvent): void {
  const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const day = dayIndexAt(event.clientX - rect.left, rect.width, props.days.length)
  if (day >= 0) selected.value = day
}

function onKey(event: KeyboardEvent): void {
  switch (event.key) {
    case 'Home':
      selected.value = 0
      break
    case 'End':
      selected.value = last.value
      break
    case 'ArrowLeft':
    case 'ArrowDown':
      selected.value = Math.max(0, index.value - 1)
      break
    case 'ArrowRight':
    case 'ArrowUp':
      selected.value = Math.min(last.value, index.value + 1)
      break
    case 'Escape':
      selected.value = null
      break
    default:
      return
  }
  event.preventDefault()
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-hint">
      <span class="flex items-center gap-1">
        <span class="size-2.5 rounded-sm bg-effort/45" aria-hidden="true" />
        {{ t('training.load.load') }}
      </span>
      <span class="flex items-center gap-1">
        <span class="h-0.5 w-3 bg-info" aria-hidden="true" />{{ t('training.load.fitness') }}
      </span>
      <span class="flex items-center gap-1">
        <span class="h-0.5 w-3 bg-hr" aria-hidden="true" />{{ t('training.load.fatigue') }}
      </span>
      <span class="flex items-center gap-1">
        <span class="h-0.5 w-3 bg-brand" aria-hidden="true" />{{ t('training.load.form') }}
      </span>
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
      @pointerleave="$event.pointerType !== 'touch' && (selected = null)"
      @pointercancel="selected = null"
      @keydown="onKey"
      @blur="selected = null"
    >
      <rect
        v-for="(bar, i) in geometry.bars"
        :key="i"
        :x="bar.x"
        :y="bar.y"
        :width="bar.w"
        :height="bar.h"
        rx="1.5"
        class="fill-effort/45"
      />
      <path
        :d="geometry.fitness"
        fill="none"
        class="stroke-info"
        stroke-width="2"
        vector-effect="non-scaling-stroke"
      />
      <path
        :d="geometry.fatigue"
        fill="none"
        class="stroke-hr"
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
        class="stroke-brand"
        stroke-width="1.5"
        vector-effect="non-scaling-stroke"
      />
      <line
        v-if="selected !== null"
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
      <span v-if="selected !== null" class="text-foreground">{{ readout }}</span>
      <template v-else>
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
      </template>
    </div>
  </div>
</template>
