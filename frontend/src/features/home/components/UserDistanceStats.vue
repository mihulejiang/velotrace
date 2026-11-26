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
const { formatMetric } = useUnitFormat()

/** This week's and this month's cycling distance and moving time. */
const rows = computed(() =>
  [
    { key: 'week', labelKey: 'home.stats.thisWeek', stats: props.weekStats?.bike },
    { key: 'month', labelKey: 'home.stats.thisMonth', stats: props.monthStats?.bike },
  ].map((row) => ({
    key: row.key,
    labelKey: row.labelKey,
    distance: formatMetric(formatDistance(row.stats?.distance ?? 0, 'ride', props.units)),
    time: row.stats?.time ? formatHmsDuration(row.stats.time) : null,
  })),
)
</script>

<template>
  <Card class="flex flex-col gap-3">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-card-heading">{{ t('home.stats.title') }}</h2>
      <RouterLink
        :to="{ name: 'summary' }"
        class="inline-flex items-center gap-0.5 text-caption hover:text-foreground"
      >
        {{ t('home.stats.viewSummary') }}
        <ChevronRight class="size-3.5" aria-hidden="true" />
      </RouterLink>
    </div>

    <div v-if="isLoading" class="grid grid-cols-2 gap-3" aria-busy="true">
      <div v-for="n in 2" :key="n" class="space-y-2">
        <Skeleton class="h-3 w-12" />
        <Skeleton class="h-6 w-20" />
      </div>
    </div>

    <dl v-else class="grid grid-cols-2 gap-3">
      <div v-for="row in rows" :key="row.key" class="flex min-w-0 flex-col gap-0.5">
        <dt class="text-caption">{{ t(row.labelKey) }}</dt>
        <dd class="text-item-title tabular-nums">{{ row.distance }}</dd>
        <dd v-if="row.time" class="text-hint tabular-nums">{{ row.time }}</dd>
      </div>
    </dl>
  </Card>
</template>
