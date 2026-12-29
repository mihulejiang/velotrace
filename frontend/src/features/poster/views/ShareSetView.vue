<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchPostEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Plus, X } from '@lucide/vue'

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
import { parseStreamTime } from '@/features/activities/utils/trackTelemetry'
import { STREAM_TYPE } from '@/features/activities/types'
import { buildMetricVisibility } from '@/features/activities/utils/privacy'
import { useShareRide } from '@/composables/useShareRide'
import SharePrivacyControls from '@/components/SharePrivacyControls.vue'
import PosterWorkspace from '../components/PosterWorkspace.vue'
import { usePosterDraft } from '../composables/usePosterDraft'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ErrorState } from '@/components/ui/error-state'
import {
  formatDistance,
  formatSpeed,
  speedToDisplay,
  speedUnitLabel,
  formatElevation,
  type FormattedMetric,
} from '@/features/activities/utils/format'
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
  distanceSeries,
  type Page,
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
const { data: sourceActivity, isLoading, isError, refetch } = useActivityQuery(activityId)
const activityLoaded = computed(() => !!sourceActivity.value)
const {
  data: streams,
  isLoading: streamsLoading,
  isError: streamError,
  refetch: reloadStreams,
} = useActivityStreamsQuery(activityId, activityLoaded)
const { activity, track, privacy, invalidRange, isSegment, scopeKey, rangePending } = useShareRide(
  sourceActivity,
  streams,
  activityId,
)
const ready = computed(
  () =>
    !!activity.value &&
    !isError.value &&
    !streamError.value &&
    !streamsLoading.value &&
    !invalidRange.value &&
    !rangePending.value,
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

const order = ref<Page[]>([])
interface Note {
  text: string
  metres: number
  /** A point in the selected range, before masking. Undefined for older drafts. */
  originalIndex?: number | null
}
const notes = ref<Note[]>([])
const photos = ref<Partial<Record<'cover' | 'story', HTMLImageElement>>>({})
const readingPhoto = ref(false)
const active = ref<Page>('cover')
const panel = ref('pages')

function formatted(value: FormattedMetric): string {
  return [value.value, value.unit ? unitLabel(value.unit) : ''].filter(Boolean).join(' ')
}
function distanceLabel(metres: number): string {
  return activity.value
    ? formatted(formatDistance(metres, activity.value.activityType, units.value))
    : ''
}
const lengthM = computed(() => track.value.at(-1)?.distanceM ?? 0)
const highlights = computed(() => {
  const result: ShareSetContent['highlights'] = []
  const ride = activity.value
  if (!ride) return []
  const measuredPeakTimes = new Set<number>()
  if (isSegment.value && ride.maxSpeed != null) {
    const speed = streams.value?.find((stream) => stream.streamType === STREAM_TYPE.velocity)
    for (const reading of speed?.waypoints ?? []) {
      if (reading.vel == null || Math.abs(reading.vel - ride.maxSpeed) > 1e-7) continue
      const time = parseStreamTime(reading.time)
      if (time != null) measuredPeakTimes.add(time)
    }
  }
  for (const [key, field] of [
    ['elevationM', 'maxElevation'],
    ['gradePct', 'maxGrade'],
    ['speedKmh', 'maxSpeed'],
  ] as const) {
    let peak = -Infinity
    let metres = 0
    for (const p of track.value) {
      const value = p[key]
      // The chart may interpolate towards a sensor reading outside the
      // selection. Only locate the measured segment maximum on the public axis.
      if (
        key === 'speedKmh' &&
        isSegment.value &&
        (ride.maxSpeed == null ||
          value == null ||
          Math.abs(value - ride.maxSpeed * 3.6) > 1e-7 ||
          p.timestampMs == null ||
          !measuredPeakTimes.has(p.timestampMs))
      )
        continue
      if (value !== null && Number.isFinite(value) && value > peak) {
        peak = value
        metres = p.distanceM
      }
    }
    if (!Number.isFinite(peak) || (key !== 'elevationM' && peak <= 0)) continue
    const value =
      key === 'speedKmh'
        ? formatSpeed(peak / 3.6, ride.activityType, units.value)
        : key === 'elevationM'
          ? formatElevation(peak, units.value)
          : { value: peak.toFixed(1), unit: null }
    result.push({
      metric: {
        label: t(`poster.field.${field}`),
        value: value.value,
        unit: value.unit ? unitLabel(value.unit) : '%',
      },
      distance: distanceLabel(metres),
    })
  }
  return result
})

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
const telemetry = computed(() => {
  const points = track.value
  const distances = points.map((p) => p.distanceM)
  const breaks = points.flatMap((p, i) => (p.breakBefore ? [i] : []))
  const series: ShareSetSeries[] = []
  const ride = activity.value
  const speeds = points.map((p) =>
    !ride || p.speedKmh === null
      ? null
      : speedToDisplay(p.speedKmh / 3.6, ride.activityType, units.value),
  )
  for (const [key, field, color, values, unit] of [
    [
      'speed',
      'avgSpeed',
      '#38bdf8',
      speeds,
      ride ? speedUnitLabel(ride.activityType, units.value) : null,
    ],
    ['hr', 'avgHr', '#f43f5e', points.map((p) => p.hr), 'bpm'],
    ['power', 'avgPower', '#f97316', points.map((p) => p.power), 'w'],
  ] as const) {
    const average = metric(field)
    if (!unit) continue
    const samples = distanceSeries(
      distances,
      values,
      500,
      breaks,
      Math.max(1, Math.round(values.length / 100)),
    )
    if (
      samples.values.some((v, i) => Number.isFinite(v) && Number.isFinite(samples.values[i - 1]))
    ) {
      series.push({
        label: t(`poster.shareSet.series.${key}`),
        unit: unitLabel(unit),
        color,
        ...samples,
        average: average
          ? `${t('poster.shareSet.average')} ${average.value} ${average.unit}`.trim()
          : '',
      })
    }
  }
  return {
    samples: routeSamples(points, points.length),
    breaks,
    distances,
    elevations: points.map((p) => p.elevationM),
    series,
  }
})

const metrics = computed(() =>
  pick([
    'distance',
    'time',
    'elapsedTime',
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
)
const available = computed(() => {
  const result = shareSetPages({ ...telemetry.value, metrics: metrics.value })
  if (highlights.value.length) result.push('highlights')
  result.push('story')
  return result
})
const { title, viewerId, editorContext, exportKey } = usePosterDraft(
  'set',
  scopeKey,
  sourceActivity,
  activity,
  ready,
  { order, notes },
  () => {
    order.value = available.value.filter((page) => page !== 'story' && page !== 'highlights')
    active.value = order.value[0]!
    photos.value = {}
  },
)
watch(
  invalidRange,
  (invalid) => {
    if (invalid) panel.value = 'privacy'
  },
  { immediate: true },
)
watch(
  editorContext,
  () => {
    photos.value = {}
    active.value = 'cover'
  },
  { flush: 'sync' },
)
const pages = computed<Page[]>(() => {
  const items = order.value.filter((page) => available.value.includes(page))
  return items.length ? items : ['cover']
})
const index = computed(() => Math.max(0, pages.value.indexOf(active.value)))
// Use visible metres only for manual input and the one-time migration of old drafts.
// Equal distances across a break retain the recorded fix selected by the rider.
function closestSample(metres: number) {
  const points = track.value
  let lo = 0
  let hi = points.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (points[mid]!.distanceM < metres) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && metres - points[lo - 1]!.distanceM <= points[lo]!.distanceM - metres) lo--
  return lo
}
function placeNote(note: Note, sample: number) {
  const point = track.value[sample]
  if (!point) return
  note.originalIndex = point.originalIndex ?? point.index
  note.metres = point.distanceM
}
watch(
  [notes, track, ready],
  () => {
    if (!ready.value || !track.value.length) return
    for (const note of notes.value) {
      if (note.originalIndex === undefined) placeNote(note, closestSample(note.metres))
    }
  },
  { immediate: true },
)

const positions = computed(() =>
  notes.value.map((note) => {
    const sample =
      note.originalIndex == null
        ? -1
        : track.value.findIndex((p) => (p.originalIndex ?? p.index) === note.originalIndex)
    const point = track.value[sample]
    return {
      text: note.text.trim(),
      sample,
      hidden: !point && note.originalIndex != null,
      distance: point && lengthM.value ? distanceLabel(point.distanceM) : '',
    }
  }),
)
const moments = computed(() => positions.value.filter((moment) => moment.text && !moment.hidden))
function placeFirst(note: Note) {
  active.value = 'story'
  placeNote(note, 0)
}
function pickMoment(i: number, event: Event) {
  active.value = 'story'
  const slider = event.target as HTMLInputElement
  const sample = closestSample(slider.valueAsNumber)
  placeNote(notes.value[i]!, sample)
  slider.valueAsNumber = track.value[sample]!.distanceM
}
function stepMoment(i: number, step: number) {
  active.value = 'story'
  let next = positions.value[i]!.sample
  if (next < 0) next = step > 0 ? 0 : track.value.length - 1
  else {
    const metres = track.value[next]!.distanceM
    while (track.value[next]?.distanceM === metres) next += step
  }
  placeNote(notes.value[i]!, next)
}
const content = computed<ShareSetContent>(() => {
  return {
    title: title.value,
    coverPhoto: photos.value.cover,
    storyPhoto: photos.value.story,
    highlights: highlights.value,
    moments: pages.value.includes('story') ? moments.value : [],
    ...telemetry.value,
    subtitle: pick(['date', 'location'])
      .map((m) => m.value)
      .join(' · '),
    hero: pick(['distance', catalog.value.time ? 'time' : 'elapsedTime', 'elevationGain']),
    metrics: metrics.value,
    routeFacts: pick(['elevationGain', 'elevationLoss', 'maxElevation', 'maxGrade']),
    distanceLabel: distanceLabel(lengthM.value),
    headings: {
      story: t('poster.shareSet.heading.story'),
      highlights: t('poster.shareSet.heading.highlights'),
      route: t('poster.shareSet.heading.route'),
      data: t('poster.shareSet.heading.data'),
      charts: t('poster.shareSet.heading.charts'),
    },
    brand: config.value.branding.appName,
    routeColor: '#f97316',
    fontFamily: fontFamily.value,
  }
})

const emptyStory = computed(() => !photos.value.story && !moments.value.length)
const hiddenNote = computed(() => positions.value.findIndex((m) => m.text && m.hidden))
const hiddenNoteHint = computed(() =>
  t(lengthM.value > 0 ? 'poster.shareSet.hiddenNote' : 'poster.shareSet.noVisiblePoint'),
)
const storyIssue = computed(() => {
  if (!ready.value || !pages.value.includes('story')) return ''
  if (hiddenNote.value >= 0) return hiddenNoteHint.value
  return emptyStory.value ? t('poster.shareSet.emptyStory') : ''
})
const blocked = computed(() => !ready.value || readingPhoto.value || !!storyIssue.value)
// The tab mounts its slot asynchronously. Wait for the requested row itself,
// including when the editor was collapsed or the tab is already active.
const noteRows = ref<HTMLElement[]>([])
const focusNote = ref<number | null>(null)
function editStory() {
  panel.value = 'story'
  active.value = 'story'
  if (!notes.value.length) addMoment()
  focusNote.value = Math.max(0, hiddenNote.value)
}
watchPostEffect(() => {
  const i = focusNote.value
  if (i === null) return
  if (panel.value !== 'story') {
    focusNote.value = null
    return
  }
  const row = noteRows.value.find((item) => item.dataset.note === String(i))
  if (!row) return
  const selector = positions.value[i]?.hidden
    ? lengthM.value
      ? '[data-place-first]'
      : '[data-remove-note]'
    : 'input'
  const target = row.querySelector<HTMLElement>(selector)
  if (!target) return
  focusNote.value = null
  target.focus({ preventScroll: true })
  target.scrollIntoView?.({ block: 'center', inline: 'nearest' })
})

function add(page: Page) {
  if (!pages.value.includes(page)) order.value = [...pages.value, page]
  active.value = page
  if (page === 'story' && !notes.value.length) addMoment()
}
function addMoment() {
  active.value = 'story'
  const metres = (lengthM.value * (notes.value.length + 1)) / 4
  const note: Note = { text: '', metres, originalIndex: null }
  if (lengthM.value) placeNote(note, closestSample(metres))
  notes.value.push(note)
}
function move(i: number, delta: number) {
  const changed = [...pages.value]
  const [item] = changed.splice(i, 1)
  if (!item) return
  changed.splice(i + delta, 0, item)
  active.value = item
  order.value = changed
}
function remove(page: Page) {
  if (pages.value.length < 2) return
  const i = index.value
  order.value = pages.value.filter((item) => item !== page)
  if (page === active.value) active.value = pages.value[Math.min(i, pages.value.length - 1)]!
}
async function pickPhoto(event: Event, page: 'story' | 'cover') {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const src = URL.createObjectURL(file)
  const scope = editorContext.value
  readingPhoto.value = true
  try {
    const img = new Image()
    img.src = src
    await img.decode()
    if (scope === editorContext.value) {
      photos.value[page] = img
      add(page)
    }
  } catch {
    toasts.error(t('poster.photoError'))
  } finally {
    readingPhoto.value = false
    URL.revokeObjectURL(src)
  }
}

const labels = computed(() =>
  pages.value.map((page, i) =>
    t('poster.shareSet.page', { n: i + 1, name: t(`poster.shareSet.heading.${page}`) }),
  ),
)
const canvases: (HTMLCanvasElement | null)[] = []
function setCanvas(index: number, el: unknown): void {
  canvases[index] = el instanceof HTMLCanvasElement ? el : null
}

function drawPage(i: number): boolean {
  const ctx = canvases[i]?.getContext('2d')
  if (!ctx) return false
  ctx.clearRect(0, 0, SHARE_SET_WIDTH, SHARE_SET_HEIGHT)
  drawShareSetPage(ctx, content.value, pages.value, i)
  return true
}

function redraw(): void {
  drawPage(index.value)
}
watch([content, pages, ready, index], redraw, { flush: 'post' })
onMounted(async () => {
  fontFamily.value =
    getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() ||
    'sans-serif'
  await document.fonts.ready
  redraw()
})

const saving = ref(false)
let pendingExport: AbortController | null = null
onBeforeUnmount(() => pendingExport?.abort())
async function image(index: number) {
  const canvas = canvases[index]
  if (!canvas || !drawPage(index)) throw new Error('missing canvas')
  const day = rideLocalDay(activity.value?.startTime ?? null, activity.value?.timezone ?? null)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('empty image')
  return { blob, filename: `velotrace-${day}-share-${index + 1}.png` }
}

async function download(index?: number): Promise<void> {
  if (
    saving.value ||
    !ready.value ||
    readingPhoto.value ||
    (index === undefined ? blocked.value : pages.value[index] === 'story' && !!storyIssue.value)
  )
    return
  const controller = new AbortController()
  pendingExport = controller
  const { signal } = controller
  const stop = watch([exportKey, ready, content, pages], () => controller.abort(), {
    flush: 'sync',
  })
  saving.value = true
  try {
    const images = await Promise.all(
      (index === undefined ? pages.value.map((_, i) => i) : [index]).map(image),
    )
    if (signal.aborted) return
    const receipt =
      images.length === 1
        ? await downloadBlob(images[0]!.blob, images[0]!.filename, signal)
        : await downloadImages(images, signal)
    if (!receipt || signal.aborted) return
    if (!receipt.shared) toasts.info(t('app.share.cancelled'))
    else
      toasts.info(
        images.length === 1
          ? t('app.share.handedOff')
          : t('app.share.imagesHandedOff', { n: images.length }),
      )
  } catch {
    if (!signal.aborted) toasts.error(t('poster.saveError'))
  } finally {
    stop()
    pendingExport = null
    saving.value = false
  }
}
</script>

<template>
  <PosterWorkspace
    :activity-id="activityId"
    :title="t('poster.shareSet.title')"
    :short-title="t('poster.shareSet.shortTitle')"
    :notice="storyIssue"
    @resolve="editStory"
    :action="pages.length > 1 ? t('poster.shareSet.downloadAll') : t('poster.save')"
    :disabled="blocked"
    :busy="isLoading || streamsLoading"
    :saving="saving"
    @save="download()"
  >
    <template #status>
      <Skeleton v-if="isLoading || streamsLoading" class="w-full flex-1 rounded-card" />
      <ErrorState
        v-else-if="isError || streamError"
        :title="t('activities.error.title')"
        :description="t('activities.error.description')"
        @retry="isError ? refetch() : reloadStreams()"
      >
        <template #action="{ retry }"
          ><Button variant="outline" size="sm" @click="retry">{{
            t('activities.error.retry')
          }}</Button></template
        >
      </ErrorState>
      <Card v-else-if="!activity" class="text-hint">{{ t('poster.notFound') }}</Card>
    </template>
    <template v-if="activity && !isError && !streamsLoading && !streamError" #preview>
      <figure
        v-for="(label, i) in labels"
        v-show="index === i"
        :key="i"
        class="flex size-full min-h-0 flex-col items-center justify-center gap-1"
      >
        <canvas
          :ref="(el) => setCanvas(i, el)"
          :width="SHARE_SET_WIDTH"
          :height="SHARE_SET_HEIGHT"
          class="page-preview h-auto min-h-0 max-w-full rounded-input object-contain"
          role="img"
          :aria-label="label"
        />
        <figcaption class="flex w-full shrink-0 items-center justify-center gap-1">
          <Button
            variant="ghost"
            size="icon-lg"
            :aria-label="t('poster.shareSet.prev')"
            :disabled="!i"
            @click="active = pages[i - 1]!"
            ><ChevronLeft
          /></Button>
          <span class="truncate text-meta tabular-nums" aria-live="polite"
            >{{ label }} / {{ pages.length }}</span
          >
          <Button
            variant="ghost"
            size="icon-lg"
            :aria-label="t('poster.shareSet.next')"
            :disabled="i === pages.length - 1"
            @click="active = pages[i + 1]!"
            ><ChevronRight
          /></Button>
          <Button
            size="sm"
            variant="outline"
            class="max-lg:min-h-10"
            :disabled="saving || !ready || readingPhoto || (pages[i] === 'story' && !!storyIssue)"
            @click="download(i)"
          >
            <Download aria-hidden="true" />{{ t('poster.shareSet.download') }}
          </Button>
        </figcaption>
      </figure>
    </template>
    <Tabs v-model="panel" class="flex min-h-0 flex-1 flex-col gap-3">
      <TabsList class="grid shrink-0 grid-cols-3">
        <TabsTrigger
          v-for="key in ['pages', 'story', 'privacy']"
          :key="key"
          :value="key"
          class="h-auto min-w-0 px-1 text-meta whitespace-normal max-lg:min-h-11"
        >
          {{ t(`poster.panels.${key}`) }}
        </TabsTrigger>
      </TabsList>
      <TabsContent
        value="pages"
        class="mt-0 flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain p-1"
      >
        <Label for="share-set-title">{{ t('poster.shareSet.titleLabel') }}</Label>
        <Input id="share-set-title" v-model="title" maxlength="60" class="shrink-0" />
        <div
          v-for="(page, i) in pages"
          :key="page"
          class="flex items-center gap-1 rounded-input border p-1"
          :class="index === i ? 'border-primary bg-secondary/40' : ''"
        >
          <Button
            variant="ghost"
            class="h-auto min-w-0 flex-1 justify-start px-1 text-start text-meta whitespace-normal max-lg:min-h-11"
            :aria-pressed="index === i"
            @click="active = page"
            >{{ labels[i] }}</Button
          >
          <Button
            variant="ghost"
            size="icon-lg"
            :disabled="!i"
            :data-move-up="page"
            :aria-label="t('poster.fields.moveUp')"
            @click="move(i, -1)"
            ><ArrowUp
          /></Button>
          <Button
            variant="ghost"
            size="icon-lg"
            :disabled="i === pages.length - 1"
            :aria-label="t('poster.fields.moveDown')"
            @click="move(i, 1)"
            ><ArrowDown
          /></Button>
          <Button
            variant="ghostDestructive"
            size="icon-lg"
            :disabled="pages.length === 1"
            :data-remove-page="page"
            :aria-label="t('poster.shareSet.removePage')"
            @click="remove(page)"
            ><X
          /></Button>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button
            v-for="key in available.filter((item) => !pages.includes(item))"
            :key="key"
            :data-add-page="key"
            variant="outline"
            @click="add(key)"
          >
            <Plus aria-hidden="true" />{{ t(`poster.shareSet.heading.${key}`) }}
          </Button>
        </div>
        <p class="text-hint">{{ t(viewerId ? 'poster.draftHint' : 'poster.guestHint') }}</p>
      </TabsContent>
      <TabsContent
        value="story"
        class="mt-0 flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain p-1"
      >
        <div v-for="kind in ['cover', 'story'] as const" :key="kind" class="space-y-1">
          <Label :for="'set-photo-' + kind">{{
            t('poster.shareSet.photo', { page: t(`poster.shareSet.heading.${kind}`) })
          }}</Label>
          <div class="flex items-center gap-2">
            <input
              :id="'set-photo-' + kind"
              class="min-h-10 min-w-0 flex-1 rounded-input border px-2 py-2 text-meta file:me-2 file:cursor-pointer file:text-primary"
              type="file"
              accept="image/*"
              :disabled="readingPhoto"
              @change="pickPhoto($event, kind)"
            />
            <Button
              v-if="photos[kind]"
              size="icon-lg"
              variant="ghostDestructive"
              :aria-label="t('poster.shareSet.removePhoto')"
              @click="delete photos[kind]"
              ><X
            /></Button>
          </div>
        </div>
        <p class="text-hint">{{ t('poster.background.localHint') }}</p>
        <template v-if="pages.includes('story')">
          <div v-for="(note, i) in notes" :key="i" ref="noteRows" :data-note="i" class="space-y-1">
            <Label :for="'set-note-' + i">{{ t('poster.shareSet.note', { n: i + 1 }) }}</Label>
            <div class="flex items-center gap-1">
              <Input
                :id="'set-note-' + i"
                v-model="note.text"
                maxlength="44"
                @focus="active = 'story'"
              />
              <Button
                variant="ghostDestructive"
                size="icon-lg"
                data-remove-note
                :aria-label="t('poster.shareSet.removeNote')"
                @click="notes.splice(i, 1)"
                ><X
              /></Button>
            </div>
            <div v-if="positions[i]!.hidden" class="flex flex-wrap items-center gap-x-2 text-hint">
              <span>{{ hiddenNoteHint }}</span>
              <Button
                v-if="lengthM"
                data-place-first
                size="sm"
                class="max-lg:min-h-11"
                variant="link"
                @click="placeFirst(note)"
              >
                {{ t('poster.shareSet.firstVisible') }}
              </Button>
            </div>
            <label v-if="lengthM > 0" class="flex items-center gap-3 text-hint tabular-nums">
              <input
                :value="track[positions[i]!.sample]?.distanceM ?? 0"
                :aria-label="t('poster.shareSet.note', { n: i + 1 })"
                :aria-valuetext="positions[i]!.distance || t('poster.shareSet.unplaced')"
                class="min-h-10 min-w-0 flex-1 accent-primary"
                type="range"
                min="0"
                :max="lengthM"
                step="any"
                @input="pickMoment(i, $event)"
                @keydown.left.down.prevent="stepMoment(i, -1)"
                @keydown.right.up.prevent="stepMoment(i, 1)"
              />
              {{ positions[i]!.distance || t('poster.shareSet.unplaced') }}
            </label>
          </div>
          <Button v-if="notes.length < 3" variant="outline" @click="addMoment"
            ><Plus />{{ t('poster.shareSet.addNote') }}</Button
          >
        </template>
        <Button v-else variant="outline" @click="add('story')"
          ><Plus />{{ t('poster.shareSet.heading.story') }}</Button
        >
      </TabsContent>
      <TabsContent value="privacy" class="mt-0 min-h-0 overflow-y-auto overscroll-contain p-1">
        <SharePrivacyControls
          :disabled="saving"
          :privacy="privacy"
          :is-segment="isSegment"
          :invalid-range="invalidRange"
        />
      </TabsContent>
    </Tabs>
  </PosterWorkspace>
</template>

<style scoped>
.page-preview {
  width: min(100cqw, calc((100cqh - 2.75rem) * 0.75));
}
</style>
