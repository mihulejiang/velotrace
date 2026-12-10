<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Activity as ActivityIcon, ListFilter, Plus, RefreshCw, Upload } from '@lucide/vue'
import { RouterLink } from 'vue-router'

import HomeYearCard from '@/features/home/components/HomeYearCard.vue'
import HomeMonthDivider from '@/features/home/components/HomeMonthDivider.vue'
import HomePeriodCard from '@/features/home/components/HomePeriodCard.vue'
import UserGoalResults from '@/features/home/components/UserGoalResults.vue'
import HomeActivityCard from '@/features/home/components/HomeActivityCard.vue'
import HomeActivityCardSkeleton from '@/features/home/components/HomeActivityCardSkeleton.vue'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { cn } from '@/lib/utils'
import { useToasts } from '@/composables/useToasts'
import { useInfiniteScroll } from '@/composables/useInfiniteScroll'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useDisplayUnits } from '@/features/activities/composables/useActivityDetail'
import { ACTIVITY_FILE_ACCEPT } from '@/features/upload/types'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import { currentMonth, monthLabel, monthStart } from '@/features/summary/utils/period'
import { rideLocalDay } from '@/utils/datetime'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'
import {
  uploadErrorMessage,
  useUploadActivityFileMutation,
} from '@/features/upload/composables/useUpload'
import {
  useGoalResultsQuery,
  useRefreshActivitiesMutation,
  useUserActivitiesFeed,
} from '@/features/home/composables/useHome'

const { t, locale } = useI18n()
const { unitLabel } = useUnitFormat()
const toasts = useToasts()

const { data: currentUser } = useCurrentUser()
const units = useDisplayUnits()
const currentUserId = computed(() => currentUser.value?.id ?? null)

/** Whether the viewer can pull fresh activities from a linked integration. */
const canRefresh = computed(
  () => !!currentUser.value?.isStravaLinked || !!currentUser.value?.isGarminConnectLinked,
)

// --- Cycling stats (sidebar) ---

// --- Goal results (sidebar, only once the viewer has set a goal) ---
const goalResults = useGoalResultsQuery()
const showGoals = computed(
  () => goalResults.isLoading.value || (goalResults.data.value?.length ?? 0) > 0,
)

// --- Feed (center): the viewer's own activities only ---
const mine = useUserActivitiesFeed(currentUserId)

const activities = computed(() => mine.data.value?.pages.flatMap((slice) => slice.items) ?? [])
const isPending = computed(() => mine.isPending.value)
const isError = computed(() => mine.isError.value)
const hasNextPage = computed(() => mine.hasNextPage.value)
const isFetchingNextPage = computed(() => mine.isFetchingNextPage.value)
const isEmpty = computed(() => !isPending.value && !isError.value && activities.value.length === 0)

/** Fetches the next page of the feed. */
function fetchNextPage(): void {
  void mine.fetchNextPage()
}

/** Refetches the feed after an error. */
function refetchFeed(): void {
  void mine.refetch()
}

const sentinel = ref<HTMLElement | null>(null)
useInfiniteScroll(sentinel, () => fetchNextPage(), {
  enabled: () => hasNextPage.value && !isFetchingNextPage.value,
})

// --- Add activity (file upload: multi-file picker + page drag-and-drop) ---
const fileInput = ref<HTMLInputElement | null>(null)
const uploadMutation = useUploadActivityFileMutation()
const acceptedFileTypes = ACTIVITY_FILE_ACCEPT
const uploadBatch = ref<{ done: number; total: number } | null>(null)
const isUploading = computed(() => uploadBatch.value !== null || uploadMutation.isPending.value)

/**
 * Whether to show a placeholder card at the top of the viewer's own feed while
 * an upload is in flight. Scoped to the "mine" feed because that is where the
 * new activity is pinned to the top once the upload resolves.
 */
const showUploadPlaceholder = computed(() => isUploading.value)

const uploadButtonLabel = computed(() => {
  if (uploadBatch.value && uploadBatch.value.total > 1) {
    return t('home.upload.uploadingBatch', {
      done: uploadBatch.value.done,
      total: uploadBatch.value.total,
    })
  }
  return isUploading.value ? t('home.upload.uploading') : t('home.addActivity')
})

/** Opens the hidden file picker. */
function pickFile(): void {
  fileInput.value?.click()
}

/**
 * Uploads one or more activity files sequentially so concurrent uploads never
 * trip the server's in-flight upload limit, reporting a single-file or summary toast.
 */
