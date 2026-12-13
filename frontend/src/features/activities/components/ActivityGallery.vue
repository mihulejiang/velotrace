<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onErrorCaptured,
  reactive,
  ref,
  watch,
  type HTMLAttributes,
} from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { ChevronLeft, ChevronRight, ImageOff, Images, Trash2 } from '@lucide/vue'

import type { RideMapView } from '@/utils/rideMapView'
import type { GeoPoint } from '@/composables/useMapProvider'
import type { ActivityMedia } from '@/features/activities/types'
import type { Units } from '@/features/activities/utils/format'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Image } from '@/components/ui/image'
import { Skeleton } from '@/components/ui/skeleton'
import ActivityPhotoViewer from './ActivityPhotoViewer.vue'
import ActivityMap from '@/features/activities/components/ActivityMap.vue'
import { useTelemetry } from '@/composables/useTelemetry'
import { useToasts } from '@/composables/useToasts'
import { isChunkLoadError } from '@/lib/staleChunkReload'
import { cn } from '@/lib/utils'
import {
  useActivityMediaQuery,
  useDeleteActivityMediaMutation,
} from '@/features/activities/composables/useActivityDetail'

defineOptions({ inheritAttrs: false })

// Feed photos and static route previews never need the WebGL renderer.
const Activity3DMap = defineAsyncComponent(() => import('./Activity3DMap.vue'))

const props = withDefaults(
  defineProps<{
    /** GPS track points for the detail map. */
    points: GeoPoint[]
    /** The activity whose photos populate the gallery. */
    activityId: string
    /**
     * Static map thumbnail used as the lead slide when no GPS `points` are
     * given (e.g. the home feed, which avoids a live map per card). Ignored
     * while `points` is non-empty.
     */
    thumbnailUrl?: string | null
    /** Optional route that turns the thumbnail slide into a link to the activity. */
    thumbnailTo?: RouteLocationRaw
    /**
     * Whether a thumbnail is still being generated server-side. Shows a
     * placeholder in the slot the thumbnail will occupy, so the card does not
     * jump when it lands. Ignored once `thumbnailUrl` or a map is available.
     */
    thumbnailPending?: boolean
    /** Show a compact photo grid in the activity feed. */
    feed?: boolean
    /** Tailwind height classes for the detail map or carousel. */
    heightClass?: string
    /** Whether the viewer owns the activity (gates the per-photo delete button). */
    isOwner?: boolean
    /** The same map stays mounted in full-screen view and during playback. */
    expanded?: boolean
    replay?: boolean
    initialView?: RideMapView | null
    /** Optional aligned multi-metric telemetry enabling 3D terrain & playback mode. */
    telemetry?: AlignedTrackPoint[]
    /** Active telemetry index synced with charts. */
    activeIndex?: number | null
    /** Display unit system for the 3D HUD. */
    units?: Units
    /** Track index range selected on the profile, highlighted on the map. */
    highlightRange?: readonly [number, number] | null
    /** Extra classes forwarded to the gallery frame root element. */
    class?: HTMLAttributes['class']
  }>(),
  {
    thumbnailUrl: null,
    thumbnailTo: undefined,
    thumbnailPending: false,
    feed: false,
    heightClass: 'h-72 lg:h-150',
    isOwner: false,
    expanded: false,
    replay: false,
    initialView: null,
    telemetry: () => [],
    activeIndex: null,
    units: 'metric',
    highlightRange: null,
    class: undefined,
  },
)

const emit = defineEmits<{
  'update:activeIndex': [index: number | null]
  routeReady: []
  mapLoadError: []
  expand: []
  replay: []
}>()

const { t } = useI18n()
const toasts = useToasts()

const { data: media } = useActivityMediaQuery(() => props.activityId)
const deleteMutation = useDeleteActivityMediaMutation(() => props.activityId)
const photos = computed(() => media.value ?? [])
const hasMap = computed(() => props.points.length > 0)
const interactiveMap = computed(() => hasMap.value && props.telemetry.length > 0)
// This import runs after navigation. Keep the ride and its photos usable
// when an old tab references a map chunk removed by a new build.
const mapLoadFailed = ref(false)
onErrorCaptured((error) => {
  if (!interactiveMap.value || !isChunkLoadError(error)) return
  useTelemetry().captureError(error, { scope: 'Activity3DMap' })
  mapLoadFailed.value = true
  emit('mapLoadError')
  return false
})

