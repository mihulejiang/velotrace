<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import type { Units } from '@/features/activities/utils/format'
import type { SummaryBreakdownRow, SummaryViewType } from '@/features/summary/types'

import { Card } from '@/components/ui/card'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { relativeChange, trendInsights, visibleBuckets } from '@/features/summary/utils/dashboard'
import { bucketLabel } from '@/features/summary/utils/period'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'

const props = defineProps<{
  rows: SummaryBreakdownRow[]
  viewType: SummaryViewType
  units: Units
}>()

/** Index of the highlighted bucket; clicking a bar moves it. */
const focus = defineModel<number>('focus', { required: true })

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
const visible = computed(() => visibleBuckets(props.rows))
const max = computed(() => {
  const top = Math.max(0, ...props.rows.map((r) => r.totalDistance))
  // Headroom for the value labels above the tallest bar.
  return top > 0 ? top * 1.12 : 1
})
const hovered = ref<number | null>(null)

/** Height of a bar as a share of the plot (a sliver for empty buckets). */
const heightPct = (m: number) => (m > 0 ? Math.max(2, (m / max.value) * 100) : 0)

interface Chip {
  key: string
  head: string
  text: string
  accent: boolean
}

const chips = computed<Chip[]>(() => {
  const out: Chip[] = []
  const { peak, low, peakShare } = insights.value
  if (peak >= 0) {
    out.push({
      key: 'peak',
      head: `${label(peak)} ${fmt(props.rows[peak]!.totalDistance)} ${unit.value}`,
      text: t('summary.dash.trend.peak', { share: Math.round(peakShare * 100) }),
      accent: peak === focus.value,
    })
  }
  if (low >= 0 && low !== peak) {
    out.push({
      key: 'low',
      head: `${label(low)} ${fmt(props.rows[low]!.totalDistance)} ${unit.value}`,
      text: t('summary.dash.trend.low', { n: props.rows[low]!.activityCount }),
      accent: low === focus.value,
    })
  }
  const f = focus.value
  const row = props.rows[f]
  const prev = props.rows[f - 1]
  // The selected bucket gets its own chip unless it is already the peak or the low.
  if (row && row.totalDistance > 0 && f !== peak && f !== low) {
    const change = prev ? relativeChange(row.totalDistance, prev.totalDistance) : null
    out.push({
      key: 'focus',
      head: `${label(f)} ${fmt(row.totalDistance)} ${unit.value}`,
      text:
        change === null
          ? t('summary.dash.trend.focusNoPrev')
          : t('summary.dash.trend.focus', {
              change: `${change >= 0 ? '+' : '−'}${Math.round(Math.abs(change) * 100)}%`,
            }),
      accent: true,
    })
  }
  return out
})

const subtitle = computed(() => {
  const { peak, averageM } = insights.value
  if (peak < 0 || props.rows.length === 0) return ''
  return t('summary.dash.trend.subtitle', {
    range: `${label(visible.value[0]!)} — ${label(visible.value[visible.value.length - 1]!)}`,
    peak: `${label(peak)} ${fmt(props.rows[peak]!.totalDistance)}`,
    avg: fmt(averageM),
    unit: unit.value,
  })
})
</script>

