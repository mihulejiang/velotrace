<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Activity as ActivityIcon, ListFilter, RefreshCw, Upload } from '@lucide/vue'
import { RouterLink } from 'vue-router'

import { isPinnedActivity } from '@/features/upload/composables/usePinnedActivities'
import HomeMonthDivider from '@/features/home/components/HomeMonthDivider.vue'
import HomePeriodCard from '@/features/home/components/HomePeriodCard.vue'
import UserGoalResults from '@/features/home/components/UserGoalResults.vue'
import HomeActivityCard from '@/features/home/components/HomeActivityCard.vue'
import HomeActivityCardSkeleton from '@/features/home/components/HomeActivityCardSkeleton.vue'
import { useFeedReturn } from '@/features/home/composables/useFeedReturn'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { cn } from '@/lib/utils'
import { useToasts } from '@/composables/useToasts'
import { useInfiniteScroll } from '@/composables/useInfiniteScroll'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useDisplayUnits } from '@/features/activities/composables/useActivityDetail'
import { ACTIVITY_FILE_ACCEPT } from '@/features/upload/types'
import { useActivityImport } from '@/features/upload/stores/activityImport'
import { isLocalMobileMode } from '@/services/runtime'
import { useUnitFormat } from '@/composables/useUnitFormat'
import { useActivitySummaryQuery } from '@/features/summary/composables/useSummary'
import { currentMonth, monthLabel, monthStart } from '@/features/summary/utils/period'
import { rideLocalDay } from '@/utils/datetime'
import { formatFixed } from '@/utils/formatNumber'
import { kmToMiles } from '@/utils/units'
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
  () =>
    !isLocalMobileMode() &&
    (!!currentUser.value?.isStravaLinked || !!currentUser.value?.isGarminConnectLinked),
)

// --- Goal results (sidebar, only once the viewer has set a goal) ---
const goalResults = useGoalResultsQuery()
const showGoals = computed(
  () => goalResults.isLoading.value || (goalResults.data.value?.length ?? 0) > 0,
)

// --- Feed (center): the viewer's own activities only ---
const mine = useUserActivitiesFeed(currentUserId)
const { period, restoring, rememberRide } = useFeedReturn(currentUserId, mine)

const activities = computed(() => mine.data.value?.pages.flatMap((slice) => slice.items) ?? [])
const latest = computed(() => activities.value[0])
const earlier = computed(() => activities.value.slice(1))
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
  enabled: () => !restoring.value && hasNextPage.value && !isFetchingNextPage.value,
})

// --- Add activity (file upload: multi-file picker + page drag-and-drop) ---
const fileInput = ref<HTMLInputElement | null>(null)
const imports = useActivityImport()
const isUploading = computed(() => !!imports.progress)
const uploadButtonLabel = computed(() =>
  isUploading.value ? t('home.upload.uploading') : t('home.addActivity'),
)

function pickFile(): void {
  fileInput.value?.click()
}

/** Uploads the chosen file(s), resetting the input so the same files can be re-selected. */
function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  void imports.uploadFiles(files)
}

// Page-level drag-and-drop upload state. Track nested enter/leave depth so moving
// over child elements does not flicker the drop overlay.
const dragDepth = ref(0)
const isDraggingFiles = computed(() => dragDepth.value > 0)

function hasDraggedFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

function onDragEnter(event: DragEvent): void {
  if (isUploading.value || !hasDraggedFiles(event)) return
  event.preventDefault()
  dragDepth.value += 1
}