async function uploadFiles(files: File[]): Promise<void> {
  if (files.length === 0 || isUploading.value) {
    return
  }

  if (files.length === 1) {
    const file = files[0]!
    uploadBatch.value = { done: 0, total: 1 }
    try {
      await uploadMutation.mutateAsync(file)
      toasts.success(t('home.upload.success'))
    } catch (error) {
      toasts.error(uploadErrorMessage(error, t))
    } finally {
      uploadBatch.value = null
    }
    return
  }

  let succeeded = 0
  let failed = 0
  uploadBatch.value = { done: 0, total: files.length }
  try {
    for (const file of files) {
      try {
        await uploadMutation.mutateAsync(file)
        succeeded += 1
      } catch {
        failed += 1
      }
      uploadBatch.value = { done: succeeded + failed, total: files.length }
    }
  } finally {
    uploadBatch.value = null
  }

  if (failed === 0) {
    toasts.success(t('home.upload.batchSuccess', { count: succeeded }))
  } else if (succeeded === 0) {
    toasts.error(t('home.upload.batchFailed', { count: failed }))
  } else {
    toasts.warning(
      t('home.upload.batchPartial', {
        succeeded,
        total: files.length,
        failed,
      }),
    )
  }
}

/** Uploads the chosen file(s), resetting the input so the same files can be re-selected. */
function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  void uploadFiles(files)
}

// Page-level drag-and-drop upload state. Track nested enter/leave depth so moving
// over child elements does not flicker the drop overlay.
const dragDepth = ref(0)
const isDraggingFiles = computed(() => dragDepth.value > 0)

function hasDraggedFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

function onDragEnter(event: DragEvent): void {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  dragDepth.value += 1
}

function onDragOver(event: DragEvent): void {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
}

function onDragLeave(): void {
  if (dragDepth.value === 0) return
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}

function onDrop(event: DragEvent): void {
  event.preventDefault()
  dragDepth.value = 0
  const files = Array.from(event.dataTransfer?.files ?? [])
  void uploadFiles(files)
}

// --- Refresh integrations ---
const refreshMutation = useRefreshActivitiesMutation()

/** Pulls fresh activities from the viewer's linked integrations. */
function onRefresh(): void {
  refreshMutation.mutate(undefined, {
    onSuccess: () => toasts.success(t('home.refresh.success')),
    onError: () => toasts.error(t('home.refresh.error')),
  })
}

/** Feed index → month (`YYYY-MM`) for each ride that opens a new month, so the feed reads by month. */
const monthStarts = computed(() => {
  const out = new Map<number, string>()
  let last = ''
  activities.value.forEach((activity, index) => {
    const day = rideLocalDay(activity.startTime, activity.timezone)
    const month = /^\d{4}-\d{2}/.test(day) ? day.slice(0, 7) : ''
    if (month && month !== last) out.set(index, month)
    last = month || last
  })
  return out
})

// The newest month in the feed (this month before the first ride loads) at a glance under the title. It
// stands in for that month's divider, so the first card and the sidebar start on the same line.
const headerMonth = computed(() => monthStarts.value.get(0) ?? currentMonth())
const headerMonthQuery = useActivitySummaryQuery('month', () => ({
  date: monthStart(headerMonth.value),
  type: null,
}))
const headerSummary = computed(() => {
  const tot = headerMonthQuery.data.value?.totals
  if (!tot) return ''
  const imperial = units.value === 'imperial'
  const dist = imperial ? kmToMiles(tot.totalDistance / 1000) : tot.totalDistance / 1000
  return t('home.header.summary', {
    month: monthLabel(`${headerMonth.value}-01`, locale.value),
    rides: tot.activityCount,
    distance: formatFixed(dist, 1),
    unit: unitLabel(imperial ? 'mi' : 'km'),
  })
})
</script>

