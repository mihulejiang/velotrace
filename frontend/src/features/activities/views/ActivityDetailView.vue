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
  ZoomIn,
  ZoomOut,
  X,
  Sparkles,
  Play,
  Clapperboard,
  ImageDown,
  LayoutGrid,
  Scissors,
  Swords,
} from '@lucide/vue'

import type { ActivityOwner } from '@/features/activities/types'
import { shareRadius, shareTrack } from '@/features/activities/utils/sharePrivacy'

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
  isDesktopApp,
  openDesktopVelocut,
  openDesktopVeloRealm,
  useVelocutInstalled,
  useVelocutUrl,
  useVeloRealmInstalled,
} from '@/services/runtime'
import ActivityDetailHeader from '@/features/activities/components/ActivityDetailHeader.vue'
import ActivityRoutePreview from '@/features/activities/components/ActivityRoutePreview.vue'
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
import { getBasemapPreset } from '@/features/activities/utils/map3d'
import {
  buildStreamCharts,
  extractTrackPoints,
  visibleTrackStreams,
} from '@/features/activities/utils/streams'
import {
  buildAlignedTrack,
  buildChartTrack,
  computeGradeSummary,
  GRADE_BANDS,
  computePowerZones,
  summarizeTrackMetrics,
} from '@/features/activities/utils/trackTelemetry'
import {
  computeSegmentStats,
  segmentBounds,
  chartRangeQuery,
} from '@/features/activities/utils/trackSegment'
import { formatTrackRange } from '../utils/format'
import { isUuid } from '@/utils/validation'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const toasts = useToasts()
const { unitLabel, formatMetric } = useUnitFormat()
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
const {
  data: streams,
  isLoading: streamsLoading,
  isError: streamsError,
  refetch: retryStreams,
} = useActivityStreamsQuery(activityId, activityLoaded)
const { data: laps } = useActivityLapsQuery(activityId, activityLoaded)

const currentUserId = computed(() => currentUser.value?.id ?? null)

// Only the owner manages gear; non-owners (incl. public viewers) never see the
// gear card.
const isOwner = computed(
  () => !!activity.value && isActivityOwner(activity.value, currentUserId.value),
)

