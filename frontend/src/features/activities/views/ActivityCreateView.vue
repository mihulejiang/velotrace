<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowLeft, ArrowUpRight, ChevronRight, Copy, Mountain } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import SharePrivacyControls from '@/components/SharePrivacyControls.vue'
import { useCreationBack } from '@/composables/useCreationBack'
import { useShareRide } from '@/composables/useShareRide'
import { useToasts } from '@/composables/useToasts'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { detectClimbs } from '@/features/film/utils/filmEvents'
import { formatDistance, formatElevation, formatTrackRange } from '../utils/format'
import { projectRoute, routeSamples } from '@/features/poster/utils/route3d'
import { isUuid } from '@/utils/validation'
import {
  useActivityQuery,
  useActivityStreamsQuery,
  useDisplayUnits,
} from '../composables/useActivityDetail'
import CreationPreview from '../components/CreationPreview.vue'
import { distanceSeries, seriesRuns } from '@/features/poster/utils/posterSeries'
import { chartRangeQuery } from '../utils/trackSegment'
import { buildActivityMetrics } from '../utils/metrics'
import { buildMetricVisibility, isActivityOwner } from '../utils/privacy'

const route = useRoute()
const goBack = useCreationBack()
const { t } = useI18n()
const { formatMetric, unitLabel } = useUnitFormat()
const units = useDisplayUnits()
const { data: user } = useCurrentUser()
const toasts = useToasts()
const id = computed(() => {
  const raw = route.params.id
  return typeof raw === 'string' && isUuid(raw) ? raw.toLowerCase() : null
})
const { data: source, isLoading, isError, refetch } = useActivityQuery(id)
const {
  data: streams,
  isLoading: loadingTrack,
  isError: trackError,
  refetch: retryTrack,
} = useActivityStreamsQuery(id, () => !!source.value)
const { activity, track, bounds, isSegment, invalidRange, privacy, adjusted } = useShareRide(
  source,
  streams,
  id,
  true,
)
const selection = computed(() =>
  isSegment.value
    ? {
        fromM: route.query.fromM,
        toM: route.query.toM,
        fromIndex: route.query.fromIndex,
        toIndex: route.query.toIndex,
      }
    : {},
)
const fromHome = computed(() => !isSegment.value && window.history.state?.back === '/')
const scope = computed(() => t(isSegment.value ? 'home.creation.segment' : 'home.creation.full'))
const metrics = computed(() => {
  const ride = activity.value
  if (!ride) return []
  return buildActivityMetrics(ride, units.value, buildMetricVisibility(ride, null))
    .slice(0, 4)
    .map((tile) => ({
      ...tile,
      labelKey:
        tile.key === 'time' && isSegment.value ? 'activities.metrics.elapsedTime' : tile.labelKey,
    }))
})
const caption = computed(() =>
  [scope.value, ...metrics.value.map((m) => t(m.labelKey) + ' ' + formatMetric(m))].join(' · '),
)
const manual = ref(false)
watch(caption, () => {
  manual.value = false
})
async function copyCaption() {
  try {
    await navigator.clipboard.writeText(caption.value)
    manual.value = false
    toasts.success(t('home.creation.copied'))
  } catch {
    manual.value = true
  }
}