function reloadPage() {
  window.location.reload()
}

// The static thumbnail stands in for the map when no live track is supplied.
const hasThumbnail = computed(() => !hasMap.value && Boolean(props.thumbnailUrl))
// Placeholder for a thumbnail still being rendered: it takes the exact slide the
// real one will occupy, so its arrival swaps content rather than shifting layout.
const hasPendingThumbnail = computed(
  () => !hasMap.value && !hasThumbnail.value && props.thumbnailPending,
)

type Slide =
  | { kind: 'map' }
  | { kind: 'thumbnail' }
  | { kind: 'thumbnailPending' }
  | { kind: 'photo'; media: ActivityMedia; index: number }

// The interactive map opens photos on demand without mounting a carousel.
const slides = computed<Slide[]>(() => {
  if (props.feed || interactiveMap.value) return []
  return [
    ...(hasMap.value ? [{ kind: 'map' as const }] : []),
    ...(hasThumbnail.value ? [{ kind: 'thumbnail' as const }] : []),
    ...(hasPendingThumbnail.value ? [{ kind: 'thumbnailPending' as const }] : []),
    ...photos.value.map((item, index) => ({ kind: 'photo' as const, media: item, index })),
  ]
})

const current = ref(0)

// Keep the active index valid as the slide set changes (e.g. a photo upload, or
// the map appearing once the streams resolve).
watch(slides, (next) => {
  current.value = Math.min(current.value, Math.max(0, next.length - 1))
})

/** Clamps and sets the active slide. */
function go(index: number): void {
  current.value = Math.min(Math.max(index, 0), slides.value.length - 1)
}

const previews = computed(() => photos.value.slice(0, 5))
const previewState = reactive(new Map<string, 'ready' | 'failed'>())
const lightboxOpen = ref(false)
const lightboxIndex = ref(0)

function openLightbox(index: number) {
  lightboxIndex.value = index
  lightboxOpen.value = true
}

watch(photos, (next, previous) => {
  if (!next.length) lightboxOpen.value = false
  // An upload or removal can change the index while the viewed photo still exists.
  const id = previous[lightboxIndex.value]?.id
  const found = next.findIndex((photo) => photo.id === id)
  lightboxIndex.value =
    found >= 0 ? found : Math.min(lightboxIndex.value, Math.max(0, next.length - 1))
})

// ── Delete ────────────────────────────────────────────────────────────────────
const pendingDelete = ref<ActivityMedia | null>(null)
const isDeleteOpen = ref(false)

/** Opens the delete confirmation for a photo. */
function requestDelete(item: ActivityMedia): void {
  pendingDelete.value = item
  isDeleteOpen.value = true
}

/** Deletes the pending photo, then closes the dialog. */
async function confirmDelete(): Promise<void> {
  if (!pendingDelete.value) {
    return
  }
  try {
    await deleteMutation.mutateAsync(pendingDelete.value.id)
    isDeleteOpen.value = false
    toasts.success(t('activities.media.deleteSuccess'))
  } catch {
    toasts.error(t('activities.media.deleteError'))
  }
}
</script>