function onDragOver(event: DragEvent): void {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = isUploading.value ? 'none' : 'copy'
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
  void imports.uploadFiles(files)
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
const importsOnTop = computed(() => activities.value.filter((a) => isPinnedActivity(a.id)).length)
const monthStarts = computed(() => {
  const out = new Map<number, string>()
  let last = ''
  activities.value.forEach((activity, index) => {
    if (isPinnedActivity(activity.id)) return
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
const headerMonthQuery = useActivitySummaryQuery(
  'month',
  () => ({
    date: monthStart(headerMonth.value),
    type: null,
  }),
  () => monthStarts.value.has(0),
)
const headerSummary = computed(() => {
  if (importsOnTop.value) return t('home.creation.imported', { n: importsOnTop.value })
  const tot = headerMonthQuery.data.value?.totals
  if (!tot || !monthStarts.value.has(0)) return ''
  const imperial = units.value === 'imperial'
  const dist = imperial ? kmToMiles(tot.totalDistance / 1000) : tot.totalDistance / 1000
  return t(
    'home.header.summary',
    {
      month: monthLabel(`${headerMonth.value}-01`, locale.value),
      rides: tot.activityCount,
      distance: formatFixed(dist, 1),
      unit: unitLabel(imperial ? 'mi' : 'km'),
    },
    tot.activityCount,
  )
})
</script>

<template>
  <div
    ref="home"
    class="relative flex flex-col gap-4"
    @pointerdown="restoring = false"
    @wheel.passive="restoring = false"
    @keydown="restoring = false"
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
    <header class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <h1 class="text-page-title">{{ t('home.header.title') }}</h1>
      <div class="ms-auto flex items-center gap-2">
        <Button as-child variant="outline" size="sm">
          <RouterLink :to="{ name: 'activities' }" :title="t('home.header.manage')">
            <ListFilter class="size-4" aria-hidden="true" />
            {{ t('home.header.list') }}
          </RouterLink>
        </Button>
        <Button
          v-if="canRefresh"
          variant="outline"
          size="sm"
          class="max-sm:size-8"
          :title="t('home.refresh.label')"
          :disabled="refreshMutation.isPending.value"
          @click="onRefresh"
        >
          <RefreshCw
            :class="cn('size-4', refreshMutation.isPending.value && 'motion-safe:animate-spin')"
            aria-hidden="true"
          />
          <span class="max-sm:sr-only">{{
            refreshMutation.isPending.value ? t('home.refresh.refreshing') : t('home.refresh.label')
          }}</span>
        </Button>
        <Button
          v-if="!isEmpty"
          size="sm"
          :title="uploadButtonLabel"
          :disabled="isUploading"
          @click="pickFile"
        >
          <Upload class="size-4" aria-hidden="true" />
          {{ uploadButtonLabel }}
        </Button>
        <input
          ref="fileInput"
          type="file"
          multiple
          class="hidden"
          :accept="ACTIVITY_FILE_ACCEPT"
          @change="onFileChange"
        />
      </div>
      <p v-if="isPending || latest" class="min-h-4 basis-full text-hint tabular-nums">
        {{ headerSummary }}
      </p>
    </header>

    <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
      <div class="grid min-w-0 gap-4 lg:col-span-8 2xl:col-span-9">
        <div
          v-if="isUploading"
          role="status"
          class="flex items-center gap-2 text-body tabular-nums"
        >
          <Upload class="size-4" aria-hidden="true" />
          {{ imports.progress }}
        </div>
        <p v-if="imports.unconfirmed" role="status" class="text-body">
          {{ t('home.upload.unconfirmed', { count: imports.unconfirmed }) }}
        </p>
        <details v-if="imports.failedCount" open class="rounded-card border bg-card p-3 text-body">
          <summary class="cursor-pointer font-medium">
            {{ t('home.upload.failures', { count: imports.failedCount }) }}
          </summary>
          <ul class="mt-2 max-h-48 space-y-1 overflow-auto text-hint">
            <li v-for="(item, i) in imports.failures" :key="i" class="break-words">
              <span class="text-foreground">{{ item.name }}</span>
              <span v-if="item.reason"> · {{ item.reason }}</span>
            </li>
          </ul>
          <div class="mt-2 flex flex-wrap gap-2">
            <Button
              v-if="imports.retryCount"
              size="sm"
              variant="outline"
              :disabled="isUploading"
              @click="imports.retryFailed()"
            >
              {{ t('home.upload.retryFailed', { count: imports.retryCount }) }}
            </Button>
            <Button size="sm" variant="ghost" @click="imports.clearResults()">{{
              t('home.upload.dismiss')
            }}</Button>
          </div>
        </details>
        <HomeActivityCardSkeleton v-if="isPending" aria-busy="true" />
        <ErrorState
          v-else-if="isError"
          :title="t('home.feed.error.title')"
          :description="t('home.feed.error.description')"
          @retry="refetchFeed"
        >
          <template #action="{ retry }">
            <Button variant="outline" @click="retry">{{ t('home.feed.error.retry') }}</Button>
          </template>
        </ErrorState>
        <EmptyState
          v-else-if="isEmpty"
          :title="t('home.feed.empty.mine.title')"
          :description="t('home.feed.empty.mine.description')"
        >
          <template #icon>
            <ActivityIcon class="size-8" aria-hidden="true" />
          </template>
          <template #action>
            <Button size="sm" :disabled="isUploading" @click="pickFile">
              <Upload class="size-4" aria-hidden="true" />
              {{ uploadButtonLabel }}
            </Button>
          </template>
        </EmptyState>

        <template v-else>
          <HomeActivityCard
            v-if="latest"
            :key="latest.id"
            :activity="latest"
            :units="units"
            :current-user-id="currentUserId"
            featured
            :month-distance="
              monthStarts.has(0) ? headerMonthQuery.data.value?.totals.totalDistance : undefined
            "
            @open-ride="rememberRide"
          />
        </template>
      </div>

      <aside
        class="flex min-w-0 flex-col gap-4 lg:sticky lg:top-17 lg:col-span-4 lg:row-span-2 2xl:col-span-3"
      >
        <HomePeriodCard
          v-model:period="period"
          :units="units"
          :first-day-of-week="currentUser?.firstDayOfWeek ?? 'monday'"
        />
        <UserGoalResults
          v-if="showGoals"
          :goals="goalResults.data.value ?? []"
          :units="units"
          :is-loading="goalResults.isLoading.value"
        />
      </aside>

      <div
        v-if="isPending"
        class="grid gap-4 lg:col-span-8 2xl:col-span-9 2xl:grid-cols-2"
        aria-busy="true"
      >
        <HomeActivityCardSkeleton v-for="n in 6" :key="n" />
      </div>
      <section
        v-else-if="!isError && (earlier.length || hasNextPage)"
        class="grid min-w-0 content-start gap-4 lg:col-span-8 2xl:col-span-9 2xl:grid-cols-2"
      >
        <template v-for="(activity, index) in earlier" :key="activity.id">
          <HomeMonthDivider
            v-if="monthStarts.has(index + 1)"
            class="2xl:col-span-2"
            :month="monthStarts.get(index + 1)!"
            :units="units"
          />
          <HomeActivityCard
            :activity="activity"
            :units="units"
            :current-user-id="currentUserId"
            @open-ride="rememberRide"
          />
        </template>
        <div v-if="hasNextPage" ref="sentinel" class="flex justify-center 2xl:col-span-2">
          <Button variant="ghost" :disabled="isFetchingNextPage" @click="fetchNextPage">
            {{ isFetchingNextPage ? t('home.feed.loading') : t('home.feed.loadMore') }}
          </Button>
        </div>
      </section>
    </div>
  </div>
</template>