// Never draw a line across a masked neighbourhood or a GPS break.
const outline = computed(() => {
  const samples = routeSamples(track.value, 350)
  if (!samples.some((p, i) => i > 0 && !p[3])) return null
  const path = projectRoute(
    samples,
    { mode: '2d', bearing: 0, pitch: 0, exaggeration: 1 },
    { x: 12, y: 10, width: 256, height: 128 },
  )
  if (!path) return null
  return {
    d: path.top
      .map((p, i) => (!i || samples[i]![3] ? 'M' : 'L') + p.x.toFixed(1) + ' ' + p.y.toFixed(1))
      .join(' '),
    first: path.top[0]!,
    last: path.top.at(-1)!,
  }
})
const hasClimb = computed(
  () =>
    !!outline.value &&
    track.value.some((p) => p.elevationM !== null) &&
    (activity.value?.elevationGain ?? 0) > 0,
)
const headline = computed(() => (metrics.value[0] ? formatMetric(metrics.value[0]) : ''))
const ascent = computed(() => {
  const gain = activity.value?.elevationGain
  return gain == null ? '' : formatMetric(formatElevation(gain, units.value))
})
const profile = computed(() => {
  if (!hasClimb.value) return ''
  const points = track.value
  const series = distanceSeries(
    points.map((p) => p.distanceM),
    points.map((p) => p.elevationM),
    72,
    points.flatMap((p, i) => (p.breakBefore ? [i] : [])),
  )
  const runs = seriesRuns(series.values, { x: 2, y: 4, width: 116, height: 40 }, series.fractions)
  return runs
    .map((run) =>
      run.map(({ x, y }, i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join(''),
    )
    .join('')
})
// Masking changes the distance origin. A new segment must never bypass a local privacy choice.
const climbPick = computed(() => {
  const ride = activity.value
  if (!ride || isSegment.value || adjusted.value || privacy.radius || !hasClimb.value) return null
  const points = track.value
  const climb = detectClimbs(points).sort((a, b) => b.gainM - a.gainM)[0]
  if (!climb || climb.lengthM >= points.at(-1)!.distanceM) return null
  return {
    query: chartRangeQuery(points, climb.startIdx, climb.topIdx),
    label: t('home.creation.pickClimb', {
      distance: formatMetric(formatDistance(climb.lengthM, ride.activityType, units.value)),
      gain: formatMetric(formatElevation(climb.gainM, units.value)),
    }),
  }
})
const canCompare = computed(
  () =>
    !!outline.value &&
    !isSegment.value &&
    !adjusted.value &&
    !!source.value &&
    !source.value.isHidden &&
    isActivityOwner(source.value, user.value?.id ?? null),
)
const filmLengths = { film: '15', tour: '30' }
const choices = computed(() => {
  const params = { id: id.value! }
  const editor = (name: string, options: Record<string, string> = {}) => ({
    name,
    params,
    query: { ...selection.value, studio: '1', ...options },
  })
  const poster = (template: string) => editor('activity-poster', { template })
  return [
    {
      key: 'set',
      to: editor('activity-share-set'),
      show: true,
      hero: true,
    },
    {
      key: 'film',
      to: editor('activity-film', { highlight: '1', duration: filmLengths.film }),
      show: !!outline.value,
      hero: true,
    },
    { key: 'magazine', to: poster('magazine'), show: true },
    { key: 'route', to: poster('route'), show: !!outline.value },
    { key: 'sticker', to: poster('sticker'), show: true },
    { key: 'climb', to: poster('climb'), show: hasClimb.value },
    {
      key: 'tour',
      to: editor('activity-film', { duration: filmLengths.tour }),
      show: !!outline.value,
    },
    {
      key: 'summit',
      to: editor('activity-film', { template: 'climb' }),
      show: hasClimb.value,
    },
    {
      key: 'compare',
      to: { name: 'activity-compare', params, query: { studio: '1' } },
      show: canCompare.value,
    },
  ].filter((item) => item.show)
})
</script>
<template>
  <section class="mx-auto max-w-5xl space-y-2.5 sm:space-y-4">
    <header class="flex items-center justify-between gap-2">
      <h1 class="text-page-title">{{ t('home.creation.title') }}</h1>
      <Button v-if="id" as-child variant="ghost" size="lg">
        <RouterLink
          replace
          @click.capture="goBack"
          :to="
            fromHome
              ? { name: 'home' }
              : { name: 'activity', params: { id }, query: invalidRange ? {} : selection }
          "
          ><ArrowLeft aria-hidden="true" class="rtl:rotate-180" />{{
            t(fromHome ? 'home.creation.backHome' : 'home.creation.back')
          }}</RouterLink
        >
      </Button>
    </header>
    <Skeleton v-if="isLoading || loadingTrack" class="h-56 w-full rounded-card" aria-busy="true" />
    <ErrorState
      v-else-if="isError || trackError"
      :title="t('activities.error.title')"
      :description="t('activities.error.description')"
      @retry="isError ? refetch() : retryTrack()"
    >
      <template #action="{ retry }"
        ><Button variant="outline" @click="retry">{{
          t('activities.error.retry')
        }}</Button></template
      >
    </ErrorState>
    <Card v-else-if="!activity">{{ t('activities.notFound.title') }}</Card>
    <template v-else>
      <SharePrivacyControls
        :privacy="privacy"
        :is-segment="isSegment"
        :invalid-range="invalidRange"
      />
      <template v-if="!invalidRange">
        <div class="ride-print relative isolate overflow-hidden rounded-card p-4 text-white sm:p-6">
          <svg
            v-if="outline"
            class="absolute end-0 top-1 -z-10 h-28 w-[43%] sm:top-1/2 sm:h-[86%] sm:w-[40%] sm:-translate-y-1/2"
            viewBox="0 0 280 148"
            aria-hidden="true"
            fill="none"
          >
            <path
              data-track
              :d="outline.d"
              stroke="currentColor"
              stroke-linejoin="round"
              stroke-linecap="round"
              class="text-brand-light"
              stroke-width="3.5"
            />
            <circle
              :cx="outline.first.x"
              :cy="outline.first.y"
              r="5"
              class="fill-brand-dark-surface stroke-white"
              stroke-width="3"
            />
            <circle
              :cx="outline.last.x"
              :cy="outline.last.y"
              r="5"
              class="fill-effort stroke-brand-dark-surface"
              stroke-width="2"
            />
          </svg>
          <p
            class="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-brand-dark-foreground"
            :class="outline && 'max-w-[56%]'"
          >
            {{ scope }}
            <span v-if="bounds" class="whitespace-nowrap text-xs tabular-nums">{{
              formatMetric(formatTrackRange(bounds, units))
            }}</span>
          </p>
          <p
            v-if="activity.name"
            class="mt-1 line-clamp-2 text-balance wrap-anywhere text-base font-medium text-white"
            :class="outline && 'max-w-[56%]'"
          >
            {{ activity.name }}
          </p>
          <div
            v-if="metrics[0]"
            class="mt-1 flex flex-wrap items-baseline gap-x-1 text-4xl font-semibold tabular-nums sm:text-5xl"
            :class="outline && 'max-w-[56%]'"
          >
            {{ metrics[0].value }}
            <span class="text-base font-medium text-brand-light">{{
              metrics[0].unit ? unitLabel(metrics[0].unit) : t(metrics[0].labelKey)
            }}</span>
          </div>
          <dl
            class="mt-4 flex flex-wrap gap-x-5 gap-y-2 tabular-nums sm:gap-x-8"
            :class="outline && 'sm:max-w-[60%]'"
          >
            <div v-for="m in metrics.slice(1)" :key="m.key">
              <dt class="text-xs text-brand-light">{{ t(m.labelKey) }}</dt>
              <dd class="mt-0.5 text-base font-semibold">{{ formatMetric(m) }}</dd>
            </div>
          </dl>
        </div>
        <RouterLink
          v-if="climbPick && id"
          data-pick-climb
          :to="{ name: 'activity-create', params: { id }, query: climbPick.query }"
          class="flex min-h-11 items-center gap-2 rounded-input bg-primary/10 px-3 py-2 text-sm font-medium transition-colors hover:bg-primary/20"
        >
          <Mountain aria-hidden="true" class="size-4 shrink-0 text-primary" />
          <span class="grow tabular-nums">{{ climbPick.label }}</span>
          <span class="flex shrink-0 items-center gap-1 text-primary"
            >{{ t('home.creation.useClimb')
            }}<ChevronRight aria-hidden="true" class="size-4 rtl:rotate-180"
          /></span>
        </RouterLink>
        <div class="flex flex-wrap items-center justify-between gap-x-3">
          <Button as-child variant="ghost" size="lg" v-if="isSegment && id && !adjusted"
            ><RouterLink :to="{ name: 'activity-create', params: { id } }">{{
              t('home.creation.whole')
            }}</RouterLink></Button
          >
          <h2 v-else class="text-section-heading">{{ t('home.creation.choose') }}</h2>
          <Button v-if="metrics.length" variant="ghost" size="lg" @click="copyCaption"
            ><Copy aria-hidden="true" />{{ t('home.creation.caption') }}</Button
          >
        </div>
        <Card v-if="manual" role="status"
          ><p class="text-hint">{{ t('home.creation.copyFailed') }}</p>
          <p class="select-all text-body">{{ caption }}</p></Card
        >
        <p v-if="!outline" class="text-hint">{{ t('home.creation.noMap') }}</p>
        <div class="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-6">
          <RouterLink
            v-for="item in choices"
            :key="item.key"
            :data-creation="item.key"
            :to="item.to"
            class="group/choice relative flex min-w-0 gap-2 rounded-card border p-2.5 transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center sm:gap-3 sm:p-3"
            :class="[
              item.key === 'compare' ? 'items-center' : 'max-sm:flex-col max-sm:items-start',
              item.key === 'compare' || (item.hero && !outline)
                ? 'col-span-full'
                : item.hero
                  ? 'lg:col-span-3'
                  : 'lg:col-span-2',
              item.key === 'film'
                ? 'border-effort/20 bg-effort/10'
                : item.hero
                  ? 'border-primary/20 bg-primary/10'
                  : 'border-border bg-card',
            ]"
          >
            <CreationPreview
              :kind="item.key"
              :route="outline?.d"
              :profile="profile"
              :headline="headline"
              :ascent="ascent"
              :duration="
                item.key === 'film' || item.key === 'tour' ? filmLengths[item.key] : undefined
              "
            />
            <span class="min-w-0 grow wrap-anywhere max-sm:ps-0.5">
              <span class="block text-item-title">{{ t(`home.creation.${item.key}`) }}</span>
              <span class="mt-0.5 block text-pretty text-hint">{{
                item.key === 'set' && !outline
                  ? t('home.creation.photoSetHint')
                  : t(`home.creation.${item.key}Hint`)
              }}</span>
            </span>
            <component
              :is="item.hero ? ArrowUpRight : ChevronRight"
              class="size-4 shrink-0 text-muted-foreground group-hover/choice:text-primary rtl:-scale-x-100"
              :class="item.key !== 'compare' && 'max-sm:hidden'"
              aria-hidden="true"
            />
          </RouterLink>
        </div>
        <p v-if="adjusted && !isSegment && outline" class="text-hint">
          {{ t('home.creation.compareMask') }}
        </p>
      </template>
    </template>
  </section>
</template>
<style scoped>
.ride-print {
  background:
    radial-gradient(ellipse at 84% 12%, var(--color-brand-mid), transparent 58%),
    linear-gradient(
      115deg,
      color-mix(in srgb, var(--color-ink), var(--color-black) 36%),
      var(--color-brand-dark-surface)
    );
}
.ride-print::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -2;
  background-image: radial-gradient(circle, rgb(255 255 255 / 16%) 0.8px, transparent 1px);
  background-size: 14px 14px;
  mask-image: linear-gradient(100deg, transparent 30%, black);
}
</style>
