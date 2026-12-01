<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ChevronRight } from '@lucide/vue'

import type { ActivityStats } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'

import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatDistance, formatHmsDuration } from '@/features/activities/utils/format'

const props = defineProps<{
  /** This week's per-sport stats. */
  weekStats: ActivityStats | undefined
  /** This month's per-sport stats. */
  monthStats: ActivityStats | undefined
  /** The viewer's unit system. */
  units: Units
  /** Whether the underlying stats queries are still loading. */
  isLoading?: boolean
}>()

const { t } = useI18n()
const { unitLabel } = useUnitFormat()

/** This week's and this month's cycling distance and moving time. */
const rows = computed(() =>
  [
    { key: 'week', labelKey: 'home.stats.thisWeek', stats: props.weekStats?.bike },
    { key: 'month', labelKey: 'home.stats.thisMonth', stats: props.monthStats?.bike },
  ].map((row) => ({
    key: row.key,
    labelKey: row.labelKey,
    distance: formatDistance(row.stats?.distance ?? 0, 'ride', props.units),
    time: row.stats?.time ? formatHmsDuration(row.stats.time) : null,
  })),
)
</script>

<template>
  <Card class="flex flex-col gap-4">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-section-heading font-semibold">{{ t('home.stats.title') }}</h2>
      <RouterLink
        :to="{ name: 'summary' }"
        class="inline-flex items-center gap-0.5 text-hint hover:text-foreground"
      >
        {{ t('home.stats.viewSummary') }}
        <ChevronRight class="size-3.5" aria-hidden="true" />
      </RouterLink>
    </div>

    <div v-if="isLoading" class="grid grid-cols-2 gap-3" aria-busy="true">
      <div v-for="n in 2" :key="n" class="space-y-2">
        <Skeleton class="h-3 w-12" />
        <Skeleton class="h-8 w-24" />
      </div>
    </div>

    <dl
      v-else
      class="grid grid-cols-2 overflow-hidden rounded-xl border border-(--surface-border) bg-foreground/[0.02]"
    >
      <div
        v-for="(row, i) in rows"
        :key="row.key"
        class="flex min-w-0 flex-col gap-1.5 px-3.5 py-3"
        :class="i > 0 && 'border-s border-(--surface-border)'"
      >
        <dt class="text-eyebrow">{{ t(row.labelKey) }}</dt>
        <dd class="flex items-baseline gap-1">
          <span class="text-[26px] leading-none font-semibold tracking-tight tabular-nums">{{
            row.distance.value
          }}</span>
          <span v-if="row.distance.unit" class="text-unit">{{ unitLabel(row.distance.unit) }}</span>
        </dd>
        <dd class="h-4 text-hint tabular-nums">{{ row.time ?? '' }}</dd>
      </div>
    </dl>
  </Card>
</template>
