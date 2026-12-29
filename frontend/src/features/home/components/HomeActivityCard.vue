<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRouter } from 'vue-router'
import { Sparkles, Award, Mountain, Globe, Lock, Users, type LucideIcon } from '@lucide/vue'

import type {
  ActivitySummary,
  ActivityOwner,
  ActivityVisibility,
} from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'

import { Card } from '@/components/ui/card'
import { ActivityTypeBadge } from '@/components/ui/activity-type-badge'
import { Badge } from '@/components/ui/badge'
import HomeActivityNote from './HomeActivityNote.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import ActivityActionsMenu from '@/features/activities/components/ActivityActionsMenu.vue'
import ActivityEffortPreview from '@/features/activities/components/ActivityEffortPreview.vue'
import ActivityGallery from '@/features/activities/components/ActivityGallery.vue'
import ActivityRoutePreview from '@/features/activities/components/ActivityRoutePreview.vue'
import { INTEGRATION_LOGOS } from '@/constants/integrationLogos'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useInfiniteScroll } from '@/composables/useInfiniteScroll'
import { useActivityOwnerQuery } from '@/features/activities/composables/useActivityDetail'
import { useRoutePreviewQuery } from '@/features/heatmap/composables/useHeatmapQuery'
import { useEffortPreviewQuery } from '@/features/activities/composables/useEffortPreview'
import { formatZonedDateTime } from '@/utils/datetime'
import { Button } from '@/components/ui/button'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { avgHrTile, buildActivityMetrics } from '@/features/activities/utils/metrics'
import {
  activityTypeIsCycling,
  activityTypeIsVirtual,
  presentActivityType,
} from '@/features/activities/utils/activityType'
import {
  buildMetricVisibility,
  canViewField,
  isActivityOwner,
} from '@/features/activities/utils/privacy'
import { cn } from '@/lib/utils'

const props = defineProps<{
  /** The feed activity to render. */
  activity: ActivitySummary
  /** The viewer's unit system. */
  units: Units
  /** The viewer's user id, or `null` when unauthenticated. */
  currentUserId: string | null
  /** Emphasize the latest ride at the top of the feed. */
  featured?: boolean
  monthDistance?: number
}>()

const { t, locale } = useI18n()
const { unitLabel, percent } = useUnitFormat()

const { data: currentUser } = useCurrentUser()
const ownerQuery = useActivityOwnerQuery(() => props.activity)

const isOwner = computed(() => isActivityOwner(props.activity, props.currentUserId))

const highlight = computed(() => {
  const a = props.activity
  if (!a.isHidden && activityTypeIsCycling(a.activityType)) {
    if (a.distance >= 100_000) return { label: t('home.creation.century'), icon: Award }
    if ((a.elevationGain ?? 0) >= 1000) return { label: t('home.creation.ascent'), icon: Mountain }
  }
  if (!a.isHidden && props.monthDistance && a.distance > 0 && props.monthDistance > a.distance) {
    const share = Math.round((a.distance / props.monthDistance) * 100)
    if (share > 0 && share < 100)
      return { label: t('home.creation.monthShare', { share: percent(share) }), share }
  }
  return null
})

/** The activity owner's identity: self from cache, others from the query. */
const owner = computed<ActivityOwner | null>(() => {
  if (currentUser.value && isOwner.value) {
    return {
      name: currentUser.value.name,
      username: currentUser.value.username,
      avatarUrl: currentUser.value.avatarUrl,
    }
  }
  return ownerQuery.data.value ?? null
})

const presentation = computed(() => presentActivityType(props.activity.activityType))
const isVirtual = computed(() => activityTypeIsVirtual(props.activity.activityType))
/** A trainer ride: no route to draw and no climbing, so the card leads with effort instead. */
const isIndoor = computed(() => props.activity.activityType === 'indoor_ride')

const VISIBILITY_LABEL_KEYS: Record<ActivityVisibility, string> = {
  public: 'activities.visibility.public',
  followers: 'activities.visibility.followers',
  private: 'activities.visibility.private',
}
const VISIBILITY_ICONS: Record<ActivityVisibility, LucideIcon> = {
  public: Globe,
  followers: Users,
  private: Lock,
}
const visibilityLabel = computed(() => VISIBILITY_LABEL_KEYS[props.activity.visibility])
const visibilityIcon = computed(() => VISIBILITY_ICONS[props.activity.visibility])

