<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowLeft, Download } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { useToasts } from '@/composables/useToasts'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  useActivityQuery,
  useActivityStreamsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import {
  buildMetricVisibility,
  canViewField,
  streamMetricVisibility,
} from '@/features/activities/utils/privacy'
import { withVisibleMetrics } from '@/features/activities/utils/trackSegment'
import { buildAlignedTrack } from '@/features/activities/utils/trackTelemetry'
import { rideLocalDay } from '@/utils/datetime'
import { isUuid } from '@/utils/validation'
import type { PosterMetric } from '../utils/posterRender'
import { buildPosterFieldCatalog, type PosterFieldKey } from '../utils/posterFields'
import type { RouteSample } from '../utils/route3d'
import {
  SHARE_SET_HEIGHT,
  SHARE_SET_PAGES,
  SHARE_SET_WIDTH,
  type ShareSetContent,
  type ShareSetSeries,
} from '../utils/shareSetRender'

const route = useRoute()
const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()
const toasts = useToasts()
const { data: currentUser } = useCurrentUser()
const { config } = useAppConfig()
const units = useDisplayUnits()

const activityId = computed(() => {
  const raw = route.params.id
  return typeof raw === 'string' && isUuid(raw) ? raw.toLowerCase() : null
})
const { data: activity, isLoading } = useActivityQuery(activityId)
const activityLoaded = computed(() => !!activity.value)
const { data: streams } = useActivityStreamsQuery(activityId, activityLoaded)
const currentUserId = computed(() => currentUser.value?.id ?? null)

const track = computed(() =>
  activity.value
    ? withVisibleMetrics(
        buildAlignedTrack(streams.value ?? [], activity.value),
        streamMetricVisibility(activity.value, currentUserId.value),
      )
    : [],
)
const canShowRoute = computed(
  () =>
    !!activity.value &&
    canViewField(activity.value, 'hideMap', currentUserId.value) &&
    track.value.length > 1,
)
const catalog = computed(() =>
  activity.value
    ? buildPosterFieldCatalog(
        activity.value,
        track.value,
        units.value,
        buildMetricVisibility(activity.value, currentUserId.value),
        locale.value,
      )
    : {},
)

const title = ref('')
watch(
  activity,
  (a) => {
    if (a && !title.value) title.value = a.name ?? ''
  },
  { immediate: true },
)

function metric(key: PosterFieldKey): PosterMetric | null {
  const field = catalog.value[key]
  return field
    ? {
        label: t(field.labelKey),
        value: field.value,
        unit: field.unit ? unitLabel(field.unit) : '',
      }
    : null
}
const pick = (keys: PosterFieldKey[]) =>
  keys.map(metric).filter((m): m is PosterMetric => m !== null)

const fontFamily = ref('sans-serif')
const content = computed<ShareSetContent>(() => {
  const points = track.value
  const series: ShareSetSeries[] = []
  for (const [key, field, color, values] of [
    ['speed', 'avgSpeed', '#38bdf8', points.map((p) => p.speedKmh)],
    ['hr', 'avgHr', '#f43f5e', points.map((p) => p.hr)],
    ['power', 'avgPower', '#f97316', points.map((p) => p.power)],
  ] as const) {
    const average = metric(field)
    if (average && values.some((v) => v !== null)) {
      series.push({
        label: t(`poster.shareSet.series.${key}`),
        unit: average.unit,
        color,
        values,
        average: `${t('poster.shareSet.average')} ${average.value} ${average.unit}`.trim(),
      })
    }
  }
  const distance = metric('distance')
  return {
    title: title.value || activity.value?.name || '',
    subtitle: pick(['date', 'location'])
      .map((m) => m.value)
      .join(' · '),
    hero: pick(['distance', 'time', 'elevationGain']),
    metrics: pick([
      'distance',
      'time',
      'avgSpeed',
      'maxSpeed',
      'elevationGain',
      'maxElevation',
      'avgPower',
      'normalizedPower',
      'avgHr',
      'maxHr',
      'avgCadence',
      'calories',
    ]),
    samples: canShowRoute.value ? points.map((p): RouteSample => [p.lng, p.lat, p.elevationM]) : [],
    elevations: points.map((p) => p.elevationM),
    routeFacts: pick(['elevationGain', 'elevationLoss', 'maxElevation', 'maxGrade']),
    series,
    distanceLabel: distance ? `${distance.value} ${distance.unit}` : '',
    headings: {
      route: t('poster.shareSet.heading.route'),
      data: t('poster.shareSet.heading.data'),
      charts: t('poster.shareSet.heading.charts'),
    },
    brand: config.value.branding.appName,
    routeColor: '#f97316',
    fontFamily: fontFamily.value,
  }
})