<template>
  <div
    v-if="feed && photos.length"
    :class="cn('feed-grid grid gap-1.5 overflow-hidden rounded-input', props.class)"
    :data-count="previews.length"
  >
    <button
      v-for="(photo, index) in previews"
      :key="photo.id"
      type="button"
      class="group relative isolate min-h-0 min-w-0 cursor-zoom-in overflow-hidden bg-muted focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
      :aria-label="t('activities.media.expand') + ' · ' + (index + 1) + ' / ' + photos.length"
      @click="openLightbox(index)"
    >
      <ImageOff
        v-if="previewState.get(photo.url) === 'failed'"
        class="mx-auto size-5 text-muted-foreground"
        aria-hidden="true"
      />
      <Image
        v-else
        :src="photo.url"
        alt=""
        :draggable="false"
        class="absolute inset-0 -z-10 size-full object-cover motion-safe:transition-[opacity,scale] motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover:scale-105 motion-safe:group-active:scale-100"
        :class="{ 'opacity-0': !previewState.has(photo.url) }"
        @load="previewState.set(photo.url, 'ready')"
        @error="previewState.set(photo.url, 'failed')"
      />
      <span v-if="index === 2 && photos.length > 3" class="more-photos compact-count"
        >+{{ photos.length - 3 }}</span
      >
      <span v-if="index === 4 && photos.length > 5" class="more-photos"
        >+{{ photos.length - 5 }}</span
      >
    </button>
  </div>
  <div
    v-else-if="!feed && interactiveMap"
    :class="
      cn(
        'relative overflow-hidden bg-muted',
        !expanded && 'rounded-card border border-border',
        heightClass,
        props.class,
      )
    "
  >
    <div
      v-if="mapLoadFailed"
      class="flex size-full flex-col items-center justify-center gap-3 p-4 text-center"
      role="alert"
    >
      <p class="text-body">{{ t('activities.gallery.mapLoadError') }}</p>
      <div class="flex flex-wrap justify-center gap-2">
        <Button class="max-lg:h-11" @click="reloadPage">{{ t('app.configError.reload') }}</Button>
        <Button
          v-if="photos.length"
          variant="outline"
          class="max-lg:h-11"
          @click="openLightbox(lightboxIndex)"
        >
          <Images class="size-4" />{{ t('activities.heatmap.gallery.photoCount', photos.length) }}
        </Button>
      </div>
    </div>
    <Activity3DMap
      v-else
      :points="points"
      :telemetry="telemetry"
      :initial-view="initialView"
      :expanded="expanded"
      :replay="replay"
      :photo-count="photos.length"
      :active-index="activeIndex"
      :units="units"
      :highlight-range="highlightRange"
      @update:active-index="emit('update:activeIndex', $event)"
      @route-ready="emit('routeReady')"
      @photos="openLightbox(lightboxIndex)"
      @expand="emit('expand')"
      @replay="emit('replay')"
    />
  </div>
  <div
    v-else-if="slides.length > 0"
    :class="cn('relative overflow-hidden rounded-card border border-border bg-muted', props.class)"
  >
    <!-- Every slide stays mounted (translated, never `display:none`) so the
         map keeps its measured size as the carousel moves. -->
    <div
      class="flex transition-transform duration-300 ease-out motion-reduce:transition-none"
      :style="{ transform: `translateX(-${current * 100}%)` }"
    >
      <div
        v-for="(slide, index) in slides"
        :key="slide.kind === 'photo' ? `photo-${slide.media.id}` : slide.kind"
        class="relative w-full shrink-0"
        :class="heightClass"
        :aria-hidden="index !== current"
        :inert="index !== current"
      >
        <ActivityMap v-if="slide.kind === 'map'" :points="points" />
        <component
          :is="thumbnailTo ? RouterLink : 'div'"
          v-else-if="slide.kind === 'thumbnail'"
          :to="thumbnailTo"
          class="block size-full"
        >
          <img :src="thumbnailUrl ?? ''" alt="" loading="lazy" class="size-full object-cover" />
        </component>
        <div
          v-else-if="slide.kind === 'thumbnailPending'"
          class="flex size-full items-center justify-center"
          role="status"
          :aria-label="t('activities.media.thumbnailPending')"
        >
          <Skeleton class="size-full rounded-none" />
        </div>
        <template v-else>
          <button
            type="button"
            class="size-full cursor-zoom-in focus-visible:outline-none"
            :aria-label="t('activities.media.expand')"
            @click="openLightbox(slide.index)"
          >
            <Image
              :src="slide.media.url"
              :alt="t('activities.media.alt')"
              class="size-full object-contain"
            />
          </button>
          <button
            v-if="isOwner"
            type="button"
            class="absolute right-2 bottom-2 z-10 flex size-9 items-center justify-center rounded-full bg-card/80 text-destructive backdrop-blur transition-colors hover:bg-destructive/10"
            :aria-label="t('activities.media.deleteTitle')"
            @click="requestDelete(slide.media)"
          >
            <Trash2 class="size-4" />
          </button>
        </template>
      </div>
    </div>

    <template v-if="slides.length > 1">
      <button
        type="button"
        class="absolute left-2 top-1/2 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-card/80 text-foreground backdrop-blur transition-colors hover:bg-card disabled:opacity-40"
        :disabled="current === 0"
        :aria-label="t('activities.gallery.previous')"
        @click="go(current - 1)"
      >
        <ChevronLeft class="size-5" />
      </button>
      <button
        type="button"
        class="absolute right-2 top-1/2 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-card/80 text-foreground backdrop-blur transition-colors hover:bg-card disabled:opacity-40"
        :disabled="current === slides.length - 1"
        :aria-label="t('activities.gallery.next')"
        @click="go(current + 1)"
      >
        <ChevronRight class="size-5" />
      </button>

      <div class="absolute inset-x-0 bottom-2 z-10 flex justify-center gap-1.5">
        <button
          v-for="(slide, index) in slides"
          :key="slide.kind === 'photo' ? `dot-${slide.media.id}` : `dot-${slide.kind}`"
          type="button"
          class="size-2 rounded-full transition-colors"
          :class="index === current ? 'bg-brand' : 'bg-foreground/30 hover:bg-foreground/50'"
          :aria-label="t('activities.gallery.goToSlide', { index: index + 1 })"
          :aria-current="index === current"
          @click="go(index)"
        />
      </div>
    </template>
  </div>

  <ActivityPhotoViewer
    v-if="lightboxOpen && photos.length"
    v-model:index="lightboxIndex"
    :photos="photos"
    :can-delete="isOwner && (feed || interactiveMap)"
    @close="lightboxOpen = false"
    @delete="requestDelete"
  />

  <ConfirmDialog
    v-if="isDeleteOpen"
    v-model:open="isDeleteOpen"
    :title="t('activities.media.deleteTitle')"
    :description="t('activities.media.deleteBody')"
    :confirm-label="t('activities.media.delete')"
    :cancel-label="t('activities.media.cancel')"
    :close-label="t('activities.media.close')"
    :pending="deleteMutation.isPending.value"
    @confirm="confirmDelete"
  />
