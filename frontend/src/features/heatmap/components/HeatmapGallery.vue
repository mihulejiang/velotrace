<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { ChevronLeft, ExternalLink, ImagePlus, Images } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { resolveImageSource } from '@/components/ui/image/imageSource'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'

import type { PhotoGallery } from '../composables/usePhotoGallery'
import type { FootprintPhoto } from '../types'
import type { PhotoGroup, PhotoGrouping } from '../utils/photoGroups'

const props = defineProps<{
  gallery: PhotoGallery
  loading: boolean
  error: boolean
  truncated: boolean
  /** Phone sheet folded: one row of cards that scrolls sideways. */
  compact?: boolean
  /** Distance with its unit, as the rest of the page writes it. */
  formatDistance: (meters: number) => string
}>()

const emit = defineEmits<{
  openPhotos: [photos: FootprintPhoto[], index: number]
  import: []
  retry: []
}>()

const { t } = useI18n()

const g = props.gallery
const grouping = g.grouping
const selectedId = g.selectedId
const selected = g.selectedGroup

const groupingOptions = computed(() => [
  { value: 'place' as const, label: t('activities.heatmap.gallery.byPlace') },
  { value: 'ride' as const, label: t('activities.heatmap.gallery.byRide') },
  { value: 'month' as const, label: t('activities.heatmap.gallery.byMonth') },
])

const BACK_KEYS: Record<PhotoGrouping, string> = {
  place: 'activities.heatmap.gallery.backPlace',
  ride: 'activities.heatmap.gallery.backRide',
  month: 'activities.heatmap.gallery.backMonth',
}

/** One line under a card: rides, their distance and the months the photos span. */
function metaOf(group: PhotoGroup): string {
  const parts: string[] = []
  const rides = group.activityIds.length
  if (rides > 0 && group.kind !== 'ride') {
    parts.push(t('activities.heatmap.totalsLine', { count: rides }, rides))
  }
  const meters = g.distanceOf(group)
  if (meters > 0) parts.push(props.formatDistance(meters))
  const range = g.dateRangeOf(group, 'month')
  if (range) parts.push(range)
  return parts.join(' · ')
}

function photoCount(count: number): string {
  return t('activities.heatmap.gallery.photoCount', { count }, count)
}

function openIn(group: PhotoGroup, photo: FootprintPhoto): void {
  emit('openPhotos', group.photos, group.photos.indexOf(photo))
}
</script>