const canvases = ref<(HTMLCanvasElement | null)[]>([])
function setCanvas(index: number, el: unknown): void {
  canvases.value[index] = el instanceof HTMLCanvasElement ? el : null
}

function redraw(): void {
  SHARE_SET_PAGES.forEach((draw, i) => {
    const ctx = canvases.value[i]?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, SHARE_SET_WIDTH, SHARE_SET_HEIGHT)
    draw(ctx, content.value)
  })
}
watch(content, () => void nextTick(redraw))
onMounted(async () => {
  fontFamily.value =
    getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() ||
    'sans-serif'
  await document.fonts.ready
  redraw()
})

const saving = ref(false)
async function download(index: number): Promise<void> {
  const canvas = canvases.value[index]
  if (!canvas) return
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('empty image')
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  const day = rideLocalDay(activity.value?.startTime ?? null, activity.value?.timezone ?? null)
  link.href = url
  link.download = `velotrace-${day}-share-${index + 1}.png`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function downloadAll(): Promise<void> {
  saving.value = true
  try {
    for (let i = 0; i < SHARE_SET_PAGES.length; i++) {
      await download(i)
      // Browsers drop rapid successive downloads; space them out.
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
  } catch {
    toasts.error(t('poster.saveError'))
  } finally {
    saving.value = false
  }
}
async function downloadOne(index: number): Promise<void> {
  try {
    await download(index)
  } catch {
    toasts.error(t('poster.saveError'))
  }
}
</script>

<template>
  <section class="flex flex-col gap-3">
    <div class="glass flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-3 py-2">
      <Button v-if="activityId" as-child variant="ghost" size="sm" class="h-8 rounded-full">
        <RouterLink :to="{ name: 'activity', params: { id: activityId } }">
          <ArrowLeft class="size-4" aria-hidden="true" />
          {{ t('poster.back') }}
        </RouterLink>
      </Button>
      <h1 class="text-item-title font-semibold">{{ t('poster.shareSet.title') }}</h1>
      <p class="text-hint">{{ t('poster.shareSet.subtitle') }}</p>
      <Button class="ms-auto" size="sm" :disabled="!activity || saving" @click="downloadAll">
        <Download class="size-4" aria-hidden="true" />
        {{ saving ? t('poster.saving') : t('poster.shareSet.downloadAll') }}
      </Button>
    </div>

    <Skeleton v-if="isLoading" class="h-96 w-full" />
    <Card v-else-if="!activity" class="text-hint">{{ t('poster.notFound') }}</Card>
    <template v-else>
      <Card class="flex flex-wrap items-end gap-3">
        <div class="flex min-w-64 flex-1 flex-col gap-1">
          <Label for="share-set-title">{{ t('poster.shareSet.titleLabel') }}</Label>
          <Input id="share-set-title" v-model="title" maxlength="60" />
        </div>
        <p class="text-hint">{{ t('poster.shareSet.localOnly') }}</p>
      </Card>
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <figure v-for="(_, i) in SHARE_SET_PAGES" :key="i" class="flex flex-col gap-2">
          <canvas
            :ref="(el) => setCanvas(i, el)"
            :width="SHARE_SET_WIDTH"
            :height="SHARE_SET_HEIGHT"
            class="aspect-3/4 w-full rounded-card shadow-sm"
            role="img"
            :aria-label="t(`poster.shareSet.page${i + 1}`)"
          />
          <figcaption class="flex items-center justify-between gap-2">
            <span class="text-meta text-foreground">{{ t(`poster.shareSet.page${i + 1}`) }}</span>
            <Button variant="outline" size="sm" @click="downloadOne(i)">
              <Download class="size-4" aria-hidden="true" />
              {{ t('poster.shareSet.download') }}
            </Button>
          </figcaption>
        </figure>
      </div>
    </template>
  </section>
</template>
