<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft,
  Bike,
  ChevronDown,
  Minimize2,
  Palette,
  Play,
  Clapperboard,
  ImageDown,
  LayoutGrid,
  Scissors,
} from '@lucide/vue'

import type { ActivityOwner } from '@/features/activities/types'

import { registerBackHandler } from '@/lib/nativeBack'
import { inheritedRideView } from '@/utils/rideMapView'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuContent,
} from '@/components/ui/dropdown-menu'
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

// Leave room for the linked profile above the phone navigation, even on shorter screens.
const mapHeight = 'h-[clamp(16rem,100svh-29rem,44svh)] lg:h-[calc(100dvh-8rem)] lg:min-h-96'
const replay = ref(false)
const startButton = ref<HTMLButtonElement | null>(null)
const exitButton = ref<HTMLButtonElement | null>(null)
const initialView = computed(() => inheritedRideView(activityId.value))
const backLabel = computed(() =>
  initialView.value ? t('activities.rideView.heatmap') : t('activities.back'),
)

function exitOnEscape(e: KeyboardEvent) {
  if (
    e.key === 'Escape' &&
    !e.defaultPrevented &&
    !document.querySelector('[role="menu"][data-state="open"]')
  )
    replay.value = false
}
watch(
  replay,
  (open, _, onCleanup) => {
    if (!open) {
      startButton.value?.focus({ preventScroll: true })
      return
    }
    const root = document.getElementById('app')
    if (root) root.inert = true
    exitButton.value?.focus({ preventScroll: true })
    document.addEventListener('keydown', exitOnEscape)
    const unregister = registerBackHandler(() => {
      replay.value = false
      return true
    })
    onCleanup(() => {
      unregister()
      document.removeEventListener('keydown', exitOnEscape)
      if (root) root.inert = false
    })
  },
  { flush: 'post' },
)
const detailTab = ref('overview')
// Active tab when both laps and workout sets are available (v1's pill switch).
const splitsTab = ref('laps')

