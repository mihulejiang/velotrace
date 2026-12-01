<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Activity as ActivityIcon, Plus, RefreshCw } from '@lucide/vue'

import HomeYearCard from '@/features/home/components/HomeYearCard.vue'
import UserDistanceStats from '@/features/home/components/UserDistanceStats.vue'
import UserGoalResults from '@/features/home/components/UserGoalResults.vue'
import HomeActivityCard from '@/features/home/components/HomeActivityCard.vue'
import HomeActivityCardSkeleton from '@/features/home/components/HomeActivityCardSkeleton.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorState } from '@/components/ui/error-state'
import { cn } from '@/lib/utils'
import { useToasts } from '@/composables/useToasts'
import { useInfiniteScroll } from '@/composables/useInfiniteScroll'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useDisplayUnits } from '@/features/activities/composables/useActivityDetail'
import { ACTIVITY_FILE_ACCEPT } from '@/features/upload/types'
import {
  uploadErrorMessage,
  useUploadActivityFileMutation,
} from '@/features/upload/composables/useUpload'
import {
  useActivityStatsQuery,
  useGoalResultsQuery,
  useRefreshActivitiesMutation,
  useUserActivitiesFeed,
} from '@/features/home/composables/useHome'

const { t } = useI18n()
const toasts = useToasts()

const { data: currentUser } = useCurrentUser()
const units = useDisplayUnits()
const currentUserId = computed(() => currentUser.value?.id ?? null)

/** Whether the viewer can pull fresh activities from a linked integration. */
const canRefresh = computed(
  () => !!currentUser.value?.isStravaLinked || !!currentUser.value?.isGarminConnectLinked,
)

// --- Cycling stats (sidebar) ---
const weekStats = useActivityStatsQuery(currentUserId, 'week')
const monthStats = useActivityStatsQuery(currentUserId, 'month')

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

// --- Add activity (file upload) ---
const fileInput = ref<HTMLInputElement | null>(null)
const uploadMutation = useUploadActivityFileMutation()
const acceptedFileTypes = ACTIVITY_FILE_ACCEPT

/**
 * Whether to show a placeholder card at the top of the viewer's own feed while
 * an upload is in flight. Scoped to the "mine" feed because that is where the
 * new activity is pinned to the top once the upload resolves.
 */
const showUploadPlaceholder = computed(() => uploadMutation.isPending.value)

/** Opens the hidden file picker. */
function pickFile(): void {
  fileInput.value?.click()
}

/** Uploads the chosen file, surfacing the outcome as a toast. */
function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) {
    return
  }
  uploadMutation.mutate(file, {
    onSuccess: () => toasts.success(t('home.upload.success')),
    onError: (error) => toasts.error(uploadErrorMessage(error, t)),
  })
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
</script>

<template>
  <div class="grid grid-cols-1 gap-3 lg:grid-cols-12">
    <!-- Sidebar: actions, cycling stats and goals. First on mobile, right on desktop. -->
    <aside
      class="flex flex-col gap-3 lg:sticky lg:top-[4.25rem] lg:order-2 lg:col-span-4 lg:self-start 2xl:col-span-3"
    >
      <Card class="flex flex-col gap-2">
        <Button :disabled="uploadMutation.isPending.value" @click="pickFile">
          <Plus class="size-4" aria-hidden="true" />
          {{ uploadMutation.isPending.value ? t('home.upload.uploading') : t('home.addActivity') }}
        </Button>
        <Button
          v-if="canRefresh"
          variant="outline"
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
        <input
          ref="fileInput"
          type="file"
          class="hidden"
          :accept="acceptedFileTypes"
          @change="onFileChange"
        />
      </Card>

      <div class="hidden flex-col gap-3 lg:flex">
        <UserDistanceStats
          :week-stats="weekStats.data.value"
          :month-stats="monthStats.data.value"
          :units="units"
          :is-loading="weekStats.isLoading.value || monthStats.isLoading.value"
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

        <HomeActivityCard
          v-for="activity in activities"
          :key="activity.id"
          :activity="activity"
          :units="units"
          :current-user-id="currentUserId"
        />

        <!-- Infinite-scroll sentinel + accessible manual fallback. -->
        <div v-if="hasNextPage" ref="sentinel" class="flex justify-center 2xl:col-span-2">
          <Button variant="ghost" :disabled="isFetchingNextPage" @click="fetchNextPage">
            {{ isFetchingNextPage ? t('home.feed.loading') : t('home.feed.loadMore') }}
          </Button>
        </div>
      </template>
    </section>
  </div>
</template>
