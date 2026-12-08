<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowDown, ArrowLeft, ArrowUp, Download, ImagePlus, Move, X } from '@lucide/vue'

import type { ActivityMedia } from '@/features/activities/types'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ErrorState } from '@/components/ui/error-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Select } from '@/components/ui/select'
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
import {
  drawCover,
  drawPosterOverlay,
  type PosterContent,
  type PosterMetric,
} from '../utils/posterRender'
import {
  buildPosterFieldCatalog,
  newEntryId,
  POSTER_FIELD_KEYS,
  POSTER_TEMPLATES,
  templateEntries,
  type PosterFieldEntry,
  type PosterFieldKey,
  type PosterLayout,
  type PosterTemplate,
} from '../utils/posterFields'
import type { RouteSample } from '../utils/route3d'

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
const { data: activity, isLoading, isError, refetch } = useActivityQuery(activityId)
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

// Every field this activity can show this viewer, formatted once.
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
/** Strength of the gradient behind the text, 0–1. */
const scrim = ref(0.7)
const showProfile = ref(true)
const showBrand = ref(true)
const title = ref('')

// --- Data fields: template, placed fields, layout ---
const templateId = ref<PosterTemplate['id'] | null>(null)
const layout = ref<PosterLayout>('grid')
const entries = ref<PosterFieldEntry[]>([])

function applyTemplate(template: PosterTemplate): void {
  templateId.value = template.id
  layout.value = template.layout
  entries.value = templateEntries(template, catalog.value)
}

/** Catalog fields not yet on the poster, for the "add field" menu. */
const addableKeys = computed(() =>
  POSTER_FIELD_KEYS.filter(
    (key) => catalog.value[key] && !entries.value.some((e) => e.key === key),
  ),
)
const addChoice = ref('')
watch(addChoice, (choice) => {
  if (!choice) return
  entries.value = [
    ...entries.value,
    {
      id: newEntryId(),
      key: choice as PosterFieldKey | 'custom',
      label: choice === 'custom' ? t('poster.fields.customDefaultLabel') : '',
      value: '',
    },
  ]
  templateId.value = null
  addChoice.value = ''
})

function moveEntry(index: number, delta: -1 | 1): void {
  const next = [...entries.value]
  const [item] = next.splice(index, 1)
  if (!item) return
  next.splice(index + delta, 0, item)
  entries.value = next
  templateId.value = null
}

function removeEntry(id: string): void {
  entries.value = entries.value.filter((e) => e.id !== id)
  templateId.value = null
}

function defaultLabel(entry: PosterFieldEntry): string {
  const field = entry.key === 'custom' ? null : catalog.value[entry.key]
  return field ? t(field.labelKey) : ''
}

/** How many fields the chosen layout can show. */
const layoutCapacity = computed(() => {
  const landscape = size.value.width > size.value.height
  if (layout.value === 'strip') return landscape ? 6 : 4
  if (layout.value === 'hero') return 1 + (landscape ? 5 : 4)
  return Infinity
})

// --- Route overlay on photo / plain backgrounds ---
const routeMode = ref<'2d' | '3d'>('2d')
const routeOpacity = ref(1)
const routeScale = ref(1)
const routeBearing = ref(0)
const routePitch = ref(55)
const routeExaggeration = ref(1.5)
const routeOffset = ref({ x: 0, y: 0 })
const MAX_ROUTE_SAMPLES = 600
const routeSamples = computed<RouteSample[]>(() => {
  if (!canShowRoute.value) return []
  const step = Math.max(1, Math.ceil(track.value.length / MAX_ROUTE_SAMPLES))
  return track.value
    .filter((_, i) => i % step === 0 || i === track.value.length - 1)
    .map((p) => [p.lng, p.lat, p.elevationM] as const)
})

watch(
  activity,
  (a) => {
    if (!a) return
    title.value = a.name
  },
  { immediate: true },
)
watch(
  catalog,
  (fields) => {
    if (entries.value.length === 0 && Object.keys(fields).length > 0) {
      applyTemplate(POSTER_TEMPLATES[0]!)
    }
  },
  { immediate: true },
)
watch(canShowRoute, (can) => {
  if (!can && background.value === 'map') background.value = 'color'
})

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
    metrics: entries.value.flatMap((entry): PosterMetric[] => {
      const label = entry.label.trim() || defaultLabel(entry)
      if (entry.key === 'custom') {
        return entry.value.trim() ? [{ label, value: entry.value.trim(), unit: '' }] : []
      }
      const field = catalog.value[entry.key]
      return field
        ? [{ label, value: field.value, unit: field.unit ? unitLabel(field.unit) : '' }]
        : []
    }),
    layout: layout.value,
    elevations: showProfile.value ? elevations.filter((_, i) => i % step === 0) : null,
    // On the map the route is a map layer; elsewhere the overlay draws its shape.
    route:
      background.value === 'map' || !canShowRoute.value
        ? null
        : {
            samples: routeSamples.value,
            view: {
              mode: routeMode.value,
              bearing: routeBearing.value,
              pitch: routePitch.value,
              exaggeration: routeExaggeration.value,
            },
            opacity: routeOpacity.value,
            scale: routeScale.value,
            offsetX: routeOffset.value.x,
            offsetY: routeOffset.value.y,
          },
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