watch(activityId, () => {
  selection.value = null
  activeTrackIndex.value = null
  replay.value = false
  detailTab.value = 'overview'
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

const canReplay = computed(() => showMap.value && chartTrack.value.points.length > 1)
watch(canReplay, (available) => {
  if (!available) replay.value = false
})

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
    <div class="flex min-w-0 items-center gap-2">
      <button
        type="button"
        class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-input px-2 text-meta text-muted-foreground hover:bg-muted hover:text-foreground"
        :aria-label="backLabel"
        :title="backLabel"
        @click="goBack"
      >
        <ArrowLeft class="size-4" /><span class="hidden sm:inline">{{ backLabel }}</span>
      </button>
      <template v-if="activity">
        <div class="h-4 border-l max-sm:hidden"></div>
        <h1
          class="min-w-0 flex-1 truncate text-item-title sm:px-1 sm:text-card-heading"
          :title="activity.name"
        >
          {{ activity.name }}
        </h1>
        <DropdownMenu>
          <DropdownMenuTrigger
            class="inline-flex h-9 items-center gap-1.5 rounded-input border bg-card px-2.5 text-meta hover:bg-muted"
            :aria-label="t('activities.rideView.create')"
          >
            <Palette class="size-4 max-sm:hidden" />
            {{ t('activities.rideView.create') }}
            <ChevronDown class="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem as-child>
              <RouterLink :to="{ name: 'activity-poster', params: { id: activity.id } }">
                <ImageDown class="size-4" />{{ t('poster.open') }}
              </RouterLink>
            </DropdownMenuItem>
            <DropdownMenuItem as-child>
              <RouterLink :to="{ name: 'activity-share-set', params: { id: activity.id } }">
                <LayoutGrid class="size-4" />{{ t('poster.shareSet.open') }}
              </RouterLink>
            </DropdownMenuItem>
            <DropdownMenuItem v-if="showMap" as-child>
              <RouterLink :to="{ name: 'activity-film', params: { id: activity.id } }">
                <Clapperboard class="size-4" />{{ t('film.open') }}
              </RouterLink>
            </DropdownMenuItem>
            <DropdownMenuItem v-if="velocutUrl" as-child>
              <a :href="velocutUrl" target="_blank" rel="noopener">
                <Scissors class="size-4" />{{ t('activities.openInVelocut') }}
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem
              v-else-if="canLaunchVelocut"
              :disabled="launchingVelocut"
              @select="openInVelocut"
            >
              <Scissors class="size-4" />{{ t('activities.openInVelocut') }}
            </DropdownMenuItem>
            <DropdownMenuItem
              v-if="canReplayInVeloRealm"
              :disabled="launchingVeloRealm"
              @select="replayInVeloRealm"
            >
              <Bike class="size-4" />{{ t('activities.replayInVeloRealm') }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          v-if="canReplay"
          ref="startButton"
          class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-input bg-primary px-3 text-meta font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          type="button"
          aria-haspopup="dialog"
          @click="replay = true"
        >
          <Play class="size-3.5 fill-current" />{{ t('activities.rideView.replay') }}
        </button>
      </template>
    </div>

    <div v-if="isLoading" class="grid gap-3 lg:grid-cols-[minmax(0,1fr)_24rem]" aria-busy="true">
      <Skeleton class="h-[45svh] w-full rounded-card lg:h-[calc(100dvh-8rem)]" />
      <div class="flex flex-col gap-3">
        <Skeleton class="h-20 w-full rounded-card" />
        <Skeleton class="h-9 w-full rounded-input" />
        <Skeleton class="h-40 w-full rounded-card" />
      </div>
    </div>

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

    <div
      v-else-if="activity && metricVisibility"
      class="grid min-w-0 items-start gap-3"
      :class="showMap && 'lg:grid-cols-[minmax(0,1fr)_23rem] xl:grid-cols-[minmax(0,1fr)_25rem]'"
    >
      <div v-if="showMap" class="min-w-0 lg:sticky lg:top-[4.25rem]" :class="replay && mapHeight">
        <Teleport to="body" :disabled="!replay">
          <div
            :class="
              replay
                ? 'ride-replay fixed inset-0 z-50 bg-background [--map-inset-left:3rem] [--map-inset-bottom:env(safe-area-inset-bottom)] [--map-inset-top:env(safe-area-inset-top)]'
                : 'relative [--map-inset-bottom:0.375rem]'
            "
            :role="replay ? 'dialog' : undefined"
            :aria-modal="replay || undefined"
            :aria-label="replay ? activity.name : undefined"
          >
            <button
              ref="exitButton"
              v-if="replay"
              type="button"
              class="absolute top-[calc(env(safe-area-inset-top)+0.75rem)] left-3 z-20 inline-flex size-10 items-center justify-center rounded-input border bg-card/95 text-foreground hover:bg-muted"
              :aria-label="t('activities.rideView.exit')"
              :title="t('activities.rideView.exit')"
              @click="replay = false"
            >
              <Minimize2 class="size-4" />
            </button>
            <ActivityGallery
              :key="activity.id"
              v-model:active-index="activeTrackIndex"
              :replay="replay"
              :initial-view="initialView"
              :points="trackPoints"
              :telemetry="chartTrack.points"
              :units="units"
              :activity-id="activity.id"
              :is-owner="isOwner"
              :highlight-range="selection"
              :height-class="replay ? 'h-dvh' : mapHeight"
              :class="replay && 'rounded-none border-0'"
            />
          </div>
        </Teleport>
      </div>
      <div class="flex min-w-0 flex-col gap-3">
        <Card padding="sm">
          <ActivityDetailHeader
            :activity="activity"
            :units="units"
            :current-user-id="currentUserId"
            :owner="owner"
          />
        </Card>
        <ActivityPrivacyAlerts :activity="activity" :current-user-id="currentUserId" />
        <ActivityGallery
          v-if="!showMap"
          :points="[]"
          :activity-id="activity.id"
          :is-owner="isOwner"
        />
        <Tabs v-model="detailTab" class="flex min-w-0 flex-col gap-3">
          <TabsList
            class="w-full overflow-x-auto [&_button]:flex-1 [&_button]:px-2 [&_button]:text-meta"
          >
            <TabsTrigger value="overview">{{ t('activities.rideView.overview') }}</TabsTrigger>
            <TabsTrigger value="analysis">{{ t('activities.track.tabAnalysis') }}</TabsTrigger>
            <TabsTrigger v-if="showLaps || showWorkout" value="splits">{{
              t('activities.track.tabSplits')
            }}</TabsTrigger>
            <TabsTrigger v-if="isOwner" value="gear">{{
              t('activities.track.tabGear')
            }}</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" class="mt-0 max-lg:order-last">
            <Card>
              <ActivityMetricsGrid
                :activity="activity"
                :units="units"
                :visibility="metricVisibility"
              />
            </Card>
          </TabsContent>
          <Card
            v-if="hasProfile && (detailTab === 'overview' || detailTab === 'analysis')"
            padding="sm"
            class="flex min-w-0 flex-col gap-1"
          >
            <h2 class="text-item-title">{{ t('activities.track.profile') }}</h2>
            <div class="h-24 lg:h-36" :aria-label="t('activities.track.profile')" role="img">
              <ActivityElevationProfile
                :by-grade="detailTab === 'analysis'"
                :telemetry="chartTrack.points"
                :units="units"
                :active-index="activeTrackIndex"
                :selection="selection"
                @hover-index="activeTrackIndex = $event"
                @select-range="selection = $event"
              />
            </div>
            <ActivitySegmentStrip
              :stats="segmentStats"
              :units="units"
              :cursor="
                activeTrackIndex !== null ? (chartTrack.points[activeTrackIndex] ?? null) : null
              "
              @clear="selection = null"
            />
          </Card>

          <TabsContent value="analysis" class="mt-0 flex flex-col gap-3">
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

          <TabsContent v-if="showLaps || showWorkout" value="splits" class="mt-0">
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

          <TabsContent v-if="isOwner" value="gear" class="mt-0">
            <ActivityGearCard :activity="activity" />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  </div>
</template>

<style scoped>
:global(html:has(.ride-replay)) {
  overflow: hidden;
}
</style>