/** VeloCut link for the owner's ride; VeloCut reads the ride with the owner's API key, so others get none. */
const velocutUrl = computed(() =>
  activity.value && isOwner.value && (!isDesktopApp() || velocutInstalled.value)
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
const zoomRange = ref<[number, number] | null>(null)
function clearSelection() {
  selection.value = null
  zoomRange.value = null
}
const selectedDistance = computed(() => {
  const range = selection.value
  if (!range) return null
  const points = chartTrack.value.points
  const fromM = points[range[0]]?.distanceM
  const toM = points[range[1]]?.distanceM
  if (fromM == null || toM == null || fromM >= toM) return null
  return { fromM, toM }
})
const distanceUnit = computed(() => unitLabel(units.value === 'imperial' ? 'mi' : 'km'))
const rangeLabel = computed(() => {
  const range = selectedDistance.value
  if (!range) return ''
  return formatMetric(formatTrackRange(range, units.value))
})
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
const mapHeight = 'h-[clamp(20rem,100svh-27rem,48svh)] lg:h-[calc(100dvh-8rem)] lg:min-h-96'
type FullscreenMode = 'expanded' | 'replay'
const fullscreenMode = ref<FullscreenMode | null>(null)
const expanded = computed(() => fullscreenMode.value !== null)
const replay = computed(() => fullscreenMode.value === 'replay')
const replayLink = computed(() => route.query.replay === '1')
const exitLabel = computed(() =>
  replay.value ? t('activities.rideView.exit') : t('activities.heatmap.restoreMap'),
)
const startButton = ref<HTMLButtonElement | null>(null)
const exitButton = ref<HTMLButtonElement | null>(null)
let opener: HTMLElement | null = null
const initialView = computed(() => inheritedRideView(activityId.value))
const backLabel = computed(() =>
  initialView.value ? t('activities.rideView.heatmap') : t('activities.back'),
)

function openMap(mode: FullscreenMode) {
  if (!expanded.value)
    opener = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null
  fullscreenMode.value = mode
}

let returningToMap = false
function closeMap() {
  if (replay.value && replayLink.value) {
    // Only a matching, adjacent in-app heatmap entry can own the return trip.
    if (initialView.value) {
      if (!returningToMap) {
        returningToMap = true
        router.back()
      }
      return
    }
    const query = { ...route.query }
    delete query.replay
    void router.replace({ query, hash: route.hash })
  }
  fullscreenMode.value = null
}

function exitOnEscape(e: KeyboardEvent) {
  if (
    e.key === 'Escape' &&
    !e.defaultPrevented &&
    !document.querySelector(
      '[data-state="open"]:is([role="menu"],[role="dialog"],[role="alertdialog"])',
    )
  )
    closeMap()
}
watch(
  expanded,
  (open, _, onCleanup) => {
    if (!open) {
      const target = opener?.isConnected ? opener : startButton.value
      target?.focus({ preventScroll: true })
      opener = null
      return
    }
    const root = document.getElementById('app')
    if (root) root.inert = true
    exitButton.value?.focus({ preventScroll: true })
    document.addEventListener('keydown', exitOnEscape)
    const unregister = registerBackHandler(() => {
      closeMap()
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

const routeState = ref<'pending' | 'ready' | 'failed'>('pending')
async function revealRoute() {
  const id = activityId.value
  // A warm cache can paint the live track before its snapshot has finished moving.
  if (document.activeViewTransition) await document.activeViewTransition.finished
  if (id === activityId.value && routeState.value === 'pending') routeState.value = 'ready'
}
function onMapLoadError() {
  routeState.value = 'failed'
  fullscreenMode.value = null
}
watch(activityId, () => {
  routeState.value = 'pending'
  returningToMap = false
  clearSelection()
  activeTrackIndex.value = null
  fullscreenMode.value = null
  detailTab.value = 'overview'
  splitsTab.value = 'laps'
})
const showMap = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideMap', currentUserId.value) &&
    trackPoints.value.length > 0,
)
// An owner can inspect a private map without being able to use it in a shared film.
const canCreateRoute = computed(() => {
  if (!activity.value || activity.value.privacy.hideMap || trackPoints.value.length < 2)
    return false
  if (!shareRadius()) return true
  return (shareTrack(activity.value, streams.value ?? []).at(-1)?.distanceM ?? 0) > 0
})
/** Indoor-replay action in desktop mode when VeloRealm is installed and the activity carries a GPS route. */
const canReplayInVeloRealm = computed(
  () => isOwner.value && canCreateRoute.value && veloRealmInstalled.value,
)
// Keep the query on the original distance axis. Each creator applies the privacy mask.
const segmentQuery = computed(() => {
  const range = selectedDistance.value
  if (!canCreateRoute.value || !range || !selection.value) return undefined
  return chartRangeQuery(chartTrack.value.points, selection.value[0], selection.value[1])
})

// Only a completed chart gesture changes the current history entry. Restoring
// the route or waiting for GPS must never discard a pending selection.
function selectRange(range: [number, number] | null) {
  const hadRange = !!segmentQuery.value
  if (range) selection.value = range
  else clearSelection()
  if (!segmentQuery.value && !hadRange) return
  const query = { ...route.query }
  for (const key of ['fromM', 'toM', 'fromIndex', 'toIndex']) delete query[key]
  void router.replace({ query: { ...query, ...segmentQuery.value }, hash: route.hash })
}

const routeSelection = computed(() => {
  const { fromM, toM, fromIndex, toIndex } = route.query
  if (fromM === undefined || toM === undefined || !canCreateRoute.value) return null
  const number = (value: unknown) =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return segmentBounds(
    chartTrack.value.points,
    number(fromM),
    number(toM),
    fromIndex === undefined ? undefined : number(fromIndex),
    toIndex === undefined ? undefined : number(toIndex),
  )
})
watch(
  routeSelection,
  (range, previous) => {
    if (!range) {
      if (previous && selectedDistance.value) clearSelection()
      return
    }
    if (selection.value?.[0] === range[0] && selection.value[1] === range[1]) return
    selection.value = range
    zoomRange.value = null
    detailTab.value = 'analysis'
  },
  { immediate: true },
)

const hasProfile = computed(
  () => showMap.value && alignedTrack.value.some((p) => p.elevationM !== null),
)
/** Map + profile render as linked track charts; without them the plain stream charts remain. */
const hasTrackAnalysis = computed(() => showMap.value && alignedTrack.value.length > 1)

const showGradeScale = computed(
  () => detailTab.value === 'analysis' && alignedTrack.value.some((p) => p.gradePct !== null),
)
const hasMetrics = computed(() =>
  chartTrack.value.points.some(
    (p) => p.speedKmh !== null || p.hr !== null || p.power !== null || p.cadence !== null,
  ),
)
const mapPointCount = computed(() => (showMap.value ? chartTrack.value.points.length : 0))
const canReplay = computed(() => mapPointCount.value > 1 && routeState.value !== 'failed')
// Only a same-owner feed visit may reuse a preview from the route cache.
const fromCard = computed(() => {
  const entry = window.history.state?.rideCard
  return (
    !!activityId.value &&
    !!currentUserId.value &&
    !replayLink.value &&
    entry?.id === activityId.value &&
    entry.owner === currentUserId.value &&
    (!activity.value || isOwner.value)
  )
})
// A direct visit receives the ride before its GPS stream. Keep the map column
// in place until its contents are known, without delaying the rider's metrics.
const awaitingMap = computed(
  () =>
    streamsLoading.value &&
    !!activity.value &&
    canViewField(activity.value, 'hideMap', currentUserId.value),
)
const loadingView = computed(
  () => isLoading.value || ((replayLink.value || fromCard.value) && awaitingMap.value),
)
const mapPending = computed(() => loadingView.value || awaitingMap.value)
const showPreview = computed(
  () =>
    fromCard.value &&
    !expanded.value &&
    !isError.value &&
    !streamsError.value &&
    routeState.value === 'pending' &&
    (loadingView.value || mapPointCount.value > 0),
)
const requestedReplay = computed(
  () =>
    replayLink.value &&
    !loadingView.value &&
    !isError.value &&
    !streamsError.value &&
    canReplay.value,
)
watch(
  [activityId, requestedReplay],
  ([, requested], [, previous]) => {
    if (requested) openMap('replay')
    else if (previous) fullscreenMode.value = null
  },
  { immediate: true },
)
watch(mapPointCount, (count) => {
  if (!count || (replay.value && count < 2)) fullscreenMode.value = null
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
        class="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-input px-2 text-meta text-muted-foreground hover:bg-muted hover:text-foreground max-lg:min-h-11 max-lg:min-w-11"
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
        <div class="flex shrink-0 items-center rounded-input bg-primary text-primary-foreground">
          <RouterLink
            :to="{ name: 'activity-create', params: { id: activity.id }, query: segmentQuery }"
            class="inline-flex h-9 items-center gap-1.5 rounded-s-input px-3 text-meta font-medium hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring max-lg:h-11"
          >
            <Palette class="size-4 max-sm:hidden" />
            {{ t('activities.rideView.create') }}
          </RouterLink>
          <DropdownMenu>
            <DropdownMenuTrigger
              class="inline-flex size-9 items-center justify-center rounded-e-input border-s border-primary-foreground/25 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring max-lg:size-11"
              :aria-label="t('activities.track.more')"
              :title="t('activities.track.more')"
            >
              <ChevronDown class="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              class="max-h-(--reka-dropdown-menu-content-available-height) overflow-y-auto max-lg:[&_[role=menuitem]]:min-h-11"
            >
              <p v-if="segmentQuery" class="px-2 py-1 text-hint tabular-nums">
                {{ t('activities.track.selection') }} · {{ rangeLabel }}
              </p>
              <DropdownMenuItem as-child>
                <RouterLink
                  :to="{
                    name: 'activity-create',
                    params: { id: activity.id },
                    query: segmentQuery,
                  }"
                >
                  <Palette class="size-4" />{{ t('activities.track.studio') }}
                </RouterLink>
              </DropdownMenuItem>
              <DropdownMenuItem as-child>
                <RouterLink
                  :to="{
                    name: 'activity-poster',
                    params: { id: activity.id },
                    query: segmentQuery,
                  }"
                >
                  <ImageDown class="size-4" />{{ t('poster.open') }}
                </RouterLink>
              </DropdownMenuItem>
              <DropdownMenuItem as-child>
                <RouterLink
                  :to="{
                    name: 'activity-share-set',
                    params: { id: activity.id },
                    query: segmentQuery,
                  }"
                >
                  <LayoutGrid class="size-4" />{{ t('poster.shareSet.open') }}
                </RouterLink>
              </DropdownMenuItem>
              <DropdownMenuItem v-if="canCreateRoute" as-child>
                <RouterLink
                  :to="{ name: 'activity-film', params: { id: activity.id }, query: segmentQuery }"
                >
                  <Clapperboard class="size-4" />{{ t('film.open') }}
                </RouterLink>
              </DropdownMenuItem>
              <DropdownMenuItem v-if="canCreateRoute" as-child>
                <RouterLink
                  :to="{
                    name: 'activity-film',
                    params: { id: activity.id },
                    query: { ...segmentQuery, highlight: '1' },
                  }"
                >
                  <Sparkles class="size-4" />{{ t('activities.track.highlight') }}
                </RouterLink>
              </DropdownMenuItem>
              <DropdownMenuItem v-if="segmentQuery" as-child class="border-t">
                <RouterLink :to="{ name: 'activity-create', params: { id: activity.id } }">
                  <Palette class="size-4" />{{ t('activities.track.createWhole') }}
                </RouterLink>
              </DropdownMenuItem>
              <DropdownMenuItem v-if="isOwner && canCreateRoute && !activity.isHidden" as-child>
                <RouterLink :to="{ name: 'activity-compare', params: { id: activity.id } }">
                  <Swords class="size-4" />{{ t('film.compare.open') }}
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
        </div>
        <button
          v-if="canReplay"
          ref="startButton"
          class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-input border bg-card px-3 text-meta font-medium text-foreground transition-colors hover:bg-muted max-lg:h-11"
          type="button"
          aria-haspopup="dialog"
          @click="openMap('replay')"
        >
          <Play class="size-3.5 fill-current" />{{ t('activities.rideView.replay') }}
        </button>
      </template>
    </div>

    <!-- Network error -->
    <ErrorState
      v-if="isError"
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
      v-else-if="loadingView || (activity && metricVisibility)"
      :aria-busy="mapPending || undefined"
      class="grid min-w-0 items-start gap-3"
      :class="
        (showMap || mapPending) &&
        'lg:grid-cols-[minmax(0,1fr)_23rem] xl:grid-cols-[minmax(0,1fr)_25rem]'
      "
    >
      <div
        v-if="mapPending || showMap"
        class="relative min-w-0 lg:sticky lg:top-[4.25rem]"
        :class="expanded && mapHeight"
        :style="fromCard && !expanded ? { viewTransitionName: 'ride-map' } : undefined"
      >
        <Skeleton v-if="mapPending" class="w-full rounded-card" :class="mapHeight" />
        <Teleport v-else-if="activity" to="body" :disabled="!expanded">
          <div
            :class="
              expanded
                ? 'ride-replay fixed inset-0 z-50 bg-background [--map-inset-left:calc(env(safe-area-inset-left)+3rem)] [--map-inset-bottom:env(safe-area-inset-bottom)] [--map-inset-top:env(safe-area-inset-top)]'
                : 'relative [--map-inset-bottom:0.375rem]'
            "
            :role="expanded ? 'dialog' : undefined"
            :aria-modal="expanded || undefined"
            :aria-label="expanded ? activity.name : undefined"
          >
            <button
              ref="exitButton"
              v-if="expanded"
              type="button"
              class="absolute top-[calc(env(safe-area-inset-top)+0.75rem)] left-[calc(env(safe-area-inset-left)+0.75rem)] z-20 inline-flex size-10 items-center justify-center rounded-input border bg-card/95 text-foreground hover:bg-muted max-lg:size-11"
              :aria-label="exitLabel"
              :title="exitLabel"
              @click="closeMap"
            >
              <Minimize2 class="size-4" />
            </button>
            <ActivityGallery
              :key="activity.id"
              v-model:active-index="activeTrackIndex"
              :expanded="expanded"
              :replay="replay"
              :initial-view="initialView"
              :points="trackPoints"
              :telemetry="chartTrack.points"
              :units="units"
              :activity-id="activity.id"
              :is-owner="isOwner"
              :highlight-range="selection"
              :height-class="expanded ? 'h-dvh' : mapHeight"
              @route-ready="revealRoute"
              @map-load-error="onMapLoadError"
              @expand="openMap('expanded')"
              @replay="openMap('replay')"
            />
          </div>
        </Teleport>
        <Transition
          leave-active-class="motion-safe:transition-opacity motion-safe:duration-200"
          leave-to-class="opacity-0"
        >
          <ActivityRoutePreview
            v-if="showPreview && activityId"
            :key="activityId"
            :activity-id="activityId"
            variant="entry"
            data-ride-preview
            class="absolute inset-0 z-10 rounded-card"
            :style="{
              backgroundColor: getBasemapPreset(initialView?.basemap ?? 'dark').backgroundColor,
            }"
          />
        </Transition>
      </div>
      <div v-if="loadingView" class="flex flex-col gap-3">
        <Skeleton class="h-20 w-full rounded-card" />
        <Skeleton class="h-9 w-full rounded-input" />
        <Skeleton class="h-40 w-full rounded-card" />
      </div>
      <div
        v-else-if="activity && metricVisibility"
        class="flex min-w-0 flex-col gap-3"
        :class="fromCard && 'ride-data'"
      >
        <Card padding="sm">
          <ActivityDetailHeader
            :activity="activity"
            :units="units"
            :current-user-id="currentUserId"
            :owner="owner"
          />
        </Card>
        <ActivityPrivacyAlerts :activity="activity" :current-user-id="currentUserId" />
        <div
          v-if="streamsError"
          role="alert"
          class="flex flex-wrap items-center gap-2 rounded-card border bg-card p-3 text-meta"
        >
          <span class="min-w-0 flex-1">{{ t('activities.track.loadError') }}</span>
          <Button variant="outline" size="sm" @click="retryStreams()">{{
            t('activities.error.retry')
          }}</Button>
        </div>
        <ActivityGallery
          v-if="!showMap && !mapPending"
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
          <div
            v-if="selection && segmentStats"
            class="glass sticky top-[calc(env(safe-area-inset-top)+0.5rem)] z-20 flex flex-wrap items-center gap-1 rounded-card p-1.5 text-meta lg:top-[4.25rem]"
          >
            <span
              class="grow px-1.5 font-medium whitespace-nowrap tabular-nums text-primary"
              role="status"
              >{{ rangeLabel || t('activities.track.selection') }}</span
            >
            <div class="ms-auto flex flex-wrap items-center justify-end gap-1 max-sm:[&_a]:px-2">
              <Button
                v-if="selectedDistance"
                size="icon-sm"
                variant="ghost"
                class="max-lg:size-11"
                :aria-label="t(zoomRange ? 'activities.track.restore' : 'activities.track.zoom')"
                :title="t(zoomRange ? 'activities.track.restore' : 'activities.track.zoom')"
                :aria-pressed="!!zoomRange"
                @click="zoomRange = zoomRange ? null : selection"
              >
                <ZoomOut v-if="zoomRange" /><ZoomIn v-else />
              </Button>
              <Button
                v-if="segmentQuery"
                size="sm"
                variant="secondary"
                as-child
                class="max-lg:min-h-11"
              >
                <RouterLink
                  :to="{
                    name: 'activity-create',
                    params: { id: activity.id },
                    query: segmentQuery,
                  }"
                >
                  {{ t('activities.rideView.create') }}
                </RouterLink>
              </Button>
              <Button v-if="segmentQuery" size="sm" as-child class="max-lg:min-h-11">
                <RouterLink
                  :to="{
                    name: 'activity-film',
                    params: { id: activity.id },
                    query: { ...segmentQuery, highlight: '1' },
                  }"
                >
                  {{ t('activities.track.highlight') }}
                </RouterLink>
              </Button>
              <Button
                data-track-clear
                size="icon-sm"
                variant="ghost"
                class="max-lg:size-11"
                :title="t('activities.track.clearSelection')"
                :aria-label="t('activities.track.clearSelection')"
                @click="selectRange(null)"
              >
                <X />
              </Button>
            </div>
            <span v-if="!segmentQuery" class="w-full px-1.5 text-hint">{{
              t('activities.track.selectionUnavailable')
            }}</span>
          </div>
          <TabsContent value="overview" class="mt-0 max-lg:order-last">
            <Card>
              <h2 v-if="selection" class="mb-2 text-caption">
                {{ t('activities.track.wholeRide') }}
              </h2>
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
            <div class="flex flex-wrap items-baseline justify-between gap-x-2">
              <h2 class="text-item-title">
                {{ t('activities.track.profile') }}
                <span class="text-hint">{{ unitLabel(units === 'imperial' ? 'ft' : 'm') }}</span>
              </h2>
              <span class="text-hint"
                >{{ t('activities.metrics.distance') }} · {{ distanceUnit }}</span
              >
            </div>
            <div class="h-24 lg:h-36">
              <ActivityElevationProfile
                :by-grade="detailTab === 'analysis'"
                :telemetry="chartTrack.points"
                :units="units"
                :active-index="activeTrackIndex"
                :selection="selection"
                :zoom-range="zoomRange"
                @clear="selectRange(null)"
                @hover-index="activeTrackIndex = $event"
                @select-range="selectRange"
              />
            </div>
            <div v-if="showGradeScale" class="flex items-center gap-2 text-hint">
              <span>{{ t('activities.map3d.color.grade') }} %</span>
              <div class="grid flex-1 grid-cols-7 pb-4 tabular-nums">
                <span
                  v-for="band in GRADE_BANDS"
                  :key="band.color"
                  class="relative h-1.5 first:rounded-s-full last:rounded-e-full"
                  :style="{ backgroundColor: band.color }"
                >
                  <span
                    v-if="band.to != null"
                    class="absolute top-full right-0 translate-x-1/2 text-micro"
                    >{{ band.to }}</span
                  >
                </span>
              </div>
            </div>
            <ActivitySegmentStrip
              embedded
              :stats="segmentStats"
              :units="units"
              :cursor="
                activeTrackIndex !== null ? (chartTrack.points[activeTrackIndex] ?? null) : null
              "
              @clear="selectRange(null)"
            />
          </Card>

          <TabsContent value="analysis" class="mt-0 flex flex-col gap-3">
            <Card v-if="hasTrackAnalysis" class="flex flex-col gap-2">
              <p v-if="!hasMetrics" class="text-hint">{{ t('activities.track.noMetrics') }}</p>
              <div v-else class="flex flex-wrap items-center justify-between gap-1 text-hint">
                <span>{{
                  t(selection ? 'activities.track.segmentStats' : 'activities.track.wholeRide')
                }}</span>
                <span>{{ t('activities.metrics.distance') }} · {{ distanceUnit }}</span>
              </div>
              <ActivitySegmentStrip
                v-if="!hasProfile && hasMetrics"
                embedded
                :cursor="activeTrackIndex !== null ? chartTrack.points[activeTrackIndex] : null"
                :stats="segmentStats"
                :units="units"
                @clear="selectRange(null)"
              />
              <ActivityTrackAnalysis
                :has-profile="hasProfile"
                :summary="chartSummary"
                :telemetry="chartTrack.points"
                :units="units"
                :activity-type="activity.activityType"
                :active-index="activeTrackIndex"
                :selection="selection"
                :zoom-range="zoomRange"
                @clear="selectRange(null)"
                @hover-index="activeTrackIndex = $event"
                @select-range="selectRange"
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

            <h2
              v-if="
                selection &&
                (gradeSummary ||
                  powerZoneData ||
                  showHrZones ||
                  (activity.startTime && !activity.isHidden))
              "
              class="text-section-heading"
            >
              {{ t('activities.track.wholeRide') }}
            </h2>
            <ActivityGradeCard v-if="gradeSummary" :summary="gradeSummary" :units="units" />
            <ActivityPowerZones
              v-if="powerZoneData"
              :reference-ftp="powerZoneData.referenceFtp"
              :ftp-source="powerZoneData.ftpSource"
              :zones="powerZoneData.zones"
            />
            <ActivityTrainingCard
              v-if="activity?.startTime && !activity.isHidden"
              :activity-id="activity.id"
              :start-time="activity.startTime"
              :is-owner="isOwner"
            />
            <Card v-if="showHrZones" class="flex min-w-0 flex-col gap-3">
              <div class="flex items-center gap-2">
                <span class="bg-hr size-2.5 rounded-full" aria-hidden="true" />
                <h3 class="text-card-heading">{{ t('activities.hrZones.title') }}</h3>
              </div>
              <ActivityHrZones
                :zones="hrZones ?? []"
                :total-timer-time="activity.totalTimerTime"
                class="w-full"
              />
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

@media (prefers-reduced-motion: no-preference) {
  .ride-data {
    animation: ride-data-in 180ms 120ms ease-out backwards;
  }
}
@keyframes ride-data-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
}
</style>

<style>
/* The map and track move independently. Do not cross-fade feed text over
   the incoming detail page while its own metrics are appearing. */
:root:has([data-ride-preview])::view-transition-old(root) {
  display: none;
}
:root:has([data-ride-preview])::view-transition-new(root) {
  animation: none;
}
::view-transition-group(ride-map),
::view-transition-group(ride-track) {
  animation-duration: 320ms;
  animation-timing-function: cubic-bezier(0.23, 1, 0.32, 1);
}
::view-transition-group(ride-track) {
  z-index: 1;
}
::view-transition-old(ride-track) {
  display: none;
}
::view-transition-new(ride-track) {
  animation: none;
  height: 100%;
}
::view-transition-image-pair(ride-map) {
  overflow: clip;
  border-radius: var(--radius-card);
}
::view-transition-old(ride-map),
::view-transition-new(ride-map) {
  height: 100%;
  width: 100%;
  object-fit: cover;
}
</style>
