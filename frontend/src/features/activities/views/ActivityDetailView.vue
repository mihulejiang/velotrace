<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft,
  Bike,
  ChevronLeft,
  Clapperboard,
  ImageDown,
  LayoutGrid,
  Scissors,
} from '@lucide/vue'

import type { ActivityOwner } from '@/features/activities/types'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useToasts } from '@/composables/useToasts'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import {
  buildVelocutActivityAppPath,
  buildVelocutActivityUrl,
  openDesktopVelocut,
  openDesktopVeloRealm,
  useVelocutInstalled,
  useVelocutUrl,
  useVeloRealmInstalled,
} from '@/services/runtime'
import ActivityDetailHeader from '@/features/activities/components/ActivityDetailHeader.vue'
import ActivityGallery from '@/features/activities/components/ActivityGallery.vue'
import ActivityGearCard from '@/features/activities/components/ActivityGearCard.vue'
import ActivityGradeCard from '@/features/activities/components/ActivityGradeCard.vue'
import ActivityHrZones from '@/features/activities/components/ActivityHrZones.vue'
import ActivityLapsTable from '@/features/activities/components/ActivityLapsTable.vue'
import ActivityMetricsGrid from '@/features/activities/components/ActivityMetricsGrid.vue'
import ActivityElevationProfile from '@/features/activities/components/ActivityElevationProfile.vue'
import ActivityPowerZones from '@/features/activities/components/ActivityPowerZones.vue'
import ActivityTrainingCard from '@/features/training/components/ActivityTrainingCard.vue'
import ActivityPrivacyAlerts from '@/features/activities/components/ActivityPrivacyAlerts.vue'
import ActivitySegmentStrip from '@/features/activities/components/ActivitySegmentStrip.vue'
import ActivityStreamChart from '@/features/activities/components/ActivityStreamChart.vue'
import ActivityTrackAnalysis from '@/features/activities/components/ActivityTrackAnalysis.vue'
import ActivityWorkoutSets from '@/features/activities/components/ActivityWorkoutSets.vue'
import {
  useActivityExerciseTitlesQuery,
  useActivityLapsQuery,
  useActivityOwnerQuery,
  useActivityQuery,
  useActivitySetsQuery,
  useActivityStreamsQuery,
  useActivityWorkoutStepsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import {
  buildMetricVisibility,
  canViewField,
  isActivityOwner,
  streamMetricVisibility,
} from '@/features/activities/utils/privacy'
import { extractHrZones } from '@/features/activities/utils/hrZones'
import {
  buildStreamCharts,
  extractTrackPoints,
  visibleTrackStreams,
} from '@/features/activities/utils/streams'
import {
  buildAlignedTrack,
  buildChartTrack,
  computeGradeSummary,
  computePowerZones,
  summarizeTrackMetrics,
} from '@/features/activities/utils/trackTelemetry'
import { computeSegmentStats } from '@/features/activities/utils/trackSegment'
import { isUuid } from '@/utils/validation'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const toasts = useToasts()
const { unitLabel } = useUnitFormat()
const { data: currentUser } = useCurrentUser()
const units = useDisplayUnits()
const velocutOrigin = useVelocutUrl()
const velocutInstalled = useVelocutInstalled()
const launchingVelocut = ref(false)
const veloRealmInstalled = useVeloRealmInstalled()
const launchingVeloRealm = ref(false)

/** Navigates back when in-app history exists; otherwise falls back to the home feed. */
function goBack(): void {
  if (window.history.state?.back) {
    router.back()
  } else {
    void router.push({ name: 'home' })
  }
}

const activityId = computed(() => {
  const raw = route.params.id
  return typeof raw === 'string' && isUuid(raw) ? raw.toLowerCase() : null
})

// `isLoading` (not `isPending`) so a malformed id, whose query never runs, shows not-found instead of the skeleton.
const { data: activity, isLoading, isError, refetch } = useActivityQuery(activityId)

const activityLoaded = computed(() => !!activity.value)
const { data: streams } = useActivityStreamsQuery(activityId, activityLoaded)
const { data: laps } = useActivityLapsQuery(activityId, activityLoaded)

const currentUserId = computed(() => currentUser.value?.id ?? null)

// Only the owner manages gear; non-owners (incl. public viewers) never see the
// gear card.
const isOwner = computed(
  () => !!activity.value && isActivityOwner(activity.value, currentUserId.value),
)

/** VeloCut link for the owner's ride; VeloCut reads the ride with the owner's API key, so others get none. */
const velocutUrl = computed(() =>
  activity.value && isOwner.value
    ? buildVelocutActivityUrl(velocutOrigin.value, activity.value.id)
    : null,
)
/** Cold-start launch fallback when VeloCut is installed on desktop but not currently running. */
const canLaunchVelocut = computed(
  () => !!activity.value && isOwner.value && !velocutUrl.value && velocutInstalled.value,
)

async function openInVelocut(): Promise<void> {
  if (!activity.value || launchingVelocut.value) return
  launchingVelocut.value = true
  try {
    const launched = await openDesktopVelocut(buildVelocutActivityAppPath(activity.value.id))
    if (!launched) {
      toasts.error(t('activities.openInVelocutError'))
    }
  } finally {
    launchingVelocut.value = false
  }
}

async function replayInVeloRealm(): Promise<void> {
  if (!activity.value || launchingVeloRealm.value) return
  launchingVeloRealm.value = true
  try {
    const launched = await openDesktopVeloRealm(activity.value.id)
    if (!launched) {
      toasts.error(t('activities.openInVeloRealmError'))
    }
  } finally {
    launchingVeloRealm.value = false
  }
}

const ownerQuery = useActivityOwnerQuery(activity)
const owner = computed<ActivityOwner | null>(() => {
  if (!activity.value) {
    return null
  }
  // Self: build the identity from the cached current user.
  if (currentUser.value && isActivityOwner(activity.value, currentUserId.value)) {
    return {
      name: currentUser.value.name,
      username: currentUser.value.username,
      avatarUrl: currentUser.value.avatarUrl,
    }
  }
  // Other viewers (authenticated or public): the fetched owner, or null when
  // the "show user info on public links" setting withholds it.
  return ownerQuery.data.value ?? null
})

const metricVisibility = computed(() =>
  activity.value ? buildMetricVisibility(activity.value, currentUserId.value) : null,
)

const trackPoints = computed(() => extractTrackPoints(streams.value ?? []))
// Gate the original streams first so hidden sensor values and timestamps never enter chart data.
const visibleStreams = computed(() => {
  if (!activity.value) return []
  const canView = streamMetricVisibility(activity.value, currentUserId.value)
  return visibleTrackStreams(streams.value ?? [], canView)
})
const alignedTrack = computed(() => buildAlignedTrack(visibleStreams.value, activity.value))
const chartTrack = computed(() => buildChartTrack(alignedTrack.value, visibleStreams.value))
const activeTrackIndex = ref<number | null>(null)
/** Track index range dragged out on the profile or a metric chart. */
const selection = ref<[number, number] | null>(null)
const segmentStats = computed(() =>
  selection.value
    ? computeSegmentStats(
        chartTrack.value.points,
        selection.value[0],
        selection.value[1],
        visibleStreams.value,
      )
    : null,
)
const chartSummary = computed(
  () =>
    segmentStats.value ??
    summarizeTrackMetrics(
      chartTrack.value.points,
      visibleStreams.value,
      selection.value,
      activity.value,
    ),
)
const detailTab = ref('analysis')
// Active tab when both laps and workout sets are available (v1's pill switch).
const splitsTab = ref('laps')

watch(activityId, () => {
  selection.value = null
  activeTrackIndex.value = null
  detailTab.value = 'analysis'
  splitsTab.value = 'laps'
})
const showMap = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideMap', currentUserId.value) &&
    trackPoints.value.length > 0,
)
const hasGpsRoute = computed(() => trackPoints.value.length > 0)
/** Indoor-replay action in desktop mode when VeloRealm is installed and the activity carries a GPS route. */
const canReplayInVeloRealm = computed(
  () => !!activity.value && isOwner.value && hasGpsRoute.value && veloRealmInstalled.value,
)
const hasProfile = computed(
  () => showMap.value && alignedTrack.value.some((p) => p.elevationM !== null),
)
/** Map + profile render as linked track charts; without them the plain stream charts remain. */
const hasTrackAnalysis = computed(() => showMap.value && alignedTrack.value.length > 1)

