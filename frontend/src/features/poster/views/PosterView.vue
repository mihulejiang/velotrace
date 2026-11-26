<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowLeft, Download, ImagePlus } from '@lucide/vue'

import type { ActivityMedia } from '@/features/activities/types'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { resolveImageSource } from '@/components/ui/image/imageSource'
import { useToasts } from '@/composables/useToasts'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAppConfig } from '@/features/config/composables/useAppConfig'
import {
  useActivityMediaQuery,
  useActivityQuery,
  useActivityStreamsQuery,
  useDisplayUnits,
} from '@/features/activities/composables/useActivityDetail'
import { buildActivityMetrics } from '@/features/activities/utils/metrics'
import {
  buildMetricVisibility,
  canViewField,
  streamMetricVisibility,
} from '@/features/activities/utils/privacy'
import { withVisibleMetrics } from '@/features/activities/utils/trackSegment'
import { buildAlignedTrack } from '@/features/activities/utils/trackTelemetry'
import { formatZonedDateTime } from '@/utils/datetime'
import { isUuid } from '@/utils/validation'
import PosterMap from '../components/PosterMap.vue'
import { POSTER_MAP_STYLES, posterAttribution } from '../utils/posterMapStyles'
import { POSTER_SIZES, type PosterSizeId } from '../utils/posterLayout'
import { drawCover, drawPosterOverlay, type PosterContent } from '../utils/posterRender'

type BackgroundKind = 'map' | 'photo' | 'local' | 'color'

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
const { data: media } = useActivityMediaQuery(activityId)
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
const routeCoords = computed(() =>
  canShowRoute.value ? track.value.map((p) => [p.lng, p.lat] as const) : [],
)

const metricTiles = computed(() =>
  activity.value
    ? buildActivityMetrics(
        activity.value,
        units.value,
        buildMetricVisibility(activity.value, currentUserId.value),
      )
    : [],
)

// --- Options ---
const sizeId = ref<PosterSizeId>('portrait')
const size = computed(() => POSTER_SIZES.find((s) => s.id === sizeId.value) ?? POSTER_SIZES[0])
const background = ref<BackgroundKind>('map')
const mapStyleId = ref('dark')
const mapStyle = computed(
  () => POSTER_MAP_STYLES.find((s) => s.id === mapStyleId.value) ?? POSTER_MAP_STYLES[0]!,
)
const routeColor = ref(mapStyle.value.routeColor)
watch(mapStyle, (style) => (routeColor.value = style.routeColor))
const ROUTE_COLORS = ['#f97316', '#e11d48', '#facc15', '#22d3ee', '#22c55e', '#ffffff', '#111827']
const BACKGROUND_COLORS = ['#0f172a', '#1a1a18', '#14532d', '#7c2d12', '#f1efe8']
const backgroundColor = ref(BACKGROUND_COLORS[0]!)
const textTheme = ref<'light' | 'dark'>('light')
const scrim = ref(true)
const showProfile = ref(true)
const showBrand = ref(true)
const title = ref('')
const selectedMetrics = ref<string[]>([])

watch(
  activity,
  (a) => {
    if (!a) return
    title.value = a.name
  },
  { immediate: true },
)
watch(
  metricTiles,
  (tiles) => {
    if (selectedMetrics.value.length === 0)
      selectedMetrics.value = tiles.slice(0, 4).map((m) => m.key)
  },
  { immediate: true },
)
watch(canShowRoute, (can) => {
  if (!can && background.value === 'map') background.value = 'color'
})

function toggleMetric(key: string): void {
  selectedMetrics.value = selectedMetrics.value.includes(key)
    ? selectedMetrics.value.filter((k) => k !== key)
    : metricTiles.value
        .filter((m) => m.key === key || selectedMetrics.value.includes(m.key))
        .map((m) => m.key)
}

const subtitle = computed(() => {
  const a = activity.value
  if (!a) return ''
  const date =
    formatZonedDateTime(a.startTime, a.timezone, locale.value, { dateStyle: 'long' }) || ''
  const place = a.city ?? a.town
  return [date, place].filter(Boolean).join(' · ')
})

const content = computed<PosterContent>(() => {
  const elevations = track.value.map((p) => p.elevationM)
  const step = Math.max(1, Math.floor(elevations.length / 240))
  return {
    title: title.value,
    subtitle: subtitle.value,
    metrics: metricTiles.value
      .filter((m) => selectedMetrics.value.includes(m.key))
      .map((m) => ({
        label: t(m.labelKey),
        value: m.value,
        unit: m.unit ? unitLabel(m.unit) : '',
      })),
    elevations: showProfile.value ? elevations.filter((_, i) => i % step === 0) : null,
    // On the map the route is a map layer; elsewhere the overlay draws its shape.
    route: background.value === 'map' || !canShowRoute.value ? null : routeCoords.value,
    routeColor: routeColor.value,
    brand: showBrand.value ? config.value.branding.appName : null,
    attribution:
      background.value === 'map' && canShowRoute.value ? posterAttribution(mapStyle.value) : null,
  }
})