<template>
  <!-- Folded phone sheet: the cards in one sideways row. -->
  <div v-if="compact" class="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
    <template v-if="loading">
      <Skeleton v-for="i in 3" :key="i" class="h-[104px] w-36 shrink-0 rounded-xl" />
    </template>
    <button
      v-for="group in g.visibleGroups.value"
      v-else
      :key="group.id"
      type="button"
      class="flex w-36 shrink-0 flex-col gap-1 rounded-xl p-1 text-start transition-colors"
      :class="selectedId === group.id ? 'bg-primary/15 ring-1 ring-primary' : 'bg-foreground/5'"
      :aria-pressed="selectedId === group.id"
      @click="selectedId = selectedId === group.id ? null : group.id"
    >
      <img
        :src="resolveImageSource(group.photos[0]!.thumbUrl)"
        alt=""
        loading="lazy"
        class="h-16 w-full rounded-lg bg-muted object-cover"
      />
      <span class="truncate px-0.5 text-xs font-medium text-foreground">{{
        g.titleOf(group)
      }}</span>
      <span class="px-0.5 text-caption tabular-nums">{{ photoCount(group.photos.length) }}</span>
    </button>
  </div>

  <!-- One group: its photos per ride. -->
  <div v-else-if="selected" class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <div class="flex flex-col gap-3 p-3">
      <button
        type="button"
        class="inline-flex items-center gap-0.5 self-start text-hint text-primary hover:underline"
        @click="selectedId = null"
      >
        <ChevronLeft class="size-3.5" aria-hidden="true" />
        {{ t(BACK_KEYS[selected.kind]) }}
      </button>
      <div class="grid h-36 grid-cols-3 grid-rows-2 gap-1 overflow-hidden rounded-xl">
        <button
          v-for="(photo, i) in selected.photos.slice(0, 3)"
          :key="photo.id"
          type="button"
          class="overflow-hidden bg-muted"
          :class="
            i === 0
              ? selected.photos.length === 1
                ? 'col-span-3 row-span-2'
                : 'col-span-2 row-span-2'
              : selected.photos.length === 2
                ? 'row-span-2'
                : ''
          "
          :aria-label="t('activities.heatmap.photos.openPhoto')"
          @click="openIn(selected, photo)"
        >
          <img :src="resolveImageSource(photo.thumbUrl)" alt="" class="size-full object-cover" />
        </button>
      </div>
      <div class="flex flex-col gap-1">
        <p class="text-item-title">{{ g.titleOf(selected) }}</p>
        <p class="text-hint tabular-nums">
          <template v-if="g.dateRangeOf(selected, 'day')"
            >{{ g.dateRangeOf(selected, 'day') }} ·
          </template>
          {{ photoCount(selected.photos.length) }}
        </p>
      </div>
      <p v-if="g.distanceOf(selected) > 0" class="flex items-baseline gap-2">
        <span class="text-metric font-semibold tabular-nums text-foreground">{{
          formatDistance(g.distanceOf(selected))
        }}</span>
        <span class="text-hint">{{
          t(
            'activities.heatmap.totalsLine',
            { count: selected.activityIds.length },
            selected.activityIds.length,
          )
        }}</span>
      </p>
    </div>

    <p class="px-3 pb-1 text-caption">{{ t('activities.heatmap.gallery.rideRecords') }}</p>
    <ul class="flex flex-col gap-1 px-1.5 pb-2">
      <li
        v-for="ride in g.ridesOf(selected)"
        :key="ride.id ?? 'none'"
        class="flex flex-col gap-1.5 rounded-xl px-2 py-1.5"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="min-w-0">
            <span class="block truncate text-meta font-medium text-foreground">{{
              ride.name
            }}</span>
            <span class="block text-caption tabular-nums">
              <template v-if="ride.track?.startTime"
                >{{ ride.track.startTime.slice(0, 10) }} ·
              </template>
              {{ photoCount(ride.photos.length) }}
            </span>
          </span>
          <span class="flex shrink-0 items-center gap-1.5">
            <span
              v-if="ride.track"
              class="text-xs font-semibold tabular-nums text-muted-foreground"
            >
              {{ formatDistance(ride.track.distance) }}
            </span>
            <RouterLink
              v-if="ride.id"
              :to="{ name: 'activity', params: { id: ride.id } }"
              class="rounded-full p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              :title="t('activities.heatmap.photos.openRide')"
              :aria-label="t('activities.heatmap.photos.openRide')"
            >
              <ExternalLink class="size-3.5" aria-hidden="true" />
            </RouterLink>
          </span>
        </div>
        <div class="flex gap-1 overflow-x-auto [scrollbar-width:none]">
          <button
            v-for="photo in ride.photos"
            :key="photo.id"
            type="button"
            class="size-14 shrink-0 overflow-hidden rounded-lg bg-muted"
            :aria-label="t('activities.heatmap.photos.openPhoto')"
            @click="openIn(selected, photo)"
          >
            <img
              :src="resolveImageSource(photo.thumbUrl)"
              alt=""
              loading="lazy"
              class="size-full object-cover"
            />
          </button>
        </div>
      </li>
    </ul>
  </div>

  <!-- All groups. -->
  <div v-else class="flex min-h-0 flex-1 flex-col">
    <div class="flex flex-col gap-3 border-b border-[var(--glass-border)] p-3">
      <section class="flex flex-col gap-2">
        <h3 class="text-caption">{{ t('activities.heatmap.sections.summary') }}</h3>
        <dl class="grid grid-cols-2 gap-x-3 gap-y-2.5">
          <div class="min-w-0">
            <dt class="text-caption">{{ t('activities.heatmap.gallery.photos') }}</dt>
            <dd class="text-metric font-semibold tabular-nums text-foreground">
              {{ g.totals.value.photos }}
            </dd>
          </div>
          <div class="min-w-0">
            <dt class="text-caption">{{ t('activities.heatmap.gallery.places') }}</dt>
            <dd class="text-metric font-semibold tabular-nums text-foreground">
              {{ g.totals.value.places }}
            </dd>
          </div>
          <div class="min-w-0">
            <dt class="text-caption">{{ t('activities.heatmap.gallery.ridesWithPhotos') }}</dt>
            <dd class="text-metric font-semibold tabular-nums text-foreground">
              {{ g.totals.value.rides }}
            </dd>
          </div>
          <div class="min-w-0">
            <dt class="text-caption">{{ t('activities.heatmap.gallery.distance') }}</dt>
            <dd class="truncate text-metric font-semibold tabular-nums text-foreground">
              {{ formatDistance(g.totals.value.distance) }}
            </dd>
          </div>
        </dl>
      </section>
      <div class="flex items-center justify-between gap-2">
        <Segmented
          v-model="grouping"
          size="sm"
          :options="groupingOptions"
          :label="t('activities.heatmap.gallery.groupingLabel')"
          class="bg-foreground/5"
        />
        <Button size="sm" variant="outline" class="h-7 rounded-full px-2.5" @click="emit('import')">
          <ImagePlus class="size-3.5" aria-hidden="true" />
          {{ t('activities.heatmap.photos.import') }}
        </Button>
      </div>
      <p v-if="truncated" class="text-hint" role="status">
        {{ t('activities.heatmap.gallery.truncated', { count: g.totals.value.photos }) }}
      </p>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-1.5">
      <div v-if="loading" class="flex flex-col gap-3 p-1.5">
        <Skeleton v-for="i in 3" :key="i" class="h-36 w-full rounded-xl" />
      </div>
      <div v-else-if="error" class="flex flex-col items-center gap-2 p-6 text-center">
        <p class="text-hint">{{ t('activities.heatmap.gallery.error') }}</p>
        <Button size="sm" variant="outline" @click="emit('retry')">
          {{ t('activities.error.retry') }}
        </Button>
      </div>
      <div
        v-else-if="g.groups.value.length === 0"
        class="flex flex-col items-center gap-2 px-6 py-8 text-center"
      >
        <Images class="size-7 text-muted-foreground" aria-hidden="true" />
        <p class="text-meta font-medium text-foreground">
          {{ t('activities.heatmap.gallery.emptyTitle') }}
        </p>
        <p class="text-hint">{{ t('activities.heatmap.gallery.emptyDescription') }}</p>
      </div>
      <template v-else>
        <button
          v-for="group in g.visibleGroups.value"
          :key="group.id"
          type="button"
          class="flex w-full flex-col gap-1.5 rounded-xl p-1.5 text-start transition-colors hover:bg-foreground/5"
          @click="selectedId = group.id"
        >
          <span class="grid h-28 w-full grid-cols-3 grid-rows-2 gap-1 overflow-hidden rounded-xl">
            <img
              v-for="(photo, i) in group.photos.slice(0, 3)"
              :key="photo.id"
              :src="resolveImageSource(photo.thumbUrl)"
              alt=""
              loading="lazy"
              class="size-full bg-muted object-cover"
              :class="
                i === 0
                  ? group.photos.length === 1
                    ? 'col-span-3 row-span-2'
                    : 'col-span-2 row-span-2'
                  : group.photos.length === 2
                    ? 'row-span-2'
                    : ''
              "
            />
          </span>
          <span class="flex items-baseline justify-between gap-2 px-0.5">
            <span class="truncate text-meta font-medium text-foreground">{{
              g.titleOf(group)
            }}</span>
            <span class="shrink-0 text-hint tabular-nums">{{
              photoCount(group.photos.length)
            }}</span>
          </span>
          <span v-if="metaOf(group)" class="truncate px-0.5 text-caption tabular-nums">{{
            metaOf(group)
          }}</span>
        </button>
        <button
          v-if="g.hasMore.value"
          type="button"
          class="w-full rounded-xl py-2 text-hint text-primary hover:bg-foreground/5"
          @click="g.showMore()"
        >
          {{ t('activities.heatmap.gallery.showMore') }}
        </button>
      </template>
    </div>
  </div>
</template>
