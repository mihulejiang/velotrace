<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { HrZoneBucket } from '@/features/activities/types'

import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatHmsDuration } from '@/features/activities/utils/format'
import { hrZoneColor } from '@/features/activities/utils/hrZones'

const props = defineProps<{
  /** Ordered HR zone buckets (zones 1–5). */
  zones: HrZoneBucket[]
  /** Activity timer in seconds, when recorded. */
  totalTimerTime: number | null
}>()

const { t } = useI18n()
const { percent } = useUnitFormat()

const coverageNote = computed(() => {
  const timer = props.totalTimerTime
  if (!timer || timer <= 0 || !props.zones.length) return null
  const covered = props.zones.reduce((total, zone) => total + zone.timeSeconds, 0)
  if (covered === 0) return t('activities.hrZones.untimed')
  const share = (100 * covered) / timer
  if (share >= 90) return null
  return t('activities.hrZones.coverage', {
    duration: formatHmsDuration(covered),
    share: percent(share, share < 1 ? 2 : 0),
  })
})

/** Clamps a percentage to the 0–100 range for the bar width. */
function barWidth(percent: number): string {
  return `${Math.min(100, Math.max(0, percent))}%`
}
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <div v-for="zone in zones" :key="zone.zone" class="flex items-center gap-3">
      <div class="w-24 shrink-0">
        <p class="text-meta font-medium text-foreground">
          {{ t('activities.hrZones.zone') }} {{ zone.zone }}
        </p>
        <p v-if="zone.hrRange" class="text-caption">{{ zone.hrRange }}</p>
      </div>
      <div
        class="h-2.5 flex-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        :aria-valuenow="Math.round(zone.percent)"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div
          class="h-full rounded-full"
          :style="{ width: barWidth(zone.percent), backgroundColor: hrZoneColor(zone.zone) }"
        />
      </div>
      <div class="w-20 shrink-0 text-right">
        <p class="text-meta font-medium text-foreground">{{ percent(zone.percent) }}</p>
        <p v-if="zone.timeSeconds > 0" class="text-caption">
          {{ formatHmsDuration(zone.timeSeconds) }}
        </p>
      </div>
    </div>
    <p v-if="coverageNote" class="text-caption">{{ coverageNote }}</p>
  </div>
</template>
