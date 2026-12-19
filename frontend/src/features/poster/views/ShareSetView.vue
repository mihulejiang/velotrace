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
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  useActivityQuery,
  useActivityStreamsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import { buildMetricVisibility } from '@/features/activities/utils/privacy'
import { shareTrack, shareActivity } from '@/features/activities/utils/sharePrivacy'
import { downloadBlob, downloadImages } from '@/lib/download'
import { rideLocalDay } from '@/utils/datetime'
import { isUuid } from '@/utils/validation'
import type { PosterMetric } from '../utils/posterRender'
import { buildPosterFieldCatalog, type PosterFieldKey } from '../utils/posterFields'
import { routeSamples } from '../utils/route3d'
import {
  SHARE_SET_HEIGHT,
  drawShareSetPage,
  shareSetPages,
  sampleSeries,
  SHARE_SET_WIDTH,
  type ShareSetContent,
  type ShareSetSeries,
} from '../utils/shareSetRender'

const route = useRoute()
const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()
const toasts = useToasts()
const { config } = useAppConfig()
const units = useDisplayUnits()

const activityId = computed(() => {
  const raw = route.params.id
  return typeof raw === 'string' && isUuid(raw) ? raw.toLowerCase() : null
})
const { data: sourceActivity, isLoading } = useActivityQuery(activityId)
const activity = computed(() => sourceActivity.value && shareActivity(sourceActivity.value))
const activityLoaded = computed(() => !!activity.value)
const { data: streams, isLoading: streamsLoading } = useActivityStreamsQuery(
  activityId,
  activityLoaded,
)

const track = computed(() =>
  activity.value ? shareTrack(activity.value, streams.value ?? []) : [],
)
const catalog = computed(() =>
  activity.value
    ? buildPosterFieldCatalog(
        activity.value,
        track.value,
        units.value,
        buildMetricVisibility(activity.value, null),
        locale.value,
      )
    : {},
)

const title = ref('')
watch(
  [activityId, () => activity.value?.name],
  ([, name]) => {
    title.value = name ?? ''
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
  const breaks = points.flatMap((p, i) => (p.breakBefore ? [i] : []))
  const series: ShareSetSeries[] = []
  for (const [key, field, color, values] of [
    ['speed', 'avgSpeed', '#38bdf8', points.map((p) => p.speedKmh)],
    ['hr', 'avgHr', '#f43f5e', points.map((p) => p.hr)],
    ['power', 'avgPower', '#f97316', points.map((p) => p.power)],
  ] as const) {
    const average = metric(field)
    if (!average) continue
    const samples = sampleSeries(values, 500, breaks, Math.max(1, Math.round(values.length / 100)))
    if (samples.some((v, i) => Number.isFinite(v) && Number.isFinite(samples[i - 1]))) {
      series.push({
        label: t(`poster.shareSet.series.${key}`),
        unit: average.unit,
        color,
        values: samples,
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
    samples: routeSamples(points, points.length),
    breaks,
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

const pages = computed(() => shareSetPages(content.value))
const labels = computed(() =>
  pages.value.map((page, i) =>
    t('poster.shareSet.page', { n: i + 1, name: t(`poster.shareSet.heading.${page}`) }),
  ),
)
const canvases = ref<(HTMLCanvasElement | null)[]>([])
function setCanvas(index: number, el: unknown): void {
  canvases.value[index] = el instanceof HTMLCanvasElement ? el : null
}

function redraw(): void {
  pages.value.forEach((_, i) => {
    const ctx = canvases.value[i]?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, SHARE_SET_WIDTH, SHARE_SET_HEIGHT)
    drawShareSetPage(ctx, content.value, pages.value, i)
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
async function image(index: number) {
  const canvas = canvases.value[index]
  if (!canvas) throw new Error('missing canvas')
  const day = rideLocalDay(activity.value?.startTime ?? null, activity.value?.timezone ?? null)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('empty image')
  return { blob, filename: `velotrace-${day}-share-${index + 1}.png` }
}

async function download(index?: number): Promise<void> {
  saving.value = true
  try {
    const images = await Promise.all(
      (index === undefined ? pages.value.map((_, i) => i) : [index]).map(image),
    )
    const receipt =
      images.length === 1
        ? await downloadBlob(images[0]!.blob, images[0]!.filename)
        : await downloadImages(images)
    if (!receipt) return
    if (!receipt.shared) toasts.info(t('app.share.cancelled'))
    else
      toasts.info(
        images.length === 1
          ? t('app.share.handedOff')
          : t('app.share.imagesHandedOff', { n: images.length }),
      )
  } catch {
    toasts.error(t('poster.saveError'))
  } finally {
    saving.value = false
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
      <Button
        v-if="pages.length > 1"
        class="ms-auto"
        size="sm"
        :disabled="!activity || streamsLoading || saving"
        @click="download()"
      >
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
      <div
        class="grid grid-cols-2 gap-3"
        :class="pages.length === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-4'"
      >
        <figure v-for="(label, i) in labels" :key="i" class="flex flex-col gap-2">
          <canvas
            :ref="(el) => setCanvas(i, el)"
            :width="SHARE_SET_WIDTH"
            :height="SHARE_SET_HEIGHT"
            class="aspect-3/4 w-full rounded-card shadow-sm"
            role="img"
            :aria-label="label"
          />
          <figcaption class="flex items-center justify-between gap-2">
            <span class="text-meta text-foreground">{{ label }}</span>
            <Button
              variant="outline"
              size="sm"
              :disabled="saving || streamsLoading"
              @click="download(i)"
            >
              <Download class="size-4" aria-hidden="true" />
              {{ t('poster.shareSet.download') }}
            </Button>
          </figcaption>
        </figure>
      </div>
    </template>
  </section>
</template>