<template>
  <Card
    padding="none"
    class="dash-rise flex min-w-0 flex-col gap-4 p-5"
    :style="{ animationDelay: '120ms' }"
  >
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <h2 class="text-section-heading font-semibold">{{ t('summary.dash.trend.title') }}</h2>
        <p class="mt-1 truncate text-hint">{{ subtitle }}</p>
      </div>
      <div class="flex items-center gap-3 text-hint">
        <span class="flex items-center gap-1.5">
          <span class="size-2 rounded-full bg-foreground/25" />{{
            t('summary.dash.trend.legendPast')
          }}
        </span>
        <span class="flex items-center gap-1.5">
          <span class="size-2 rounded-full bg-primary" />{{ t('summary.dash.trend.legendFocus') }}
        </span>
        <span class="flex items-center gap-1.5">
          <span class="w-3 border-t border-dashed border-primary/70" />{{
            t('summary.dash.trend.legendAvg')
          }}
        </span>
      </div>
    </div>

    <div class="relative mt-1 h-52">
      <!-- Average line across the plot, labelled at its right end. -->
      <div
        v-if="insights.averageM > 0"
        class="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-primary/45 transition-[bottom] duration-500"
        :style="{
          bottom: `calc(22px + (100% - 44px) * ${heightPct(insights.averageM) / 100})`,
        }"
      >
        <span
          class="absolute -top-4 right-0 text-[10px] font-medium text-primary/80 tabular-nums"
          >{{ fmt(insights.averageM) }}</span
        >
      </div>
      <div class="flex h-full items-end gap-1.5 sm:gap-2.5">
        <button
          v-for="i in visible"
          :key="rows[i]!.bucket"
          type="button"
          class="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5 outline-none"
          :aria-label="`${label(i, 'long')} ${fmt(rows[i]!.totalDistance)} ${unit}`"
          :aria-pressed="focus === i"
          @click="focus = i"
          @mouseenter="hovered = i"
          @mouseleave="hovered = null"
          @focus="hovered = i"
          @blur="hovered = null"
        >
          <span
            class="h-4 text-[11px] leading-4 font-medium tabular-nums transition-colors"
            :class="
              focus === i
                ? 'text-primary'
                : hovered === i
                  ? 'text-foreground'
                  : 'text-muted-foreground'
            "
          >
            {{ rows[i]!.totalDistance > 0 ? fmt(rows[i]!.totalDistance) : '' }}
          </span>
          <span class="relative flex w-full max-w-14 flex-1 items-end">
            <span
              class="dash-bar w-full rounded-t-md transition-[height,background-color,box-shadow] duration-500 ease-out"
              :class="[
                focus === i ? 'dash-bar-focus' : hovered === i ? 'dash-bar-hover' : 'dash-bar-past',
                rows[i]!.totalDistance > 0 ? '' : 'dash-bar-empty',
              ]"
              :style="{
                height: `${heightPct(rows[i]!.totalDistance)}%`,
                animationDelay: `${(i - visible[0]!) * 35}ms`,
              }"
            />
          </span>
          <span
            class="h-4 truncate text-[11px] leading-4 transition-colors"
            :class="focus === i ? 'font-semibold text-foreground' : 'text-muted-foreground'"
          >
            {{ label(i) }}
          </span>
        </button>
      </div>
    </div>

    <div v-if="chips.length > 0" class="grid gap-2 sm:grid-cols-3">
      <div
        v-for="chip in chips"
        :key="chip.key"
        class="flex min-w-0 items-center gap-2 rounded-xl border border-(--surface-border) bg-foreground/[0.025] px-3 py-2"
      >
        <span
          class="h-5 w-0.5 shrink-0 rounded-full"
          :class="chip.accent ? 'bg-primary' : 'bg-foreground/25'"
        />
        <p class="min-w-0 truncate text-[12px]">
          <span class="font-semibold tabular-nums">{{ chip.head }}</span>
          <span class="ms-1.5 text-muted-foreground">{{ chip.text }}</span>
        </p>
      </div>
    </div>
  </Card>
</template>

<style scoped>
.dash-bar {
  animation: dash-grow 0.7s cubic-bezier(0.2, 0.8, 0.2, 1) both;
  transform-origin: bottom;
}

.dash-bar-past {
  background-image: linear-gradient(
    180deg,
    color-mix(in oklab, var(--foreground) 22%, transparent),
    color-mix(in oklab, var(--foreground) 5%, transparent)
  );
}

.dash-bar-hover {
  background-image: linear-gradient(
    180deg,
    color-mix(in oklab, var(--foreground) 34%, transparent),
    color-mix(in oklab, var(--foreground) 8%, transparent)
  );
}

.dash-bar-focus {
  background-image: linear-gradient(
    180deg,
    var(--primary),
    color-mix(in oklab, var(--primary) 35%, transparent)
  );
  box-shadow: 0 0 24px -4px color-mix(in oklab, var(--primary) 55%, transparent);
}

.dash-bar-empty {
  height: 2px !important;
  border-radius: 1px;
  background: color-mix(in oklab, var(--foreground) 10%, transparent);
  box-shadow: none;
}

@keyframes dash-grow {
  from {
    transform: scaleY(0);
  }
}
</style>