<template>
  <div
    class="relative flex flex-col gap-3"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div
      v-if="isDraggingFiles"
      data-testid="home-drop-overlay"
      class="pointer-events-none fixed inset-4 z-50 flex flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed border-primary bg-background/90 text-center text-foreground shadow-lg backdrop-blur-xs"
    >
      <Upload class="size-10 text-primary" aria-hidden="true" />
      <p class="text-item-title">{{ t('home.upload.dropTitle') }}</p>
      <p class="text-hint">{{ t('home.upload.dropHint') }}</p>
    </div>
    <!-- Page header: what this page is, this month at a glance, and the actions. -->
    <header class="flex flex-wrap items-end justify-between gap-3">
      <div class="min-w-0">
        <h1 class="text-page-title">
          {{ t('home.header.title') }}
        </h1>
        <p class="mt-1 text-hint tabular-nums">{{ headerSummary }}</p>
      </div>
      <div class="flex items-center gap-2">
        <!-- The full ride list (search, filters, sorting, bulk type fixes) now lives behind this, not the navbar. -->
        <Button as-child variant="outline" class="rounded-full">
          <RouterLink :to="{ name: 'activities' }">
            <ListFilter class="size-4" aria-hidden="true" />
            {{ t('home.header.manage') }}
          </RouterLink>
        </Button>
        <Button
          v-if="canRefresh"
          variant="outline"
          class="rounded-full"
          :disabled="refreshMutation.isPending.value"
          @click="onRefresh"
        >
          <RefreshCw
            :class="cn('size-4', refreshMutation.isPending.value && 'animate-spin')"
            aria-hidden="true"
          />
          {{
            refreshMutation.isPending.value ? t('home.refresh.refreshing') : t('home.refresh.label')
          }}
        </Button>
        <Button class="rounded-full" :disabled="isUploading" @click="pickFile">
          <Plus class="size-4" aria-hidden="true" />
          {{ uploadButtonLabel }}
        </Button>
        <input
          ref="fileInput"
          type="file"
          multiple
          class="hidden"
          :accept="acceptedFileTypes"
          @change="onFileChange"
        />
      </div>
    </header>

    <div class="grid grid-cols-1 gap-3 lg:grid-cols-12">
      <!-- Sidebar: cycling stats and goals, beside the feed on desktop (hidden on small screens). -->
      <aside
        class="hidden flex-col gap-3 lg:sticky lg:top-[4.25rem] lg:flex lg:order-2 lg:col-span-4 lg:self-start 2xl:col-span-3"
      >
        <div class="flex flex-col gap-3">
          <HomePeriodCard
            :units="units"
            :first-day-of-week="currentUser?.firstDayOfWeek ?? 'monday'"
          />
          <HomeYearCard :units="units" />
          <UserGoalResults
            v-if="showGoals"
            :goals="goalResults.data.value ?? []"
            :units="units"
            :is-loading="goalResults.isLoading.value"
          />
        </div>
      </aside>

      <!-- Feed: one column, two side by side on wide screens so cards keep a sensible width. -->
      <section
        class="grid content-start gap-3 lg:order-1 lg:col-span-8 2xl:col-span-9 2xl:grid-cols-2"
      >
        <!-- Loading -->
        <div v-if="isPending" class="grid gap-3 2xl:col-span-2 2xl:grid-cols-2" aria-busy="true">
          <HomeActivityCardSkeleton v-for="n in 4" :key="n" />
        </div>

        <!-- Error -->
        <ErrorState
          v-else-if="isError"
          class="2xl:col-span-2"
          :title="t('home.feed.error.title')"
          :description="t('home.feed.error.description')"
          @retry="refetchFeed"
        >
          <template #action="{ retry }">
            <Button variant="outline" @click="retry">{{ t('home.feed.error.retry') }}</Button>
          </template>
        </ErrorState>

        <!-- Empty -->
        <EmptyState
          v-else-if="isEmpty && !showUploadPlaceholder"
          class="2xl:col-span-2"
          :title="t('home.feed.empty.mine.title')"
          :description="t('home.feed.empty.mine.description')"
        >
          <template #icon>
            <ActivityIcon class="size-8" aria-hidden="true" />
          </template>
        </EmptyState>

        <!-- Feed -->
        <template v-else>
          <!-- Placeholder for an activity currently being uploaded. -->
          <HomeActivityCardSkeleton v-if="showUploadPlaceholder" />

          <template v-for="(activity, index) in activities" :key="activity.id">
            <HomeMonthDivider
              v-if="index > 0 && monthStarts.has(index)"
              class="2xl:col-span-2"
              :month="monthStarts.get(index)!"
              :units="units"
            />
            <HomeActivityCard
              :activity="activity"
              :units="units"
              :current-user-id="currentUserId"
            />
          </template>

          <!-- Infinite-scroll sentinel + accessible manual fallback. -->
          <div v-if="hasNextPage" ref="sentinel" class="flex justify-center 2xl:col-span-2">
            <Button variant="ghost" :disabled="isFetchingNextPage" @click="fetchNextPage">
              {{ isFetchingNextPage ? t('home.feed.loading') : t('home.feed.loadMore') }}
            </Button>
          </div>
        </template>
      </section>
    </div>
  </div>
</template>