const canSeeStartTime = computed(() =>
  canViewField(props.activity, 'hideStartTime', props.currentUserId),
)
const canSeeLocation = computed(() =>
  canViewField(props.activity, 'hideLocation', props.currentUserId),
)

const dateTimeLabel = computed(
  () =>
    formatZonedDateTime(props.activity.startTime, props.activity.timezone, locale.value, {
      dateStyle: 'medium',
      timeStyle: canSeeStartTime.value ? 'short' : undefined,
    }) || null,
)

const locationLabel = computed(() => {
  if (!canSeeLocation.value) {
    return null
  }
  const place = props.activity.city ?? props.activity.town
  return [place, props.activity.country].filter(Boolean).join(', ') || null
})

const stravaUrl = computed(() =>
  props.activity.stravaActivityId
    ? `https://www.strava.com/activities/${props.activity.stravaActivityId}`
    : null,
)
const garminUrl = computed(() =>
  props.activity.garminActivityId
    ? `https://connect.garmin.com/modern/activity/${props.activity.garminActivityId}`
    : null,
)

const metricVisibility = computed(() => buildMetricVisibility(props.activity, props.currentUserId))

/** Distance leads, followed by the three most relevant visible metrics. */
const CARD_STATS = ['time', 'avgSpeed', 'elevationGain'] as const
/** Indoors, speed is the trainer's estimate and there is no climb: power and heart rate tell the ride. */
const INDOOR_CARD_STATS = ['time', 'avgPower', 'avgHr'] as const
const metrics = computed(() => {
  const tiles = buildActivityMetrics(props.activity, props.units, metricVisibility.value)
  const heartRate = isIndoor.value ? avgHrTile(props.activity, metricVisibility.value) : null
  if (heartRate) tiles.push(heartRate)
  const distance = tiles.find((tile) => tile.key === 'distance') ?? null
  const rest = tiles.filter((tile) => tile.key !== 'distance')
  const wanted = isIndoor.value ? INDOOR_CARD_STATS : CARD_STATS
  const picked = wanted.flatMap((key) => rest.filter((tile) => tile.key === key))
  // A ride without one of the three (no elevation, say) fills the row from the remaining figures.
  const stats = [...picked, ...rest.filter((tile) => !picked.includes(tile))].slice(0, 3)
  return { distance, stats }
})

/** Every ride is a ride: only another kind of activity, or a ride indoors, needs its type spelled out. */
const showTypeBadge = computed(() => presentation.value.badge !== 'cycling' || isIndoor.value)

/** Whether the viewer may see this activity's map (owners always can). */
const canSeeMap = computed(
  () => isOwner.value && canViewField(props.activity, 'hideMap', props.currentUserId),
)
// Fetch roughly a screen ahead, then stop observing. Cached tracks still render
// immediately on back navigation, before the browser restores the scroll offset.
const overview = useTemplateRef<HTMLElement>('overview')
const nearFeedViewport = ref(typeof IntersectionObserver === 'undefined')
useInfiniteScroll(
  computed(() => (canSeeMap.value && !nearFeedViewport.value ? overview.value : null)),
  () => {
    nearFeedViewport.value = true
  },
  { rootMargin: '1080px 0px' },
)
const routePreviewQuery = useRoutePreviewQuery(
  () => props.activity.id,
  () => canSeeMap.value && nearFeedViewport.value,
)
const hasRoutePreview = computed(
  () => canSeeMap.value && (routePreviewQuery.data.value?.length ?? 0) >= 2,
)
// Without a route (an indoor ride, a file without GPS), the power and heart-rate outline takes the map's place.
const wantsEffortPreview = computed(
  () =>
    routePreviewQuery.isSuccess.value &&
    !hasRoutePreview.value &&
    ((metricVisibility.value.power && !!props.activity.averagePower) ||
      (metricVisibility.value.hr && !!props.activity.averageHr)),
)
const effortPreviewQuery = useEffortPreviewQuery(() => props.activity.id, wantsEffortPreview)
const effortPreview = computed(() => {
  const data = wantsEffortPreview.value ? effortPreviewQuery.data.value : undefined
  if (!data) return null
  const power = metricVisibility.value.power ? data.power : []
  const heartRate = metricVisibility.value.hr ? data.heartRate : []
  return power.length >= 2 || heartRate.length >= 2 ? { power, heartRate } : null
})
const hasSidePreview = computed(() => hasRoutePreview.value || !!effortPreview.value)