</template>

<style scoped>
@reference "../../../assets/main.css";
.feed-grid {
  grid-template-columns: 5fr 3fr;
  grid-template-rows: repeat(2, minmax(0, 1fr));
  height: clamp(7rem, 36cqi, 11rem);
}
.feed-grid > :first-child {
  grid-row: span 2;
}
.feed-grid[data-count='1'] {
  grid-template-columns: 1fr;
  height: clamp(8rem, 44cqi, 15rem);
}
.feed-grid[data-count='2'] {
  grid-template-columns: 1fr 1fr;
}
.feed-grid[data-count='2'] > :last-child {
  grid-row: span 2;
}
.more-photos {
  @apply absolute end-1.5 bottom-1.5 rounded-full bg-black/60 px-2 py-0.5 text-meta font-medium text-white tabular-nums;
}
@container (width < 32rem) {
  .feed-grid > :nth-child(n + 4) {
    display: none;
  }
}
@container (width >= 32rem) {
  .feed-grid:not([data-count='1']) {
    height: clamp(9.5rem, 21cqi, 12rem);
  }
  .feed-grid[data-count='3'] {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .feed-grid[data-count='3'] > *,
  .feed-grid[data-count='4'] > :nth-child(2) {
    grid-row: span 2;
  }
  .feed-grid[data-count='4'] {
    grid-template-columns: 3fr 5fr 3fr;
  }
  .feed-grid[data-count='5'] {
    grid-template-columns: 5fr 3fr 3fr;
  }
  .compact-count {
    display: none;
  }
}
@container (width >= 46rem) {
  .feed-grid[data-count='4'] {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .feed-grid[data-count='4'] > *,
  .feed-grid[data-count='5'] > :nth-child(-n + 3) {
    grid-row: span 2;
  }
  .feed-grid[data-count='5'] {
    grid-template-columns: 6fr 5fr 5fr 4fr;
  }
}
</style>
