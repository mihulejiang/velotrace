<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQuery } from '@tanstack/vue-query'
import { motion } from 'motion-v'
import { Trophy } from '@lucide/vue'

import type { ActivityType } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'

import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { queryKeys } from '@/services/queryKeys'
import { fetchEddington } from '@/features/summary/services/summary'

const props = defineProps<{
  /** Optional single ride type; `null` counts every ride type. */
  type: ActivityType | null
  units: Units
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

const query = useQuery({
  queryKey: computed(() => queryKeys.activities.eddington({ type: props.type })),
  queryFn: ({ signal }) => fetchEddington(props.type, signal),
  staleTime: 5 * 60_000,
})

const score = computed(() => {
  const data = query.data.value
  if (!data) return null
  return props.units === 'imperial' ? data.mi : data.km
})
const unit = computed(() => unitLabel(props.units === 'imperial' ? 'mi' : 'km'))
const progress = computed(() =>
  score.value ? Math.min(1, score.value.daysAtNext / score.value.nextTarget) : 0,
)

// Chart: days with at least n units (bars) against the line days = n; E is where they cross.
const W = 640
const H = 150
const chart = computed(() => {
  const s = score.value
  if (!s || s.daysAtLeast.length === 0) return null
  const n = s.daysAtLeast.length
  const top = Math.max(n, ...s.daysAtLeast)
  const barW = W / n
  const y = (v: number) => H - (v / top) * (H - 6)
  return {
    bars: s.daysAtLeast.map((days, i) => ({
      x: i * barW + barW * 0.12,
      y: y(days),
      w: barW * 0.76,
      h: H - y(days),
      reached: i + 1 <= s.number,
      current: i + 1 === s.number,
    })),
    diagonal: `M0,${y(0)} L${W},${y(n)}`,
  }
})
</script>

<template>
  <Card class="flex flex-col gap-3">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex items-center gap-2">
        <Trophy class="size-4 text-effort" aria-hidden="true" />
        <h2 class="text-item-title">{{ t('summary.eddington.title') }}</h2>
      </div>
      <p class="max-w-md text-hint">{{ t('summary.eddington.explain') }}</p>
    </div>

    <div v-if="query.isPending.value" class="flex flex-col gap-2" aria-busy="true">
      <Skeleton class="h-10 w-32" />
      <Skeleton class="h-32 w-full" />
    </div>

    <template v-else-if="score">
      <div class="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-end">
        <div>
          <p
            class="text-[2.75rem] leading-none font-semibold tracking-tight tabular-nums text-effort"
          >
            {{ score.number }}<span class="ms-1 text-hint font-normal">{{ unit }}</span>
          </p>
          <p class="mt-1 text-hint">
            {{ t('summary.eddington.meaning', { n: score.number, unit }) }}
          </p>
        </div>
        <div class="flex flex-col gap-1.5">
          <div class="flex items-center justify-between text-hint">
            <span>{{
              t('summary.eddington.next', { next: score.nextTarget, unit, days: score.daysNeeded })
            }}</span>
            <span class="tabular-nums">{{ score.daysAtNext }} / {{ score.nextTarget }}</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-muted">
            <motion.div
              class="h-full rounded-full bg-effort"
              :initial="{ width: '0%' }"
              :animate="{ width: `${Math.round(progress * 100)}%` }"
              :transition="{ type: 'spring', bounce: 0.2, duration: 0.9 }"
            />
          </div>
        </div>
      </div>

      <svg
        v-if="chart"
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        class="h-36 w-full"
        role="img"
        :aria-label="t('summary.eddington.chartLabel', { n: score.number, unit })"
      >
        <rect
          v-for="(bar, i) in chart.bars"
          :key="i"
          :x="bar.x"
          :y="bar.y"
          :width="bar.w"
          :height="bar.h"
          rx="2"
          :class="
            bar.current
              ? 'fill-effort'
              : bar.reached
                ? 'fill-effort/45'
                : 'fill-muted-foreground/25'
          "
        />
        <path
          :d="chart.diagonal"
          fill="none"
          class="stroke-foreground/60"
          stroke-width="1.5"
          stroke-dasharray="5 4"
          vector-effect="non-scaling-stroke"
        />
      </svg>
      <div class="flex justify-between text-caption tabular-nums">
        <span>1 {{ unit }}</span>
        <span>{{ t('summary.eddington.axis') }}</span>
        <span>{{ score.daysAtLeast.length }} {{ unit }}</span>
      </div>
    </template>
  </Card>
</template>
