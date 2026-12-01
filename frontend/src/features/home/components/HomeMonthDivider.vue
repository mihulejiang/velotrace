<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { Units } from '@/features/activities/utils/format'

import { useUnitFormat } from '@/composables/useUnitFormat'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import { monthLabel, monthStart } from '@/features/summary/utils/period'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  /** The month, `YYYY-MM`. */
  month: string
  /** The viewer's unit system. */
  units: Units
}>()

const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()

// The whole month's totals, not just the rides loaded so far in the feed.
const query = useActivitySummaryQuery('month', () => ({
  date: monthStart(props.month),
  type: null,
}))
const totals = computed(() => query.data.value?.totals ?? null)

const label = computed(() => monthLabel(`${props.month}-01`, locale.value))
const summary = computed(() => {
  const tot = totals.value
  if (!tot) return ''
  const imperial = props.units === 'imperial'
  const dist = imperial ? kmToMiles(tot.totalDistance / 1000) : tot.totalDistance / 1000
  return t('home.feed.monthSummary', {
    rides: tot.activityCount,
    distance: formatFixed(dist, 1),
    unit: unitLabel(imperial ? 'mi' : 'km'),
  })
})
</script>

<template>
  <div class="flex items-center gap-3 pt-2 pb-0.5">
    <span class="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
    <h2 class="text-[13px] font-semibold tracking-wide">{{ label }}</h2>
    <span class="text-hint tabular-nums">{{ summary }}</span>
    <span class="h-px flex-1 bg-(--surface-border)" aria-hidden="true" />
  </div>
</template>
