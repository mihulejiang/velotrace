<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import type { Units } from '@/features/activities/utils/format'
import type { SummaryBreakdownRow, SummaryViewType } from '@/features/summary/types'

import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { trendInsights, visibleBuckets } from '@/features/summary/utils/dashboard'
import { bucketLabel } from '@/features/summary/utils/period'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  rows: SummaryBreakdownRow[]
  viewType: SummaryViewType
  units: Units
  focus: number
}>()

// A tap on the default highlighted bar is still an explicit drill-down.
const emit = defineEmits<{ 'update:focus': [index: number] }>()

const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()

const unit = computed(() => unitLabel(props.units === 'imperial' ? 'mi' : 'km'))
const dist = (m: number) => (props.units === 'imperial' ? kmToMiles(m / 1000) : m / 1000)
const fmt = (m: number) => formatFixed(dist(m), m >= 100_000 ? 0 : 1)

const label = (i: number, width: 'long' | 'short' = 'short') =>
  bucketLabel(
    props.viewType,
    props.rows[i]!.bucket,
    locale.value,
    (n) => t('summary.breakdown.weekNumber', { number: n }),
    width,
  )

const insights = computed(() => trendInsights(props.rows))
/** The ridden stretch of buckets (at least six), so empty months do not fill the chart. */
const visible = computed(() => visibleBuckets(props.rows, props.viewType === 'week' ? 7 : 6))
const max = computed(() => {
  const top = Math.max(0, ...props.rows.map((r) => r.totalDistance))
  // Headroom for the value labels above the tallest bar.
  return top > 0 ? top * 1.12 : 1
})

/** Height of a bar as a share of the plot (a sliver for empty buckets). */
const heightPct = (m: number) => (m > 0 ? Math.max(2, (m / max.value) * 100) : 0)

const highlights = computed(() => {
  const { peak, low, peakShare } = insights.value
  return [
    { index: peak, text: t('summary.dash.trend.peak', { share: Math.round(peakShare * 100) }) },
    ...(low !== peak && low >= 0
      ? [{ index: low, text: t('summary.dash.trend.low', { n: props.rows[low]!.activityCount }) }]
      : []),
  ].filter(({ index }) => index >= 0)
})
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-3 sm:p-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-item-title">{{ t('summary.dash.trend.title') }}</h2>
      <div class="flex flex-wrap items-center gap-3 text-hint">
        <span class="flex items-center gap-1.5">
          <span class="size-2 rounded-full bg-primary" />{{ t('summary.dash.trend.legendFocus') }}
        </span>
        <span class="flex items-center gap-1.5 tabular-nums">
          <span class="w-3 border-t border-dashed border-primary/70" />{{
            t('summary.dash.trend.legendAvg')
          }}
          {{ fmt(insights.averageM) }} {{ unit }}
        </span>
      </div>
    </div>

    <div class="flex flex-1 overflow-x-auto">
      <div class="relative flex min-h-44 flex-1 items-end gap-1 sm:min-h-48 sm:gap-2">
        <div
          v-if="insights.averageM > 0"
          class="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-primary/55 transition-[bottom] duration-200 motion-reduce:transition-none"
          :style="{
            bottom: `calc(22px + (100% - 44px) * ${heightPct(insights.averageM) / 100})`,
          }"
        />
        <button
          v-for="i in visible"
          :key="rows[i]!.bucket"
          type="button"
          class="group flex min-w-8 flex-1 flex-col items-center justify-end gap-1.5 self-stretch rounded-input focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
          :class="viewType === 'month' && 'min-w-10 sm:min-w-12'"
          :aria-label="`${label(i, 'long')} ${fmt(rows[i]!.totalDistance)} ${unit}`"
          :aria-pressed="focus === i"
          @click="emit('update:focus', i)"
        >
          <span
            class="h-4 text-micro leading-4 font-medium text-muted-foreground tabular-nums transition-colors group-hover:text-foreground group-aria-pressed:text-primary"
          >
            {{ rows[i]!.totalDistance > 0 ? fmt(rows[i]!.totalDistance) : '' }}
          </span>
          <span class="flex w-full max-w-14 flex-1 items-end">
            <span
              class="w-full rounded-t-md bg-foreground/20 transition-[height,background-color] duration-200 group-hover:bg-foreground/35 group-aria-pressed:bg-primary motion-reduce:transition-none"
              :class="rows[i]!.totalDistance <= 0 && 'min-h-0.5'"
              :style="{ height: `${heightPct(rows[i]!.totalDistance)}%` }"
            />
          </span>
          <span
            class="h-4 text-micro leading-4 whitespace-nowrap text-muted-foreground transition-colors group-aria-pressed:font-medium group-aria-pressed:text-foreground"
          >
            {{ label(i) }}
          </span>
        </button>
      </div>
    </div>

    <div class="grid grid-cols-2 gap-2 border-t pt-2">
      <button
        v-for="item in highlights"
        :key="item.index"
        type="button"
        class="flex flex-wrap items-baseline gap-x-2 rounded-input p-1 text-start text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        :aria-pressed="focus === item.index"
        @click="emit('update:focus', item.index)"
      >
        <span class="font-medium tabular-nums" :class="focus === item.index && 'text-primary'">
          {{ label(item.index) }} {{ fmt(rows[item.index]!.totalDistance) }} {{ unit }}
        </span>
        <span class="text-muted-foreground">{{ item.text }}</span>
      </button>
    </div>
  </Card>
</template>
