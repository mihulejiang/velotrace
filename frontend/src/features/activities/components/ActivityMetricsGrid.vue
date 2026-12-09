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

/** Whether distance leads as the phone hero figure, spanning its own row. */
const hasHero = computed(() => tiles.value[0]?.key === 'distance')

/** Four figures under the hero split two by two on phones instead of leaving one alone on a row. */
const phonePairs = computed(() => hasHero.value && tiles.value.length === 5)
</script>

<template>
  <!-- Phones: distance leads as the hero figure, the rest sit three (or, for four, two) to a row beneath it. -->
  <div
    class="grid grid-cols-3 gap-x-3 gap-y-3 sm:gap-y-2 lg:grid-cols-3"
    :class="{ 'max-sm:grid-cols-2': phonePairs }"
  >
    <MetricPill
      v-for="(tile, index) in tiles"
      :key="tile.key"
      :label="t(tile.labelKey)"
      :value="tile.value"
      :unit="tile.unit ? unitLabel(tile.unit) : undefined"
      :accent="tile.accent"
      :class="
        index === 0 && hasHero
          ? 'max-sm:col-span-full max-sm:[&>p:last-child]:text-[34px] max-sm:[&>p:last-child]:font-semibold max-sm:[&>p:last-child]:tracking-[-0.02em]'
          : 'min-w-0'
      "
    />
  </div>
</template>
