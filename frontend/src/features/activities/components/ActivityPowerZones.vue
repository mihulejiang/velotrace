<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

import type { PowerZoneBucket } from '@/features/activities/utils/trackTelemetry'

import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatHmsDuration } from '@/features/activities/utils/format'

defineProps<{
  referenceFtp: number
  /** Whether the zones use the rider's FTP or an estimate from this ride. */
  ftpSource: 'user' | 'estimated'
  zones: PowerZoneBucket[]
}>()

const { t } = useI18n()
const { percent } = useUnitFormat()

function barWidth(value: number): string {
  return `${Math.min(100, Math.max(0, value))}%`
}
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <span class="size-2.5 rounded-full bg-effort" aria-hidden="true" />
        <h3 class="text-card-heading">{{ t('activities.powerZones.title') }}</h3>
      </div>
      <span class="text-hint tabular-nums">
        {{ t('activities.powerZones.referenceFtp', { watts: referenceFtp }) }}
        <template v-if="ftpSource === 'estimated'">
          ·
          <RouterLink :to="{ name: 'settings-profile' }" class="underline underline-offset-2">
            {{ t('activities.powerZones.estimated') }}
          </RouterLink>
        </template>
      </span>
    </div>

    <div class="flex flex-col gap-2">
      <div v-for="zone in zones" :key="zone.zone" class="flex items-center gap-3">
        <div class="w-28 shrink-0">
          <p class="text-meta font-medium text-foreground">
            Z{{ zone.zone }} · {{ t(zone.nameKey) }}
          </p>
          <p class="text-caption tabular-nums">{{ zone.rangeWatts }}</p>
          <p v-if="zone.seconds > 0" class="text-caption tabular-nums">
            {{ formatHmsDuration(zone.seconds) }}
          </p>
        </div>
        <div
          class="h-2.5 flex-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          :aria-valuenow="Math.round(zone.percent)"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div
            class="h-full rounded-full motion-safe:transition-[width]"
            :style="{ width: barWidth(zone.percent), backgroundColor: zone.color }"
          />
        </div>
        <div class="w-14 shrink-0 text-right text-meta font-medium tabular-nums text-foreground">
          {{ percent(zone.percent) }}
        </div>
      </div>
    </div>
  </Card>
</template>
