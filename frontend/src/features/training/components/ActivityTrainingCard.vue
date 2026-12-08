<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { Activity } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { queryKeys } from '@/services/queryKeys'
import PowerCurveChart from '@/features/training/components/PowerCurveChart.vue'
import {
  fetchActivityPowerCurve,
  fetchPowerCurve,
  fetchTrainingLoad,
} from '@/features/training/services/training'
import { rideDateWindow, windowStart } from '@/features/training/utils/trainingWindow'

const props = defineProps<{
  activityId: string
  /** The ride's start time, as the activity carries it. */
  startTime: string
  /** Whether the caller owns the ride: training load and the 90-day comparison are the owner's own. */
  isOwner: boolean
}>()

const { t } = useI18n()

const curve = useQuery({
  queryKey: computed(() => queryKeys.activities.activityPowerCurve(props.activityId)),
  queryFn: ({ signal }) => fetchActivityPowerCurve(props.activityId, signal),
  staleTime: 5 * 60_000,
})

const rideWindow = computed(() => rideDateWindow(props.startTime))
const load = useQuery({
  queryKey: computed(() => queryKeys.activities.trainingLoad(rideWindow.value)),
  queryFn: ({ signal }) => fetchTrainingLoad(rideWindow.value, signal),
  enabled: computed(() => props.isOwner),
  staleTime: 5 * 60_000,
})
const ride = computed(
  () => load.data.value?.rides.find((r) => r.activityId === props.activityId) ?? null,
)

const bestStart = windowStart(90)
const best = useQuery({
  queryKey: queryKeys.activities.powerCurve({ startDate: bestStart }),
  queryFn: ({ signal }) => fetchPowerCurve({ startDate: bestStart }, signal),
  enabled: computed(() => props.isOwner && (curve.data.value?.length ?? 0) > 0),
  staleTime: 5 * 60_000,
})

const curves = computed(() => {
  const own = curve.data.value ?? []
  const others = props.isOwner && best.data.value ? [best.data.value.points] : []
  return [own, ...others]
})
const hasError = computed(() => curve.isError.value || (props.isOwner && load.isError.value))
function refetch(): void {
  if (curve.isError.value) void curve.refetch()
  if (props.isOwner && load.isError.value) void load.refetch()
}
const visible = computed(
  () =>
    hasError.value ||
    (curve.data.value?.length ?? 0) > 0 ||
    (props.isOwner && load.isSuccess.value),
)
</script>

<template>
  <Card v-if="visible" class="flex min-w-0 flex-col gap-3">
    <div class="flex items-center gap-2">
      <Activity class="size-4 text-info" aria-hidden="true" />
      <h3 class="text-card-heading">{{ t('training.activity.title') }}</h3>
    </div>

    <ErrorState
      v-if="hasError"
      :title="t('training.error.title')"
      :description="t('training.error.description')"
      @retry="refetch"
    >
      <template #action="{ retry }">
        <Button variant="outline" size="sm" @click="retry">{{ t('training.error.retry') }}</Button>
      </template>
    </ErrorState>

    <div v-if="isOwner && load.isSuccess.value" class="flex flex-wrap items-end gap-x-6 gap-y-2">
      <template v-if="ride">
        <div>
          <p class="text-caption">{{ t('training.activity.load') }}</p>
          <p class="text-2xl font-semibold tabular-nums text-effort">{{ Math.round(ride.load) }}</p>
        </div>
        <div v-if="ride.intensityFactor !== null">
          <p class="text-caption">{{ t('training.activity.intensity') }}</p>
          <p class="text-2xl font-semibold tabular-nums text-foreground">
            {{ ride.intensityFactor.toFixed(2) }}
          </p>
        </div>
        <p class="text-hint">
          {{ t('training.activity.source', { source: t(`training.load.source.${ride.source}`) }) }}
        </p>
      </template>
      <p v-else class="text-hint">
        {{ t('training.activity.noLoad') }}
        <RouterLink :to="{ name: 'settings-profile' }" class="underline underline-offset-2">
          {{ t('training.load.setInProfile') }}
        </RouterLink>
      </p>
    </div>

    <template v-if="(curve.data.value?.length ?? 0) > 0">
      <div class="flex items-center justify-between gap-2">
        <h4 class="text-meta font-medium text-foreground">
          {{ t('training.activity.curveTitle') }}
        </h4>
        <span class="flex items-center gap-3 text-caption">
          <span class="flex items-center gap-1">
            <span class="h-0.5 w-3 bg-effort" aria-hidden="true" />{{ t('training.curve.this') }}
          </span>
          <span v-if="curves.length > 1" class="flex items-center gap-1">
            <span
              class="h-0.5 w-3 border-t border-dashed border-muted-foreground"
              aria-hidden="true"
            />
            {{ t('training.curve.best') }}
          </span>
        </span>
      </div>
      <PowerCurveChart :curves="curves" />
    </template>
  </Card>
</template>