// --- Backgrounds ---
const photos = computed<ActivityMedia[]>(() => media.value ?? [])
const selectedPhotoId = ref<string | null>(null)
watch(photos, (list) => {
  if (!selectedPhotoId.value && list[0]) selectedPhotoId.value = list[0].id
})
const localPhotoUrl = ref<string | null>(null)
const localInput = ref<HTMLInputElement | null>(null)
const backgroundImage = ref<HTMLImageElement | null>(null)

function onLocalPhoto(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (localPhotoUrl.value) URL.revokeObjectURL(localPhotoUrl.value)
  localPhotoUrl.value = URL.createObjectURL(file)
  background.value = 'local'
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    // Remote (presigned) photos must come with CORS so the canvas stays exportable.
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`image failed: ${src}`))
    img.src = src
  })
}

const backgroundSrc = computed(() => {
  if (background.value === 'local') return localPhotoUrl.value
  if (background.value === 'photo') {
    const photo = photos.value.find((p) => p.id === selectedPhotoId.value)
    return photo ? resolveImageSource(photo.url) : null
  }
  return null
})
watch(
  backgroundSrc,
  async (src) => {
    backgroundImage.value = null
    if (!src) return
    try {
      const img = await loadImage(src)
      if (backgroundSrc.value === src) backgroundImage.value = img
    } catch {
      toasts.error(t('poster.saveError'))
    }
  },
  { immediate: true },
)

// --- Rendering ---
const backgroundCanvas = ref<HTMLCanvasElement | null>(null)
const overlayCanvas = ref<HTMLCanvasElement | null>(null)
const posterMap = ref<InstanceType<typeof PosterMap> | null>(null)
const fontFamily = ref('sans-serif')

function drawBackground(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  if ((background.value === 'photo' || background.value === 'local') && backgroundImage.value) {
    drawCover(ctx, backgroundImage.value, width, height)
  } else {
    ctx.fillStyle = backgroundColor.value
    ctx.fillRect(0, 0, width, height)
  }
}

function theme() {
  return { text: textTheme.value, scrim: scrim.value, fontFamily: fontFamily.value }
}

function redraw(): void {
  const { width, height } = size.value
  const overlay = overlayCanvas.value?.getContext('2d')
  if (overlay) {
    overlay.clearRect(0, 0, width, height)
    drawPosterOverlay(overlay, width, height, content.value, theme())
  }
  const bg = backgroundCanvas.value?.getContext('2d')
  if (bg) drawBackground(bg, width, height)
}

watch([content, size, textTheme, scrim, backgroundImage, backgroundColor, background], redraw, {
  flush: 'post',
})

onMounted(async () => {
  fontFamily.value =
    getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() ||
    'sans-serif'
  await document.fonts.ready
  redraw()
})

// --- Saving ---
const saving = ref(false)

