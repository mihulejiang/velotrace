<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { ActivitySummary } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type { MetricVisibility } from '@/features/activities/utils/metrics'

import { MetricPill } from '@/components/ui/metric-pill'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { buildActivityMetrics } from '@/features/activities/utils/metrics'

const props = defineProps<{
  activity: ActivitySummary
  units: Units
  visibility: MetricVisibility
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

const tiles = computed(() => buildActivityMetrics(props.activity, props.units, props.visibility))
</script>

<template>
  <!-- Phones: distance leads as the hero figure, the rest sit three to a row beneath it. -->
  <div class="grid grid-cols-3 gap-x-3 gap-y-3 sm:gap-y-2 lg:grid-cols-3">
    <MetricPill
      v-for="(tile, index) in tiles"
      :key="tile.key"
      :label="t(tile.labelKey)"
      :value="tile.value"
      :unit="tile.unit ? unitLabel(tile.unit) : undefined"
      :accent="tile.accent"
      :class="
        index === 0 && tile.key === 'distance'
          ? 'max-sm:col-span-3 max-sm:[&>p:last-child]:text-[34px] max-sm:[&>p:last-child]:font-semibold max-sm:[&>p:last-child]:tracking-[-0.02em]'
          : 'min-w-0'
      "
    />
  </div>
</template>
