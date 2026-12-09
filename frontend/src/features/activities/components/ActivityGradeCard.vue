<script setup lang="ts">
import { useI18n } from 'vue-i18n'

import type { Units } from '@/features/activities/utils/format'
import type { GradeSummary } from '@/features/activities/utils/trackTelemetry'

import { Card } from '@/components/ui/card'

const props = defineProps<{
  summary: GradeSummary
  units: Units
}>()

const { t } = useI18n()

function formatDist(meters: number): string {
  return props.units === 'imperial'
    ? `${(meters / 1609.34).toFixed(1)} mi`
    : `${(meters / 1000).toFixed(1)} km`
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
    <div class="flex flex-col gap-2">
      <div class="flex h-3 w-full overflow-hidden rounded-full bg-muted">
        <div
          class="h-full bg-hr"
          :style="{ width: `${summary.climbSharePct}%` }"
          :title="`${t('activities.gradeAnalysis.climb')} ${summary.climbSharePct}%`"
        />
        <div
          class="h-full bg-goal"
          :style="{ width: `${summary.flatSharePct}%` }"
          :title="`${t('activities.gradeAnalysis.flat')} ${summary.flatSharePct}%`"
        />
        <div
          class="h-full bg-info"
          :style="{ width: `${summary.descentSharePct}%` }"
          :title="`${t('activities.gradeAnalysis.descent')} ${summary.descentSharePct}%`"
        />
      </div>

      <div class="grid grid-cols-3 gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span class="size-2 shrink-0 rounded-full bg-hr" />
          <span class="whitespace-nowrap text-muted-foreground">{{
            t('activities.gradeAnalysis.climb')
          }}</span>
          <span
            class="font-medium whitespace-nowrap tabular-nums text-foreground max-sm:basis-full sm:ms-auto"
          >
            {{ summary.climbSharePct }}% ({{ formatDist(summary.climbDistanceM) }})
          </span>
        </div>
        <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span class="size-2 shrink-0 rounded-full bg-goal" />
          <span class="whitespace-nowrap text-muted-foreground">{{
            t('activities.gradeAnalysis.flat')
          }}</span>
          <span
            class="font-medium whitespace-nowrap tabular-nums text-foreground max-sm:basis-full sm:ms-auto"
          >
            {{ summary.flatSharePct }}% ({{ formatDist(summary.flatDistanceM) }})
          </span>
        </div>
        <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span class="size-2 shrink-0 rounded-full bg-info" />
          <span class="whitespace-nowrap text-muted-foreground">{{
            t('activities.gradeAnalysis.descent')
          }}</span>
          <span
            class="font-medium whitespace-nowrap tabular-nums text-foreground max-sm:basis-full sm:ms-auto"
          >
            {{ summary.descentSharePct }}% ({{ formatDist(summary.descentDistanceM) }})
          </span>
        </div>
      </div>
    </div>
  </Card>
</template>