const gradeSummary = computed(() => {
  if (!activity.value || !canViewField(activity.value, 'hideElevation', currentUserId.value)) {
    return null
  }
  return computeGradeSummary(alignedTrack.value)
})
const powerZoneData = computed(() => {
  if (!activity.value || !canViewField(activity.value, 'hidePower', currentUserId.value)) {
    return null
  }
  // The viewer's FTP only describes their own rides; anyone else's are scaled to an estimate.
  const ftp = isOwner.value ? (currentUser.value?.ftp ?? null) : null
  return computePowerZones(streams.value ?? [], activity.value, ftp)
})

const streamCharts = computed(() => {
  if (!activity.value) {
    return []
  }
  return buildStreamCharts(
    streams.value ?? [],
    activity.value,
    units.value,
    unitLabel,
    streamMetricVisibility(activity.value, currentUserId.value),
  )
})

const showLaps = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideLaps', currentUserId.value) &&
    (laps.value?.length ?? 0) > 0,
)

// Workout steps/sets. Fetched for every activity (like laps/streams); the
// section self-hides when there is no data, mirroring v1 which fetches these
// regardless of activity type and lets data presence drive display.
const { data: workoutSteps } = useActivityWorkoutStepsQuery(activityId, activityLoaded)
const { data: workoutSets } = useActivitySetsQuery(activityId, activityLoaded)
const hasWorkoutData = computed(
  () => (workoutSteps.value?.length ?? 0) > 0 || (workoutSets.value?.length ?? 0) > 0,
)
// The exercise-name catalogue is only needed once we know workout data exists.
const { data: exerciseTitles } = useActivityExerciseTitlesQuery(hasWorkoutData)