const emit = defineEmits<{ openRide: [event: MouseEvent] }>()
const router = useRouter()
const opening = ref(false)
const activityRoute = computed(() => ({
  name: 'activity',
  params: { id: props.activity.id },
  // Only the existing, owner-visible preview can stand in for the live map.
  state: hasRoutePreview.value
    ? { rideCard: { id: props.activity.id, owner: props.currentUserId } }
    : undefined,
}))

async function openRide(event: MouseEvent) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.altKey ||
    event.ctrlKey ||
    event.shiftKey
  )
    return
  emit('openRide', event)
  if (
    (event.currentTarget as HTMLElement).hasAttribute('data-home-create') ||
    !hasRoutePreview.value ||
    !document.startViewTransition ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  )
    return

  // RouterLink's built-in transition starts the push before taking the old
  // snapshot. A cached detail route can then replace the card in both frames.
  event.preventDefault()
  const destination = activityRoute.value
  opening.value = true
  try {
    await document.startViewTransition(async () => {
      await router.push(destination)
    }).finished
  } finally {
    opening.value = false
  }
}

/** Route to the activity owner's profile, when their user id is known. */
const ownerRoute = computed(() =>
  props.activity.userId ? { name: 'user', params: { id: props.activity.userId } } : null,
)
</script>

