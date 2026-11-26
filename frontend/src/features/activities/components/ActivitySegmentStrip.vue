<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'

import type { Units } from '@/features/activities/utils/format'
import type { SegmentStats } from '@/features/activities/utils/trackSegment'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

/**
 * One-line summary of the stretch selected on the profile; otherwise the
 * position, elevation and grade under the cursor (the profile is coloured by
 * grade, so this is the only place grade is read as a number); otherwise a hint
 * on how to select a stretch.
 */
const props = defineProps<{
  stats: SegmentStats | null
  units: Units
  /** The track point under the cursor or playback head, if any. */
  cursor?: AlignedTrackPoint | null
}>()

const emit = defineEmits<{ clear: [] }>()

const { t } = useI18n()

const items = computed(() => {
  const s = props.stats
  if (!s) return []
  const imperial = props.units === 'imperial'
  const out: { label: string; value: string }[] = [
    {
      label: t('activities.metrics.distance'),
      value: imperial
        ? `${(s.distanceM / 1609.34).toFixed(2)} mi`
        : `${(s.distanceM / 1000).toFixed(2)} km`,
    },
  ]
  const ele = (m: number) => (imperial ? `${Math.round(m * 3.28084)} ft` : `${Math.round(m)} m`)
  if (s.gainM !== null) out.push({ label: t('activities.track.gain'), value: `+${ele(s.gainM)}` })
  if (s.lossM !== null) out.push({ label: t('activities.track.loss'), value: `-${ele(s.lossM)}` })
  if (s.avgGradePct !== null) {
    out.push({ label: t('activities.track.avgGrade'), value: `${s.avgGradePct.toFixed(1)}%` })
  }
  if (s.avgSpeedKmh !== null) {
    out.push({
      label: t('activities.streams.speed'),
      value: imperial
        ? `${(s.avgSpeedKmh / 1.609344).toFixed(1)} mph`
        : `${s.avgSpeedKmh.toFixed(1)} km/h`,
    })
  }
  if (s.avgHr !== null) {
    out.push({ label: t('activities.streams.heartRate'), value: `${Math.round(s.avgHr)} bpm` })
  }
  if (s.avgPower !== null) {
    out.push({ label: t('activities.streams.power'), value: `${Math.round(s.avgPower)} W` })
  }
  return out
})

const cursorItems = computed(() => {
  const p = props.cursor
  if (!p) return []
  const imperial = props.units === 'imperial'
  const out: { label: string; value: string }[] = [
    {
      label: t('activities.metrics.distance'),
      value: imperial
        ? `${(p.distanceM / 1609.34).toFixed(2)} mi`
        : `${(p.distanceM / 1000).toFixed(2)} km`,
    },
  ]
  if (p.elevationM !== null) {
    out.push({
      label: t('activities.streams.elevation'),
      value: imperial
        ? `${Math.round(p.elevationM * 3.28084)} ft`
        : `${Math.round(p.elevationM)} m`,
    })
  }
  if (p.gradePct !== null) {
    out.push({
      label: t('activities.map3d.color.grade'),
      value: `${p.gradePct > 0 ? '+' : ''}${p.gradePct.toFixed(1)}%`,
    })
  }
  return out
})
</script>

<template>
  <div class="flex min-h-6 items-center gap-3 text-meta">
    <template v-if="stats">
      <span class="shrink-0 font-medium text-foreground">{{
        t('activities.track.selection')
      }}</span>
      <div class="flex min-w-0 flex-1 gap-3 overflow-x-auto whitespace-nowrap tabular-nums">
        <span v-for="item in items" :key="item.label">
          <span class="text-muted-foreground">{{ item.label }}</span>
          <span class="ms-1 font-medium text-foreground">{{ item.value }}</span>
        </span>
      </div>
      <button
        type="button"
        class="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        :aria-label="t('activities.track.clearSelection')"
        :title="t('activities.track.clearSelection')"
        @click="emit('clear')"
      >
        <X class="size-3.5" />
      </button>
    </template>
    <div
      v-else-if="cursorItems.length > 0"
      class="flex min-w-0 flex-1 gap-3 overflow-x-auto whitespace-nowrap tabular-nums"
    >
      <span v-for="item in cursorItems" :key="item.label">
        <span class="text-muted-foreground">{{ item.label }}</span>
        <span class="ms-1 font-medium text-foreground">{{ item.value }}</span>
      </span>
    </div>
    <span v-else class="text-muted-foreground">{{ t('activities.track.selectHint') }}</span>
  </div>
</template>
