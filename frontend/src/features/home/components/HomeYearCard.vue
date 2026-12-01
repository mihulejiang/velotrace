<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ChevronRight } from '@lucide/vue'

import type { Units } from '@/features/activities/utils/format'

import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import CountUp from '@/features/summary/components/CountUp.vue'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import { MARATHON_M } from '@/features/summary/utils/dashboard'
import { currentYear, monthNameLabel } from '@/features/summary/utils/period'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  /** The viewer's unit system. */
  units: Units
}>()

const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()

const year = currentYear()
const thisMonth = new Date().getMonth() + 1
const query = useActivitySummaryQuery('year', { year, type: null })
const summary = computed(() => query.data.value ?? null)

const imperial = computed(() => props.units === 'imperial')
const dist = (m: number) => (imperial.value ? kmToMiles(m / 1000) : m / 1000)
const unit = computed(() => unitLabel(imperial.value ? 'mi' : 'km'))

/** Month bars up to this month, as a share of the busiest month. */
const bars = computed(() => {
  const rows = (summary.value?.breakdown ?? []).filter((r) => r.bucket <= thisMonth)
  const top = Math.max(1, ...rows.map((r) => r.totalDistance))
  return rows.map((r) => ({
    month: r.bucket,
    pct: r.totalDistance > 0 ? Math.max(4, (r.totalDistance / top) * 100) : 0,
    current: r.bucket === thisMonth,
    title: `${monthNameLabel(r.bucket, locale.value, 'short')} ${formatFixed(dist(r.totalDistance), 1)} ${unit.value}`,
  }))
})

const totals = computed(() => summary.value?.totals ?? null)
</script>

<template>
  <Card class="flex flex-col gap-4">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-section-heading font-semibold">{{ t('home.year.title', { year }) }}</h2>
      <RouterLink
        :to="{ name: 'summary', query: { viewType: 'year', year: String(year) } }"
        class="inline-flex items-center gap-0.5 text-hint hover:text-foreground"
      >
        {{ t('home.stats.viewSummary') }}
        <ChevronRight class="size-3.5" aria-hidden="true" />
      </RouterLink>
    </div>

    <div v-if="!totals" class="flex flex-col gap-2" aria-busy="true">
      <Skeleton class="h-10 w-36" />
      <Skeleton class="h-16 w-full" />
    </div>

    <template v-else>
      <div>
        <p class="flex items-baseline gap-1.5">
          <CountUp :value="dist(totals.totalDistance)" :digits="1" class="text-kpi" />
          <span class="text-unit">{{ unit }}</span>
        </p>
        <p class="mt-1.5 text-hint">
          {{
            t('home.year.note', {
              rides: totals.activityCount,
              hours: formatFixed(totals.totalDuration / 3600, 1),
              marathons: formatFixed(totals.totalDistance / MARATHON_M, 1),
            })
          }}
        </p>
      </div>

      <div class="flex h-16 items-end gap-1" role="img" :aria-label="t('home.year.chartLabel')">
        <span
          v-for="bar in bars"
          :key="bar.month"
          class="flex h-full flex-1 items-end"
          :title="bar.title"
        >
          <span
            class="w-full rounded-t-[3px] transition-[height] duration-700"
            :class="
              bar.pct === 0
                ? 'h-0.5 bg-foreground/10'
                : bar.current
                  ? 'bg-linear-to-b from-primary to-primary/40'
                  : 'bg-linear-to-b from-foreground/25 to-foreground/5'
            "
            :style="bar.pct > 0 ? { height: `${bar.pct}%` } : undefined"
          />
        </span>
      </div>
    </template>
  </Card>
</template>