<template>
  <Card
    as="article"
    :data-ride-id="activity.id"
    padding="none"
    :class="
      cn(
        'relative isolate @container flex w-full min-w-0 flex-col self-start overflow-hidden transition-colors duration-200 focus-within:border-primary hover:border-(--surface-border-hover)',
        activity.isHidden && 'border-effort/60',
      )
    "
  >
    <div
      ref="overview"
      class="ride-overview relative isolate grid min-w-0 grid-cols-1"
      :class="{ mapped: hasSidePreview }"
    >
      <ActivityRoutePreview
        v-if="hasRoutePreview"
        :activity-id="activity.id"
        :opening="opening"
        :style="opening ? { viewTransitionName: 'ride-map' } : undefined"
        class="ride-map absolute inset-y-0 end-0 -z-10 w-3/5"
      />
      <ActivityEffortPreview
        v-else-if="effortPreview"
        :power="effortPreview.power"
        :heart-rate="effortPreview.heartRate"
        class="ride-effort absolute inset-y-0 end-0 -z-10 w-2/5"
      />
      <div class="row-start-1 flex min-w-0 items-start gap-2 px-3 pt-3 @lg:px-4 @lg:pt-4">
        <UserAvatar
          v-if="!isOwner"
          :src="owner?.avatarUrl"
          :alt="owner?.name ?? ''"
          size-class="size-9"
          icon-class="size-5"
        />
        <div class="min-w-0 flex-1" :class="hasSidePreview && 'max-w-3/5'">
          <p v-if="!isOwner" class="mb-1 truncate text-hint">
            <RouterLink
              v-if="owner && ownerRoute"
              :to="ownerRoute"
              class="relative z-10 hover:underline"
            >
              <bdi>{{ owner.name }}</bdi>
            </RouterLink>
            <span v-else
              ><bdi>{{ owner ? owner.name : t('activities.athlete') }}</bdi></span
            >
          </p>
          <RouterLink
            data-ride-link
            :to="activityRoute"
            @click.capture="openRide"
            :title="activity.name"
            class="line-clamp-2 text-balance wrap-anywhere transition-colors after:absolute after:inset-0 hover:text-primary focus-visible:outline-none"
            :class="featured ? 'text-page-title' : 'text-card-heading'"
            >{{ activity.name }}</RouterLink
          >
          <p
            v-if="dateTimeLabel || locationLabel"
            class="mt-1 text-hint wrap-anywhere tabular-nums"
          >
            <span v-if="dateTimeLabel">{{ dateTimeLabel }}</span>
            <span v-if="dateTimeLabel && locationLabel"> · </span>
            <span v-if="locationLabel">{{ locationLabel }}</span>
          </p>
          <div
            v-if="
              showTypeBadge || isVirtual || activity.visibility !== 'private' || activity.isHidden
            "
            class="mt-1 flex flex-wrap items-center gap-2"
          >
            <ActivityTypeBadge
              v-if="showTypeBadge"
              :type="presentation.badge"
              :icon="presentation.icon"
            >
              {{ t(presentation.labelKey) }}
            </ActivityTypeBadge>
            <Badge v-if="isVirtual" variant="outline">{{ t('activities.virtual') }}</Badge>
            <Badge
              v-if="!activity.isHidden && activity.visibility !== 'private'"
              variant="secondary"
              class="gap-1"
            >
              <component :is="visibilityIcon" class="size-3.5 shrink-0" aria-hidden="true" />
              {{ t(visibilityLabel) }}
            </Badge>
            <Badge v-if="activity.isHidden" variant="destructive">{{
              t('activities.hidden')
            }}</Badge>
          </div>
        </div>
        <div
          v-if="isOwner"
          class="relative z-10 -mt-1 ms-auto flex shrink-0 items-center gap-1"
          :class="hasSidePreview && 'rounded-input bg-card/85 backdrop-blur-sm'"
        >
          <a
            v-if="stravaUrl"
            :href="stravaUrl"
            target="_blank"
            rel="noopener noreferrer"
            :aria-label="t('activities.openInStrava')"
            class="rounded-input p-1.5 transition-colors hover:bg-accent"
          >
            <img :src="INTEGRATION_LOGOS.stravaMark" alt="" class="size-4 object-contain" />
          </a>
          <a
            v-if="garminUrl"
            :href="garminUrl"
            target="_blank"
            rel="noopener noreferrer"
            :aria-label="t('activities.openInGarmin')"
            class="rounded-input p-1.5 transition-colors hover:bg-accent"
          >
            <img :src="INTEGRATION_LOGOS.garminApp" alt="" class="size-4 rounded object-contain" />
          </a>
          <ActivityActionsMenu :activity="activity" />
        </div>
      </div>

      <dl
        v-if="metrics.distance || metrics.stats.length"
        class="ride-metrics col-start-1 row-start-2 grid grid-cols-3 gap-y-3 p-3 @lg:p-4"
      >
        <div v-if="metrics.distance" class="ride-distance">
          <dt class="truncate text-hint">{{ t(metrics.distance.labelKey) }}</dt>
          <dd
            class="flex flex-wrap items-baseline gap-x-1.5 font-medium leading-tight text-foreground tabular-nums"
            :class="featured ? 'text-4xl font-semibold tracking-tight @lg:text-5xl' : 'text-2xl'"
          >
            {{ metrics.distance.value }}
            <span v-if="metrics.distance.unit" class="text-unit whitespace-nowrap">{{
              unitLabel(metrics.distance.unit)
            }}</span>
          </dd>
        </div>
        <div
          v-for="(metric, i) in metrics.stats"
          :key="metric.key"
          class="min-w-0"
          :class="i > 0 && 'border-s border-(--surface-border) ps-2 @lg:ps-3'"
        >
          <dt class="truncate text-hint" :title="t(metric.labelKey)">
            <template v-if="metric.key === 'elevationGain'">
              <span class="@min-[22rem]:hidden">{{ t('activities.track.gain') }}</span>
              <span class="hidden @min-[22rem]:inline">{{ t(metric.labelKey) }}</span>
            </template>
            <template v-else>{{ t(metric.labelKey) }}</template>
          </dt>
          <dd
            class="mt-0.5 flex flex-wrap items-baseline gap-x-1 text-card-heading tabular-nums @lg:text-metric @4xl:text-2xl"
          >
            {{ metric.value }}
            <span v-if="metric.unit" class="text-unit whitespace-nowrap">{{
              unitLabel(metric.unit)
            }}</span>
          </dd>
        </div>
      </dl>
    </div>
    <div
      v-if="featured && isOwner"
      class="relative z-10 mx-3 mb-3 flex items-center gap-2 rounded-input p-1 @lg:mx-4"
      :class="highlight?.icon ? 'bg-goal/10' : 'bg-primary/5'"
    >
      <span
        v-if="highlight?.icon"
        class="ms-1 grid size-8 shrink-0 place-items-center rounded-full bg-goal/15 ring-1 ring-goal/40 ring-inset"
        aria-hidden="true"
      >
        <component :is="highlight.icon" class="size-5 text-foreground" />
      </span>
      <svg
        v-else-if="highlight?.share"
        viewBox="0 0 32 32"
        aria-hidden="true"
        class="ms-1 size-7 shrink-0 -rotate-90 fill-none stroke-current text-info"
        stroke-width="4"
      >
        <circle cx="16" cy="16" r="12" opacity="0.2" />
        <circle
          cx="16"
          cy="16"
          r="12"
          pathLength="100"
          :stroke-dasharray="highlight.share + ' 100'"
        />
      </svg>
      <span
        data-milestone
        class="min-w-0 flex-1 text-sm font-medium text-balance tabular-nums"
        :class="highlight ? 'text-foreground' : 'ps-2 text-muted-foreground'"
        >{{ highlight?.label ?? t('home.creation.studioHint') }}</span
      >
      <Button as-child class="min-h-11">
        <RouterLink
          data-home-create
          :to="{ name: 'activity-create', params: { id: activity.id } }"
          @click.capture="openRide"
        >
          <Sparkles aria-hidden="true" />{{ t('home.creation.create') }}
        </RouterLink>
      </Button>
    </div>
    <HomeActivityNote
      v-if="activity.description?.trim()"
      :activity-id="activity.id"
      :key="activity.description"
      :source="activity.description"
      class="mx-3 mb-3 @lg:mx-4 @lg:mb-4"
    />
    <ActivityGallery
      class="relative z-10 mx-3 mb-3 @lg:mx-4 @lg:mb-4"
      :points="[]"
      :activity-id="activity.id"
      :is-owner="isOwner"
      feed
    />
  </Card>