const showWorkout = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideWorkoutSetsSteps', currentUserId.value) &&
    hasWorkoutData.value,
)

// HR zones live on the HR stream; gate them by the same HR visibility as the
// HR chart so a privacy-restricted viewer never sees them.
const hrZones = computed(() => extractHrZones(streams.value ?? []))
const showHrZones = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideHr', currentUserId.value) &&
    (hrZones.value?.length ?? 0) > 0,
)

// `data` is `null` (not `undefined`) once a fetch resolves to a missing or
// non-shareable activity; distinguish that from the still-loading state.
const notFound = computed(() => !isLoading.value && !isError.value && !activity.value)
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- Phones with a map: the back button floats on the map hero instead. -->
    <Button
      variant="ghost"
      size="sm"
      class="-ms-2 self-start max-lg:text-primary"
      :class="{ 'max-lg:hidden': activity && showMap }"
      @click="goBack"
    >
      <ChevronLeft class="size-5 lg:hidden" />
      <ArrowLeft class="size-4 max-lg:hidden" />
      {{ t('activities.back') }}
    </Button>

    <!-- Loading: mirror the summary (athlete header + metrics), the map, the
         charts grid, and the splits table so the placeholder matches the load. -->
    <template v-if="isLoading">
      <!-- Summary: athlete header + at-a-glance metrics (one card, as loaded). -->
      <Card class="flex flex-col gap-3" aria-busy="true">
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <Skeleton class="size-14 shrink-0 rounded-full" />
            <div class="space-y-2">
              <Skeleton class="h-4 w-32" />
              <Skeleton class="h-5 w-40 rounded-full" />
              <Skeleton class="h-3 w-48" />
            </div>
          </div>
          <Skeleton class="size-8 shrink-0 rounded-input" />
        </div>
        <Skeleton class="h-7 w-2/3" />
        <div class="border-t border-border pt-4">
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Skeleton v-for="n in 6" :key="n" class="h-16 rounded-input" />
          </div>
        </div>
      </Card>

      <!-- Map zone: matches the gallery's height. -->
      <Skeleton class="h-72 w-full rounded-card lg:h-150" />

      <!-- Charts grid: two-column stream-chart placeholders. -->
      <div class="grid gap-3 lg:grid-cols-2" aria-busy="true">
        <Card v-for="n in 4" :key="n" class="flex min-w-0 flex-col gap-3">
          <div class="flex items-center gap-2">
            <Skeleton class="size-2.5 rounded-full" />
            <Skeleton class="h-5 w-32" />
          </div>
          <Skeleton class="h-56 w-full rounded-input" />
          <div class="flex flex-wrap gap-x-6 gap-y-2">
            <div class="space-y-1">
              <Skeleton class="h-3 w-12" />
              <Skeleton class="h-4 w-16" />
            </div>
            <div class="space-y-1">
              <Skeleton class="h-3 w-12" />
              <Skeleton class="h-4 w-16" />
            </div>
          </div>
        </Card>
      </div>

      <!-- Splits/laps table. -->
      <Card class="flex flex-col gap-3" aria-busy="true">
        <Skeleton class="h-5 w-24" />
        <div class="space-y-2">
          <Skeleton v-for="n in 4" :key="n" class="h-8 w-full" />
        </div>
      </Card>
    </template>

    <!-- Network error -->
    <ErrorState
      v-else-if="isError"
      :title="t('activities.error.title')"
      :description="t('activities.error.description')"
    >
      <template #action="{ retry }">
        <Button
          variant="outline"
          size="sm"
          @click="
            () => {
              retry()
              refetch()
            }
          "
        >
          {{ t('activities.error.retry') }}
        </Button>
      </template>
    </ErrorState>

    <!-- Not found / not shareable -->
    <Card v-else-if="notFound" class="flex flex-col items-center gap-3 py-12 text-center">
      <p class="text-item-title">{{ t('activities.notFound.title') }}</p>
      <p class="max-w-sm text-body">
        {{ t('activities.notFound.description') }}
      </p>
      <Button as-child variant="outline" size="sm">
        <RouterLink :to="{ name: 'home' }">{{ t('activities.notFound.action') }}</RouterLink>
      </Button>
    </Card>

    <!-- Content: on large screens the map and profile stay pinned on the left while the
         panel on the right scrolls. Phones: the map runs edge to edge under the status bar, the
         summary rises over its lower edge like a sheet, then the profile and the analysis. -->
    <div
      v-else-if="activity && metricVisibility"
      class="flex flex-col gap-3 lg:grid lg:items-start"
      :class="
        showMap ? 'lg:grid-cols-[minmax(0,1fr)_24rem] xl:grid-cols-[minmax(0,1fr)_28rem]' : ''
      "
    >
      <div
        v-if="showMap"
        class="flex flex-col gap-2 max-lg:contents lg:sticky lg:top-[4.25rem] lg:z-30 lg:bg-background"
      >
        <div
          class="relative max-lg:order-1 max-lg:-mx-3 max-lg:-mt-[calc(env(safe-area-inset-top)+0.75rem)] max-lg:[--map-inset-bottom:2rem] max-lg:[--map-inset-left:2.75rem] max-lg:[--map-inset-top:env(safe-area-inset-top)]"
        >
          <ActivityGallery
            v-model:active-index="activeTrackIndex"
            :points="trackPoints"
            :telemetry="chartTrack.points"
            :units="units"
            :activity-id="activity.id"
            :is-owner="isOwner"
            :highlight-range="selection"
            :height-class="
              hasProfile
                ? 'h-[60svh] lg:h-[calc(100dvh-19rem)]'
                : 'h-[60svh] lg:h-[calc(100dvh-5.5rem)]'
            "
            class="max-lg:rounded-none max-lg:border-0"
          />
          <button
            type="button"
            class="glass absolute top-[calc(env(safe-area-inset-top)+0.75rem)] left-3 z-30 inline-flex size-8 items-center justify-center rounded-full text-foreground transition-transform active:scale-95 lg:hidden"
            :aria-label="t('activities.back')"
            @click="goBack"
          >
            <ChevronLeft class="size-5 -translate-x-px" aria-hidden="true" />
          </button>
        </div>
        <Card v-if="hasProfile" padding="sm" class="flex flex-col gap-1 max-lg:order-3">
          <ActivitySegmentStrip
            :stats="segmentStats"
            :units="units"
            :cursor="
              activeTrackIndex !== null ? (chartTrack.points[activeTrackIndex] ?? null) : null
            "
            @clear="selection = null"
          />
          <div class="h-12 lg:h-32" :aria-label="t('activities.track.profile')" role="img">
            <ActivityElevationProfile
              :telemetry="chartTrack.points"
              :units="units"
              :active-index="activeTrackIndex"
              :selection="selection"
              @hover-index="activeTrackIndex = $event"
              @select-range="selection = $event"
            />
          </div>
        </Card>
      </div>

      <div class="flex min-w-0 flex-col gap-3 max-lg:contents">
        <!-- Summary: title/user + at-a-glance metrics (on phones, the sheet over the map). -->
        <Card
          class="flex flex-col gap-3 max-lg:order-2"
          :class="
            showMap &&
            'max-lg:relative max-lg:z-10 max-lg:-mx-3 max-lg:-mt-10 max-lg:rounded-none max-lg:rounded-t-[28px] max-lg:border-x-0 max-lg:border-b-0 max-lg:bg-transparent max-lg:bg-linear-to-b max-lg:from-background max-lg:from-50% max-lg:to-transparent max-lg:px-4 max-lg:pt-5 max-lg:shadow-none'
          "
        >
          <ActivityDetailHeader
            :activity="activity"
            :units="units"
            :current-user-id="currentUserId"
            :owner="owner"
          />
          <div class="border-t border-border pt-4">
            <ActivityMetricsGrid
              :activity="activity"
              :units="units"
              :visibility="metricVisibility"
            />
          </div>
          <!-- Phones: one row of chips that scrolls sideways instead of wrapping. -->
          <div
            class="flex gap-2 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none] sm:flex-wrap [&>*]:shrink-0 max-sm:[&>*]:rounded-full"
          >
            <Button as-child variant="outline" size="sm">
              <RouterLink :to="{ name: 'activity-poster', params: { id: activity.id } }">
                <ImageDown class="size-4" />
                {{ t('poster.open') }}
              </RouterLink>
            </Button>
            <Button as-child variant="outline" size="sm">
              <RouterLink :to="{ name: 'activity-share-set', params: { id: activity.id } }">
                <LayoutGrid class="size-4" />
                {{ t('poster.shareSet.open') }}
              </RouterLink>
            </Button>
            <Button v-if="showMap" as-child variant="outline" size="sm">
              <RouterLink :to="{ name: 'activity-film', params: { id: activity.id } }">
                <Clapperboard class="size-4" />
                {{ t('film.open') }}
              </RouterLink>
            </Button>
            <Button v-if="velocutUrl" as-child variant="outline" size="sm">
              <a :href="velocutUrl" target="_blank" rel="noopener">
                <Scissors class="size-4" />
                {{ t('activities.openInVelocut') }}
              </a>
            </Button>
            <Button
              v-else-if="canLaunchVelocut"
              variant="outline"
              size="sm"
              :disabled="launchingVelocut"
              @click="openInVelocut"
            >
              <Scissors class="size-4" />
              {{ t('activities.openInVelocut') }}
            </Button>
            <Button
              v-if="canReplayInVeloRealm"
              variant="outline"
              size="sm"
              :disabled="launchingVeloRealm"
              @click="replayInVeloRealm"
            >
              <Bike class="size-4" />
              {{ t('activities.replayInVeloRealm') }}
            </Button>
          </div>
        </Card>

        <ActivityPrivacyAlerts
          :activity="activity"
          :current-user-id="currentUserId"
          class="max-lg:order-4"
        />

        <!-- Without a map, the gallery still carries the photos. -->
        <ActivityGallery
          v-if="!showMap"
          class="max-lg:order-4"
          :points="[]"
          :activity-id="activity.id"
          :is-owner="isOwner"
        />

        <Tabs v-model="detailTab" class="flex flex-col gap-3 max-lg:order-4">
          <TabsList v-if="showLaps || showWorkout || isOwner" class="self-start">
            <TabsTrigger value="analysis">{{ t('activities.track.tabAnalysis') }}</TabsTrigger>
            <TabsTrigger v-if="showLaps || showWorkout" value="splits">
              {{ t('activities.track.tabSplits') }}
            </TabsTrigger>
            <TabsTrigger v-if="isOwner" value="gear">{{
              t('activities.track.tabGear')
            }}</TabsTrigger>
          </TabsList>

          <TabsContent value="analysis" class="flex flex-col gap-3">
            <Card v-if="hasTrackAnalysis">
              <ActivitySegmentStrip
                v-if="!hasProfile && segmentStats"
                :stats="segmentStats"
                :units="units"
                @clear="selection = null"
              />
              <ActivityTrackAnalysis
                :summary="chartSummary"
                :telemetry="chartTrack.points"
                :units="units"
                :activity-type="activity.activityType"
                :active-index="activeTrackIndex"
                :selection="selection"
                @hover-index="activeTrackIndex = $event"
                @select-range="selection = $event"
              />
            </Card>
            <template v-else>
              <ActivityStreamChart
                v-for="chart in streamCharts"
                :key="chart.metric"
                :title="t(chart.titleKey)"
                :render="chart.render"
                :stats="chart.stats"
              />
            </template>

            <ActivityGradeCard v-if="gradeSummary" :summary="gradeSummary" :units="units" />
            <ActivityPowerZones
              v-if="powerZoneData"
              :reference-ftp="powerZoneData.referenceFtp"
              :ftp-source="powerZoneData.ftpSource"
              :zones="powerZoneData.zones"
            />
            <ActivityTrainingCard
              v-if="activity?.startTime"
              :activity-id="activity.id"
              :start-time="activity.startTime"
              :is-owner="isOwner"
            />
            <Card v-if="showHrZones" class="flex min-w-0 flex-col gap-3">
              <div class="flex items-center gap-2">
                <span class="bg-hr size-2.5 rounded-full" aria-hidden="true" />
                <h3 class="text-card-heading">{{ t('activities.hrZones.title') }}</h3>
              </div>
              <ActivityHrZones :zones="hrZones ?? []" class="w-full" />
            </Card>
          </TabsContent>

          <TabsContent v-if="showLaps || showWorkout" value="splits">
            <Card class="flex flex-col gap-3">
              <!-- Both available → switch between Laps and Sets (mirrors v1's pills). -->
              <Tabs v-if="showLaps && showWorkout" v-model="splitsTab">
                <TabsList>
                  <TabsTrigger value="laps">{{ t('activities.laps.title') }}</TabsTrigger>
                  <TabsTrigger value="sets">{{ t('activities.workout.title') }}</TabsTrigger>
                </TabsList>
                <TabsContent value="laps">
                  <ActivityLapsTable :laps="laps ?? []" :activity="activity" :units="units" />
                </TabsContent>
                <TabsContent value="sets">
                  <ActivityWorkoutSets
                    :workout-steps="workoutSteps ?? []"
                    :workout-sets="workoutSets ?? []"
                    :exercise-titles="exerciseTitles ?? []"
                  />
                </TabsContent>
              </Tabs>

              <!-- Only one available → a plain titled table. -->
              <template v-else-if="showLaps">
                <h2 class="text-card-heading">{{ t('activities.laps.title') }}</h2>
                <ActivityLapsTable :laps="laps ?? []" :activity="activity" :units="units" />
              </template>
              <template v-else>
                <h2 class="text-card-heading">{{ t('activities.workout.title') }}</h2>
                <ActivityWorkoutSets
                  :workout-steps="workoutSteps ?? []"
                  :workout-sets="workoutSets ?? []"
                  :exercise-titles="exerciseTitles ?? []"
                />
              </template>
            </Card>
          </TabsContent>

          <TabsContent v-if="isOwner" value="gear">
            <ActivityGearCard :activity="activity" />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  </div>
</template>