async function save(): Promise<void> {
  const { width, height } = size.value
  saving.value = true
  try {
    const out = document.createElement('canvas')
    out.width = width
    out.height = height
    const ctx = out.getContext('2d')
    if (!ctx) throw new Error('no 2d context')
    if (background.value === 'map' && posterMap.value) {
      const mapCanvas = await posterMap.value.snapshot()
      ctx.drawImage(mapCanvas, 0, 0, width, height)
    } else {
      drawBackground(ctx, width, height)
    }
    drawPosterOverlay(ctx, width, height, content.value, theme())
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('empty image')
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    const day = activity.value?.startTime?.slice(0, 10) ?? 'ride'
    link.href = url
    link.download = `velotrace-${day}-${sizeId.value}.png`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch {
    toasts.error(t('poster.saveError'))
  } finally {
    saving.value = false
  }
}

onBeforeUnmount(() => {
  if (localPhotoUrl.value) URL.revokeObjectURL(localPhotoUrl.value)
})

const chip = (active: boolean) =>
  active
    ? 'border-transparent bg-primary text-primary-foreground'
    : 'border-border bg-card text-muted-foreground hover:text-foreground'
</script>

<template>
  <section class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-col gap-1">
        <Button v-if="activityId" as-child variant="ghost" size="sm" class="self-start">
          <RouterLink :to="{ name: 'activity', params: { id: activityId } }">
            <ArrowLeft class="size-4" />
            {{ t('poster.back') }}
          </RouterLink>
        </Button>
        <h1 class="text-page-title">{{ t('poster.title') }}</h1>
        <p class="text-body">{{ t('poster.subtitle') }}</p>
      </div>
      <Button :disabled="!activity || saving" @click="save">
        <Download class="size-4" />
        {{ saving ? t('poster.saving') : t('poster.save') }}
      </Button>
    </div>

    <Skeleton v-if="isLoading" class="h-[60dvh] w-full rounded-card" />
    <Card v-else-if="!activity" class="py-12 text-center text-body">{{
      t('poster.notFound')
    }}</Card>

    <div
      v-else
      class="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start"
    >
      <!-- Preview: canvases at export resolution, scaled down by CSS. -->
      <div class="flex justify-center">
        <div
          class="relative overflow-hidden rounded-card border border-border bg-muted"
          :style="{
            aspectRatio: `${size.width} / ${size.height}`,
            width: `min(100%, calc(75dvh * ${size.width} / ${size.height}))`,
          }"
        >
          <PosterMap
            v-if="background === 'map' && canShowRoute"
            ref="posterMap"
            class="absolute inset-0"
            :map-style="mapStyle"
            :route="routeCoords"
            :route-color="routeColor"
            :export-width="size.width"
          />
          <canvas
            v-else
            ref="backgroundCanvas"
            :width="size.width"
            :height="size.height"
            class="absolute inset-0 size-full"
          />
          <canvas
            ref="overlayCanvas"
            :width="size.width"
            :height="size.height"
            class="pointer-events-none absolute inset-0 size-full"
          />
        </div>
      </div>

      <!-- Controls -->
      <Card class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <Label>{{ t('poster.size.label') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="s in POSTER_SIZES"
              :key="s.id"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(sizeId === s.id)"
              @click="sizeId = s.id"
            >
              {{ t(s.labelKey) }}
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('poster.background.label') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="kind in ['map', 'photo', 'local', 'color'] as const"
              :key="kind"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40"
              :class="chip(background === kind)"
              :disabled="kind === 'map' && !canShowRoute"
              @click="
                kind === 'local' && !localPhotoUrl ? localInput?.click() : (background = kind)
              "
            >
              {{ t(`poster.background.${kind}`) }}
            </button>
          </div>

          <template v-if="background === 'map'">
            <div class="grid grid-cols-4 gap-1.5">
              <button
                v-for="style in POSTER_MAP_STYLES"
                :key="style.id"
                type="button"
                class="rounded-input border px-1 py-1.5 text-xs font-medium transition-colors"
                :class="chip(mapStyleId === style.id)"
                @click="mapStyleId = style.id"
              >
                {{ t(style.labelKey) }}
              </button>
            </div>
            <p class="text-hint">{{ t('poster.mapStyle.hint') }}</p>
          </template>

          <template v-else-if="background === 'photo'">
            <div v-if="photos.length > 0" class="grid grid-cols-4 gap-1.5">
              <button
                v-for="photo in photos"
                :key="photo.id"
                type="button"
                class="aspect-square overflow-hidden rounded-input border-2"
                :class="selectedPhotoId === photo.id ? 'border-primary' : 'border-transparent'"
                @click="selectedPhotoId = photo.id"
              >
                <img :src="resolveImageSource(photo.url)" alt="" class="size-full object-cover" />
              </button>
            </div>
            <p v-else class="text-hint">{{ t('poster.background.noPhotos') }}</p>
          </template>

          <template v-else-if="background === 'local'">
            <Button variant="outline" size="sm" class="self-start" @click="localInput?.click()">
              <ImagePlus class="size-4" />
              {{ t('poster.background.pickLocal') }}
            </Button>
            <p class="text-hint">{{ t('poster.background.localHint') }}</p>
          </template>

          <div v-else class="flex gap-1.5">
            <button
              v-for="color in BACKGROUND_COLORS"
              :key="color"
              type="button"
              class="size-7 rounded-full border-2"
              :class="backgroundColor === color ? 'border-primary' : 'border-border'"
              :style="{ backgroundColor: color }"
              :aria-label="color"
              @click="backgroundColor = color"
            />
          </div>
          <input
            ref="localInput"
            type="file"
            accept="image/*"
            class="hidden"
            @change="onLocalPhoto"
          />
        </div>

        <div v-if="canShowRoute" class="flex flex-col gap-2">
          <Label>{{ t('poster.route.label') }}</Label>
          <div class="flex gap-1.5">
            <button
              v-for="color in ROUTE_COLORS"
              :key="color"
              type="button"
              class="size-7 rounded-full border-2"
              :class="routeColor === color ? 'border-primary' : 'border-border'"
              :style="{ backgroundColor: color }"
              :aria-label="color"
              @click="routeColor = color"
            />
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <Label for="poster-title">{{ t('poster.text.title') }}</Label>
          <Input id="poster-title" v-model="title" />
          <div class="flex gap-1.5">
            <button
              v-for="tone in ['light', 'dark'] as const"
              :key="tone"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(textTheme === tone)"
              @click="textTheme = tone"
            >
              {{ t(`poster.text.${tone}`) }}
            </button>
          </div>
          <Switch v-model="scrim">{{ t('poster.text.scrim') }}</Switch>
          <Switch v-model="showProfile">{{ t('poster.text.profile') }}</Switch>
          <Switch v-model="showBrand">{{ t('poster.text.brand') }}</Switch>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('poster.metrics.label') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="m in metricTiles"
              :key="m.key"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(selectedMetrics.includes(m.key))"
              @click="toggleMetric(m.key)"
            >
              {{ t(m.labelKey) }}
            </button>
          </div>
        </div>
      </Card>
    </div>
  </section>
</template>
