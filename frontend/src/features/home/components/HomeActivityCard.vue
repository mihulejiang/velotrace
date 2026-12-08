<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { Globe, Lock, Users, type LucideIcon } from '@lucide/vue'

import type {
  ActivitySummary,
  ActivityOwner,
  ActivityVisibility,
} from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'

import { Card } from '@/components/ui/card'
import { ActivityTypeBadge } from '@/components/ui/activity-type-badge'
import { Badge } from '@/components/ui/badge'
import { SafeHtml } from '@/components/federation'
import UserAvatar from '@/components/UserAvatar.vue'
import ActivityActionsMenu from '@/features/activities/components/ActivityActionsMenu.vue'
import ActivityGallery from '@/features/activities/components/ActivityGallery.vue'
import ActivityRoutePreview from '@/features/activities/components/ActivityRoutePreview.vue'
import { INTEGRATION_LOGOS } from '@/constants/integrationLogos'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useActivityOwnerQuery } from '@/features/activities/composables/useActivityDetail'
import { useRoutePreviewQuery } from '@/features/heatmap/composables/useHeatmapQuery'
import { formatZonedDateTime } from '@/utils/datetime'
import { metricPillValueVariants } from '@/components/ui/metric-pill'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { buildActivityMetrics } from '@/features/activities/utils/metrics'
import {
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
}>()

const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()

const { data: currentUser } = useCurrentUser()
const ownerQuery = useActivityOwnerQuery(() => props.activity)

const isOwner = computed(() => isActivityOwner(props.activity, props.currentUserId))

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

/** The card leads with distance; three more figures sit under it, the rest are on the activity page. */
const CARD_STATS = ['time', 'avgSpeed', 'elevationGain'] as const
const metrics = computed(() => {
  const tiles = buildActivityMetrics(props.activity, props.units, metricVisibility.value)
  const distance = tiles.find((tile) => tile.key === 'distance') ?? null
  const rest = tiles.filter((tile) => tile.key !== 'distance')
  const picked = CARD_STATS.flatMap((key) => rest.filter((tile) => tile.key === key))
  // A ride without one of the three (no elevation, say) fills the row from the remaining figures.
  const stats = [...picked, ...rest.filter((tile) => !picked.includes(tile))].slice(0, 3)
  return { distance, stats }
})

/** Every ride is a ride: only another kind of activity needs its type spelled out. */
const showTypeBadge = computed(() => presentation.value.badge !== 'cycling')

/** Whether the viewer may see this activity's map (owners always can). */
const canSeeMap = computed(() => canViewField(props.activity, 'hideMap', props.currentUserId))

const routePreviewQuery = useRoutePreviewQuery(
  () => props.activity.id,
  () => isOwner.value && canSeeMap.value,
)
const hasRoutePreview = computed(() => (routePreviewQuery.data.value?.length ?? 0) >= 2)

const activityRoute = computed(() => ({ name: 'activity', params: { id: props.activity.id } }))

/** Route to the activity owner's profile, when their user id is known. */
const ownerRoute = computed(() =>
  props.activity.userId ? { name: 'user', params: { id: props.activity.userId } } : null,
)
</script>

