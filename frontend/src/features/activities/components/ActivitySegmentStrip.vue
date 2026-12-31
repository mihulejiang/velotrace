<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatFixed, formatNumber } from '@/utils/formatNumber'

import { metersToFeet, type Units } from '@/features/activities/utils/format'
import { kmToMiles } from '@/utils/units'
import type { SegmentStats } from '@/features/activities/utils/trackSegment'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

/**
 * Selected distance and metrics, or the position, elevation and grade at the cursor.
 */
const props = defineProps<{
  embedded?: boolean
  stats: SegmentStats | null
  units: Units
  /** The track point under the cursor or playback head, if any. */
  cursor?: AlignedTrackPoint | null
}>()

const emit = defineEmits<{ clear: [] }>()

const { t } = useI18n()
const { withUnit } = useUnitFormat()
const imperial = computed(() => props.units === 'imperial')
function distance(m: number) {
  const km = m / 1000
  const value = imperial.value ? kmToMiles(km) : km
  const digits = value > 0 && value < 0.01 ? 3 : 2
  return withUnit(formatFixed(value, digits), imperial.value ? 'mi' : 'km')
}
function ele(m: number, sign = '') {
  const value = imperial.value ? metersToFeet(m) : m
  const prefix = value >= 0.5 ? sign : ''
  return prefix + withUnit(formatNumber(value), imperial.value ? 'ft' : 'm')
}

const strip = ref<HTMLElement | null>(null)
// Only reveal results when the strip is in view. Never scroll back from a metric chart below it.
watch(
  () => !!props.stats,
  (expanded) => {
    const el = strip.value
    if (!expanded || !el) return
    const { top } = el.getBoundingClientRect()
    if (top <= 0 || top >= window.innerHeight) return
    el.scrollIntoView({
      block: 'nearest',
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    })
  },
  { flush: 'post' },
)

function gradeText(grade: number, signed = false) {
  const value = Math.abs(grade) < 0.05 ? 0 : grade
  return `${signed && value > 0 ? '+' : ''}${formatFixed(value, 1)}%`
}

const items = computed(() => {
  const s = props.stats
  if (!s) return []
  const out: { label: string; value: string }[] = [
    {
      label: t('activities.metrics.distance'),
      value: distance(s.distanceM),
    },
  ]
  if (s.gainM !== null) out.push({ label: t('activities.track.gain'), value: ele(s.gainM, '+') })
  if (s.lossM !== null) out.push({ label: t('activities.track.loss'), value: ele(s.lossM, '-') })
  if (s.avgGradePct !== null) {
    out.push({ label: t('activities.track.avgGrade'), value: gradeText(s.avgGradePct) })
  }
  if (s.avgSpeedKmh !== null) {
    out.push({
      label: t('activities.metrics.avgSpeed'),
      value: withUnit(
        formatFixed(imperial.value ? kmToMiles(s.avgSpeedKmh) : s.avgSpeedKmh, 1),
        imperial.value ? 'mph' : 'kmh',
      ),
    })
  }
  if (s.avgHr !== null) {
    out.push({
      label: t('activities.metrics.avgHr'),
      value: withUnit(formatNumber(s.avgHr), 'bpm'),
    })
  }
  if (s.avgPower !== null) {
    out.push({
      label: t('activities.metrics.avgPower'),
      value: withUnit(formatNumber(s.avgPower), 'w'),
    })
  }
  return out
})

const cursorItems = computed(() => {
  const p = props.cursor
  if (!p) return []
  const out: { label: string; value: string }[] = [
    {
      label: t('activities.metrics.distance'),
      value: distance(p.distanceM),
    },
  ]
  if (p.elevationM !== null) {
    out.push({
      label: t('activities.streams.elevation'),
      value: ele(p.elevationM),
    })
  }
  if (p.gradePct !== null) {
    out.push({
      label: t('activities.map3d.color.grade'),
      value: gradeText(p.gradePct, true),
    })
  }
  return out
})
</script>

<template>
  <div
    ref="strip"
    class="@container min-h-6 text-meta max-lg:scroll-mb-[calc(env(safe-area-inset-bottom)+5.5rem)]"
  >
    <div v-if="stats" class="space-y-1.5 border-t pt-1 tabular-nums">
      <div class="flex items-center gap-2">
        <span class="font-medium text-foreground">{{ t('activities.track.selection') }}</span>
        <span class="font-semibold text-primary">{{ items[0]?.value }}</span>
        <button
          v-if="!embedded"
          type="button"
          class="ms-auto flex min-h-9 items-center justify-center gap-1 rounded-input px-2 text-hint text-muted-foreground hover:bg-muted hover:text-foreground"
          @click="emit('clear')"
        >
          <X class="size-3.5" />{{ t('activities.track.clearSelection') }}
        </button>
      </div>
      <dl
        v-if="items.length > 1"
        class="grid grid-cols-2 gap-x-2 gap-y-1.5 @min-[19rem]:grid-cols-3"
      >
        <div v-for="item in items.slice(1)" :key="item.label">
          <dt class="text-hint text-muted-foreground">{{ item.label }}</dt>
          <dd class="font-medium text-foreground">{{ item.value }}</dd>
        </div>
      </dl>
    </div>
    <dl
      v-else-if="cursorItems.length > 0"
      class="flex flex-wrap justify-between gap-x-3 gap-y-1 tabular-nums @min-[22rem]:justify-start"
    >
      <div
        v-for="item in cursorItems"
        :key="item.label"
        class="flex flex-col gap-x-1 whitespace-nowrap @min-[22rem]:flex-row @min-[22rem]:items-baseline"
      >
        <dt class="text-muted-foreground">{{ item.label }}</dt>
        <dd class="font-medium text-foreground">{{ item.value }}</dd>
      </div>
    </dl>
    <span v-else class="text-muted-foreground">{{ t('activities.track.selectHint') }}</span>
  </div>
</template>
