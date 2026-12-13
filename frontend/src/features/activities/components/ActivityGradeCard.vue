<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { Units } from '@/features/activities/utils/format'
import type { GradeSummary } from '@/features/activities/utils/trackTelemetry'

import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  summary: GradeSummary
  units: Units
}>()

const { t } = useI18n()

const { withUnit, percent } = useUnitFormat()
const segments = computed(() => [
  {
    label: t('activities.gradeAnalysis.climb'),
    color: 'bg-hr',
    share: props.summary.climbSharePct,
    meters: props.summary.climbDistanceM,
  },
  {
    label: t('activities.gradeAnalysis.flat'),
    color: 'bg-goal',
    share: props.summary.flatSharePct,
    meters: props.summary.flatDistanceM,
  },
  {
    label: t('activities.gradeAnalysis.descent'),
    color: 'bg-info',
    share: props.summary.descentSharePct,
    meters: props.summary.descentDistanceM,
  },
])

function formatDist(meters: number): string {
  const km = meters / 1000
  return props.units === 'imperial'
    ? withUnit(formatFixed(kmToMiles(km), 1), 'mi')
    : withUnit(formatFixed(km, 1), 'km')
}
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3">
    <div class="flex items-center gap-2">
      <span class="size-2.5 rounded-full bg-brand" aria-hidden="true" />
      <h3 class="text-card-heading">{{ t('activities.gradeAnalysis.title') }}</h3>
    </div>

    <div class="grid grid-cols-3 gap-2">
      <div class="rounded-input bg-muted/60 px-3 py-2">
        <p class="text-caption">{{ t('activities.gradeAnalysis.maxClimb') }}</p>
        <p class="text-item-title tabular-nums">+{{ summary.maxGradePct }}%</p>
      </div>
      <div class="rounded-input bg-muted/60 px-3 py-2">
        <p class="text-caption">{{ t('activities.gradeAnalysis.avgClimb') }}</p>
        <p class="text-item-title tabular-nums">+{{ summary.avgClimbGradePct }}%</p>
      </div>
      <div class="rounded-input bg-muted/60 px-3 py-2">
        <p class="text-caption">{{ t('activities.gradeAnalysis.maxDescent') }}</p>
        <p class="text-item-title tabular-nums">{{ summary.minGradePct }}%</p>
      </div>
    </div>

    <!-- Climb / Flat / Descent stacked distribution bar -->
    <div class="@container flex flex-col gap-2">
      <div class="flex h-3 w-full overflow-hidden rounded-full bg-muted">
        <div
          v-for="segment in segments"
          :key="segment.label"
          class="h-full"
          :class="segment.color"
          :style="{ width: `${segment.share}%` }"
          :title="`${segment.label} ${percent(segment.share)}`"
        />
      </div>

      <dl class="grid grid-cols-3 gap-2 text-xs tabular-nums">
        <div
          v-for="segment in segments"
          :key="segment.label"
          class="grid min-w-0 grid-cols-1 items-center gap-x-1.5 gap-y-0.5 @sm:grid-cols-[auto_1fr] @xl:grid-cols-[1fr_auto_auto]"
        >
          <dt class="col-span-full flex items-center gap-1.5 text-muted-foreground @xl:col-span-1">
            <span class="size-2 shrink-0 rounded-full" :class="segment.color" />
            {{ segment.label }}
          </dt>
          <dd class="font-medium text-foreground">{{ percent(segment.share) }}</dd>
          <dd class="text-muted-foreground">{{ formatDist(segment.meters) }}</dd>
        </div>
      </dl>
    </div>
  </Card>
</template>