<template>
  <Card
    :class="
      cn(
        'relative isolate flex flex-col gap-3 overflow-hidden transition-[border-color] duration-200 hover:border-(--surface-border-hover)',
        activity.isHidden && 'border-effort/60',
      )
    "
  >
    <!-- Basemap + route on the right, fading out towards the card's content. -->
    <ActivityRoutePreview
      :activity-id="activity.id"
      :enabled="isOwner && canSeeMap"
      class="absolute inset-y-0 right-0 -z-10 w-[45%]"
    />

    <!-- Athlete header -->
    <div class="flex items-start justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <UserAvatar
          v-if="!isOwner"
          :src="owner?.avatarUrl"
          :alt="owner?.name ?? ''"
          size-class="size-16"
          icon-class="size-5"
        />
        <div class="min-w-0">
          <p v-if="!isOwner" class="truncate text-item-title">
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
          <p v-if="dateTimeLabel || locationLabel" class="text-hint tabular-nums">
            <span v-if="dateTimeLabel">{{ dateTimeLabel }}</span>
            <span v-if="dateTimeLabel && locationLabel"> · </span>
            <span v-if="locationLabel">{{ locationLabel }}</span>
          </p>
          <div
            v-if="
              showTypeBadge || isVirtual || activity.visibility !== 'private' || activity.isHidden
            "
            :class="cn('mt-1.5 flex flex-wrap items-center gap-2')"
          >
            <ActivityTypeBadge
              v-if="showTypeBadge"
              :type="presentation.badge"
              :icon="presentation.icon"
            >
              {{ t(presentation.labelKey) }}
            </ActivityTypeBadge>
            <Badge v-if="isVirtual" variant="outline">{{ t('activities.virtual') }}</Badge>
            <Badge v-if="activity.visibility !== 'private'" variant="secondary" class="gap-1">
              <component :is="visibilityIcon" class="size-3.5 shrink-0" aria-hidden="true" />
              {{ t(visibilityLabel) }}
            </Badge>
            <Badge v-if="activity.isHidden" variant="destructive">{{
              t('activities.hidden')
            }}</Badge>
          </div>
        </div>
      </div>

      <div class="relative z-10 flex shrink-0 items-center gap-2">
        <a
          v-if="isOwner && stravaUrl"
          :href="stravaUrl"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="t('activities.openInStrava')"
          class="rounded-input p-1 hover:bg-accent"
        >
          <img :src="INTEGRATION_LOGOS.stravaMark" alt="" class="size-5 object-contain" />
        </a>
        <a
          v-if="isOwner && garminUrl"
          :href="garminUrl"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="t('activities.openInGarmin')"
          class="rounded-input p-1 hover:bg-accent"
        >
          <img :src="INTEGRATION_LOGOS.garminApp" alt="" class="size-5 rounded object-contain" />
        </a>
        <ActivityActionsMenu v-if="isOwner" :activity="activity" />
      </div>
    </div>

    <!-- Title (stretched link makes the whole card honestly clickable while preserving inner controls). -->
    <RouterLink
      :to="activityRoute"
      :class="
        cn(
          '-mt-1 truncate text-[17px] font-semibold tracking-tight hover:underline after:absolute after:inset-0',
          hasRoutePreview && 'max-w-[58%]',
        )
      "
    >
      {{ activity.name }}
    </RouterLink>

    <!-- Description -->
    <SafeHtml
      v-if="activity.description"
      :source="activity.description"
      markdown
      :class="cn('relative z-10 text-body', hasRoutePreview && 'max-w-[58%]')"
    />

    <!-- Distance leads; three figures under it, each keeping its own colour. -->
    <div :class="cn('flex flex-col gap-3', hasRoutePreview && 'max-w-[58%]')">
      <p v-if="metrics.distance" class="flex items-baseline gap-1.5">
        <span class="text-kpi text-primary">{{ metrics.distance.value }}</span>
        <span v-if="metrics.distance.unit" class="text-unit">{{
          unitLabel(metrics.distance.unit)
        }}</span>
      </p>
      <dl
        v-if="metrics.stats.length > 0"
        class="grid grid-cols-3 border-t border-(--surface-border) pt-2.5"
      >
        <div
          v-for="(stat, i) in metrics.stats"
          :key="stat.key"
          class="min-w-0"
          :class="i > 0 && 'border-s border-(--surface-border) ps-3'"
        >
          <dt class="truncate text-[11px] text-muted-foreground">{{ t(stat.labelKey) }}</dt>
          <dd
            :class="
              cn(metricPillValueVariants({ accent: stat.accent }), 'text-[17px] leading-snug')
            "
          >
            {{ stat.value }}
            <!-- Under the value on phones, where three columns leave no room for "km/h" beside it. -->
            <span
              v-if="stat.unit"
              class="block text-[11px] leading-tight font-normal text-muted-foreground sm:inline"
              >{{ unitLabel(stat.unit) }}</span
            >
          </dd>
        </div>
      </dl>
    </div>

    <!-- Photos only: the route preview above replaces the static map thumbnail. -->
    <ActivityGallery
      class="relative z-10"
      :points="[]"
      :activity-id="activity.id"
      :is-owner="isOwner"
      height-class="h-65"
    />
  </Card>
</template>