</template>

<style scoped>
@reference "../../../assets/main.css";
@media (prefers-reduced-motion: no-preference) {
  .ride-overview {
    transition: scale 140ms ease-out;
  }
  .ride-overview:has([data-ride-link]:active) {
    scale: 0.99;
    transition-duration: 60ms;
  }
}
.ride-map {
  mask-image: linear-gradient(to bottom, black 80%, transparent);
}
.ride-distance {
  grid-column: 1 / -1;
}
.ride-distance dt {
  @apply sr-only;
}
@container (width < 46rem) {
  .ride-map {
    bottom: 3.5rem;
  }
  /* Unlike the faded map, the outline must clear the metric labels below it. */
  .ride-effort {
    bottom: 4.5rem;
  }
  .ride-metrics {
    grid-template-columns: 1fr 1.4fr 0.9fr;
    @apply pt-1;
  }
}
@container (width < 22rem) {
  .ride-metrics > div:not(.ride-distance) dd {
    @apply text-base;
  }
  .ride-metrics .text-unit {
    @apply text-micro;
  }
}
@container (width >= 46rem) {
  .mapped .ride-metrics {
    width: 64%;
  }
  .ride-metrics:has(.ride-distance) {
    grid-template-columns: 1.15fr 1fr 1.35fr 0.85fr;
  }
  .ride-distance {
    grid-column: auto;
  }
  .ride-distance dt {
    @apply not-sr-only;
  }
  .ride-distance + div {
    @apply border-s border-(--surface-border) ps-3;
  }
  .ride-distance dd {
    @apply mt-0.5 text-2xl leading-tight;
  }
}
@container (width >= 56rem) {
  .ride-distance dd {
    @apply text-3xl leading-none;
  }
}
</style>