function resetRouteOverlay(): void {
  routeOffset.value = { x: 0, y: 0 }
  routeScale.value = 1
  routeBearing.value = 0
  routePitch.value = 55
  routeExaggeration.value = 1.5
  routeOpacity.value = 1
}

function onLocalPhoto(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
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

watch(
  [
    content,
    size,
    textTheme,
    scrim,
    backgroundImage,
    backgroundColor,
    background,
    overlayCanvas,
    backgroundCanvas,
  ],
  redraw,
  {
    flush: 'post',
  },
)

onMounted(async () => {
  fontFamily.value =
    getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() ||
    'sans-serif'
  await document.fonts.ready
  redraw()
})

// --- Dragging the route on the preview (photo / plain backgrounds) ---
const previewBox = ref<HTMLElement | null>(null)
let drag: { x: number; y: number; start: { x: number; y: number } } | null = null

function onDragStart(event: PointerEvent): void {
  drag = { x: event.clientX, y: event.clientY, start: { ...routeOffset.value } }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onDragMove(event: PointerEvent): void {
  const box = previewBox.value?.getBoundingClientRect()
  if (!drag || !box) return
  routeOffset.value = {
    x: drag.start.x + (event.clientX - drag.x) / box.width,
    y: drag.start.y + (event.clientY - drag.y) / box.height,
  }
}

function onDragEnd(): void {
  drag = null
}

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
    <ErrorState
      v-else-if="isError"
      :title="t('activities.error.title')"
      :description="t('activities.error.description')"
      @retry="refetch"
    >
      <template #action="{ retry }">
        <Button variant="outline" size="sm" @click="retry">{{
          t('activities.error.retry')
        }}</Button>
      </template>
    </ErrorState>
    <Card v-else-if="!activity" class="py-12 text-center text-body">{{
      t('poster.notFound')
    }}</Card>

    <div
      v-else
      class="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start"
    >
      <!-- Preview: canvases at export resolution, scaled down by CSS. -->
      <div class="flex justify-center lg:sticky lg:top-[4.25rem]">
        <div
          ref="previewBox"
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
          <!-- Drag the route overlay into place on photo / plain backgrounds. -->
          <div
            v-if="background !== 'map' && canShowRoute"
            class="absolute inset-0 cursor-move touch-none"
            :title="t('poster.route.dragHint')"
            @pointerdown="onDragStart"
            @pointermove="onDragMove"
            @pointerup="onDragEnd"
            @pointercancel="onDragEnd"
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
          <template v-if="background !== 'map'">
            <div class="flex items-center justify-between gap-2">
              <Label>{{ t('poster.route.overlay') }}</Label>
              <div class="flex gap-1.5">
                <button
                  v-for="mode in ['2d', '3d'] as const"
                  :key="mode"
                  type="button"
                  class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
                  :class="chip(routeMode === mode)"
                  @click="routeMode = mode"
                >
                  {{ t(`poster.route.${mode}`) }}
                </button>
              </div>
            </div>
            <label class="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-hint">
              {{ t('poster.route.opacity') }}
              <input
                v-model.number="routeOpacity"
                type="range"
                min="0.1"
                max="1"
                step="0.05"
                class="accent-primary"
              />
              <span class="text-end tabular-nums">{{ Math.round(routeOpacity * 100) }}%</span>
            </label>
            <label class="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-hint">
              {{ t('poster.route.size') }}
              <input
                v-model.number="routeScale"
                type="range"
                min="0.3"
                max="1.6"
                step="0.05"
                class="accent-primary"
              />
              <span class="text-end tabular-nums">{{ Math.round(routeScale * 100) }}%</span>
            </label>
            <label class="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-hint">
              {{ t('poster.route.rotation') }}
              <input
                v-model.number="routeBearing"
                type="range"
                min="-180"
                max="180"
                step="5"
                class="accent-primary"
              />
              <span class="text-end tabular-nums">{{ routeBearing }}°</span>
            </label>
            <template v-if="routeMode === '3d'">
              <label class="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-hint">
                {{ t('poster.route.tilt') }}
                <input
                  v-model.number="routePitch"
                  type="range"
                  min="20"
                  max="75"
                  step="1"
                  class="accent-primary"
                />
                <span class="text-end tabular-nums">{{ routePitch }}°</span>
              </label>
              <label class="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-hint">
                {{ t('poster.route.exaggeration') }}
                <input
                  v-model.number="routeExaggeration"
                  type="range"
                  min="0"
                  max="4"
                  step="0.1"
                  class="accent-primary"
                />
                <span class="text-end tabular-nums">{{ routeExaggeration.toFixed(1) }}×</span>
              </label>
            </template>
            <div class="flex items-center justify-between gap-2">
              <p class="inline-flex items-center gap-1 text-hint">
                <Move class="size-3.5" aria-hidden="true" />
                {{ t('poster.route.dragHint') }}
              </p>
              <Button variant="ghost" size="sm" @click="resetRouteOverlay">
                {{ t('poster.route.reset') }}
              </Button>
            </div>
          </template>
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
          <label class="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-hint">
            {{ t('poster.text.scrim') }}
            <input
              v-model.number="scrim"
              type="range"
              min="0"
              max="1"
              step="0.05"
              class="accent-primary"
            />
            <span class="text-end tabular-nums">{{ Math.round(scrim * 100) }}%</span>
          </label>
          <Switch v-model="showProfile">{{ t('poster.text.profile') }}</Switch>
          <Switch v-model="showBrand">{{ t('poster.text.brand') }}</Switch>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('poster.template.label') }}</Label>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="tpl in POSTER_TEMPLATES"
              :key="tpl.id"
              type="button"
              class="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              :class="chip(templateId === tpl.id)"
              @click="applyTemplate(tpl)"
            >
              {{ t(tpl.labelKey) }}
            </button>
          </div>
          <div class="flex items-center gap-2">
            <span class="text-hint">{{ t('poster.layout.label') }}</span>
            <div class="flex gap-1.5">
              <button
                v-for="value in ['grid', 'hero', 'strip'] as const"
                :key="value"
                type="button"
                class="rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors"
                :class="chip(layout === value)"
                @click="layout = value"
              >
                {{ t(`poster.layout.${value}`) }}
              </button>
            </div>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <Label>{{ t('poster.fields.label') }}</Label>
          <ul class="flex flex-col gap-1.5">
            <li
              v-for="(entry, index) in entries"
              :key="entry.id"
              class="flex items-center gap-1.5 rounded-input border border-border p-1.5"
              :class="index >= layoutCapacity && 'opacity-50'"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <Input
                  v-model="entry.label"
                  class="h-7 px-2 text-xs"
                  :placeholder="defaultLabel(entry) || t('poster.fields.customLabel')"
                  :aria-label="t('poster.fields.labelAria')"
                />
                <Input
                  v-if="entry.key === 'custom'"
                  v-model="entry.value"
                  class="h-7 px-2 text-xs"
                  :placeholder="t('poster.fields.customValue')"
                  :aria-label="t('poster.fields.customValue')"
                />
                <span v-else class="truncate px-1 text-hint tabular-nums">
                  {{ catalog[entry.key]?.value }}
                  {{ catalog[entry.key]?.unit ? unitLabel(catalog[entry.key]!.unit!) : '' }}
                </span>
              </div>
              <div class="flex shrink-0 flex-col">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="size-6"
                  :disabled="index === 0"
                  :aria-label="t('poster.fields.moveUp')"
                  @click="moveEntry(index, -1)"
                >
                  <ArrowUp class="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="size-6"
                  :disabled="index === entries.length - 1"
                  :aria-label="t('poster.fields.moveDown')"
                  @click="moveEntry(index, 1)"
                >
                  <ArrowDown class="size-3.5" />
                </Button>
              </div>
              <Button
                variant="ghostDestructive"
                size="icon-sm"
                class="size-7 shrink-0"
                :aria-label="t('poster.fields.remove')"
                @click="removeEntry(entry.id)"
              >
                <X class="size-3.5" />
              </Button>
            </li>
          </ul>
          <p v-if="entries.length > layoutCapacity" class="text-hint">
            {{ t('poster.fields.overflow', { count: layoutCapacity }) }}
          </p>
          <Select v-model="addChoice" class="h-8 text-xs" :aria-label="t('poster.fields.add')">
            <option value="">{{ t('poster.fields.add') }}</option>
            <option v-for="key in addableKeys" :key="key" :value="key">
              {{ t(`poster.field.${key}`) }} · {{ catalog[key]?.value }}
            </option>
            <option value="custom">{{ t('poster.fields.custom') }}</option>
          </Select>
        </div>
      </Card>
    </div>
  </section>
</template>
