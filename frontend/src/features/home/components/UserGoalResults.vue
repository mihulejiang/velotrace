<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Target, type LucideIcon } from '@lucide/vue'

import type { ActivityType } from '@/features/activities/types'
import type { GoalActivityType, GoalMetric, GoalProgress } from '@/features/goals/types'
import type { Units } from '@/features/activities/utils/format'
import type { UnitKey } from '@/i18n'

import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { formatNumber } from '@/utils/formatNumber'
import { activityTypeIcon } from '@/features/activities/utils/activityType'
import {
  formatDistance,
  formatElevation,
  formatHmsDuration,
} from '@/features/activities/utils/format'

const props = defineProps<{
  /** The viewer's per-goal progress for the current interval. */
  goals: GoalProgress[]
  /** The viewer's unit system. */
  units: Units
  /** Whether the goal-results query is still loading. */
  isLoading?: boolean
}>()

const { t } = useI18n()
const expanded = ref(false)
const { unitLabel, percent } = useUnitFormat()

/** Maps a goal's sport-level activity type to a representative activity type. */
const GOAL_ACTIVITY_TYPE: Record<GoalActivityType, ActivityType> = {
  run: 'run',
  bike: 'ride',
  swim: 'lap_swimming',
  walk: 'walk',
  strength: 'strength_training',
  cardio: 'cardio_training',
}

/** A goal prepared for display: localized labels, formatted values, and an icon. */
interface GoalRow {
  goalId: string
  icon: LucideIcon
  label: string
  metricLabel: string
  total: string
  target: string
  unit: string
  percentage: number
  reached: boolean
}

/** Formats one numeric value for the goal's metric (value only, no unit). */
function formatByMetric(value: number, goalType: GoalMetric, activityType: ActivityType): string {
  if (goalType === 'distance') {
    return formatDistance(value, activityType, props.units).value
  }
  if (goalType === 'elevation') {
    return formatElevation(value, props.units).value
  }
  if (goalType === 'duration') {
    return formatHmsDuration(value)
  }
  return formatNumber(value)
}

/** Resolves the unit shown after the total/target values, or `null` when unitless. */
function unitFor(goalType: GoalMetric, activityType: ActivityType): UnitKey | null {
  if (goalType === 'distance') {
    return formatDistance(0, activityType, props.units).unit
  }
  if (goalType === 'elevation') {
    return formatElevation(0, props.units).unit
  }
  if (goalType === 'calories') {
    return 'kcal'
  }
  return null
}

const rows = computed<GoalRow[]>(() =>
  props.goals.map((goal) => {
    const activityType = GOAL_ACTIVITY_TYPE[goal.activityType]
    const unitKey = unitFor(goal.goalType, activityType)
    return {
      goalId: goal.goalId,
      icon: activityTypeIcon(activityType),
      label: `${t(`settings.goals.activityType.${goal.activityType}`)} · ${t(`settings.goals.interval.${goal.interval}`)}`,
      metricLabel: t(`settings.goals.metric.${goal.goalType}`),
      total: formatByMetric(goal.total, goal.goalType, activityType),
      target: goal.target === null ? '—' : formatByMetric(goal.target, goal.goalType, activityType),
      unit: unitKey === null ? '' : unitLabel(unitKey),
      percentage: Math.round(goal.percentageCompleted),
      reached: goal.percentageCompleted >= 100,
    }
  }),
)

/** Clamps a completion percentage to the 0–100 bar range. */
function barWidth(percentage: number): string {
  return `${Math.min(100, Math.max(0, percentage))}%`
}
</script>

<template>
  <Card class="flex flex-col gap-3">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-section-heading font-semibold">{{ t('home.goals.title') }}</h2>
      <button
        v-if="rows.length > 1 && !isLoading"
        type="button"
        :aria-expanded="expanded"
        class="-my-2 inline-flex min-h-11 items-center gap-1 text-body text-primary lg:hidden"
        @click="expanded = !expanded"
      >
        {{
          expanded ? t('home.feed.showLess') : t('home.creation.moreGoals', { n: rows.length - 1 })
        }}<ChevronDown class="size-4" :class="expanded && 'rotate-180'" aria-hidden="true" />
      </button>
    </div>

    <!-- Loading -->
    <div v-if="isLoading" class="space-y-4" aria-busy="true">
      <div v-for="n in 3" :key="n" class="space-y-2">
        <Skeleton class="h-4 w-1/2" />
        <Skeleton class="h-2 w-full" />
      </div>
    </div>

    <!-- Empty -->
    <EmptyState
      v-else-if="rows.length === 0"
      :title="t('home.goals.empty.title')"
      :description="t('home.goals.empty.description')"
    >
      <template #icon>
        <Target class="size-8" aria-hidden="true" />
      </template>
    </EmptyState>

    <!-- Goal list -->
    <ul v-else class="space-y-4">
      <li
        v-for="(row, i) in rows"
        :key="row.goalId"
        :class="i > 0 && !expanded && 'max-lg:hidden'"
        class="space-y-1.5"
      >
        <div class="flex items-center gap-2">
          <component
            :is="row.icon"
            class="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span class="min-w-0 flex-1 truncate text-[13px] font-medium">{{ row.label }}</span>
          <span class="text-[12px] font-semibold tabular-nums">{{ percent(row.percentage) }}</span>
        </div>

        <div class="h-1.5 w-full overflow-hidden rounded-full bg-foreground/6">
          <div
            class="h-full rounded-full motion-safe:transition-[width]"
            :class="row.reached ? 'bg-goal' : 'bg-linear-to-r from-primary/45 to-primary'"
            :style="{ width: barWidth(row.percentage) }"
          />
        </div>

        <p class="text-hint">
          {{ row.metricLabel }}: {{ row.total }} / {{ row.target
          }}<span v-if="row.unit"> {{ row.unit }}</span>
        </p>
      </li>
    </ul>
  </Card>
</template>
