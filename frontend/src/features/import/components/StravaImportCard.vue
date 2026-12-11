<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, LoaderCircle, Upload } from '@lucide/vue'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { INTEGRATION_LOGOS } from '@/constants/integrationLogos'
import { useToasts } from '@/composables/useToasts'
import BulkImportProgress from '@/features/import/components/BulkImportProgress.vue'
import {
  useBulkImportFromArchiveMutation,
  useBulkImportFromFolderMutation,
  useBulkImportJob,
  useImportStravaBikesMutation,
  useImportStravaShoesMutation,
} from '@/features/import/composables/useImport'
import { type ActivityIngestionJob, isTerminalIngestionJob } from '@/features/upload/types'
import { isProblem } from '@/services/problems'
import { isLocalMobileMode } from '@/services/runtime'

type CsvChoice = 'bikes' | 'shoes'

const ZIP_ACCEPT = '.zip,application/zip,application/x-zip-compressed'
const CSV_ACCEPT = '.csv,text/csv'

const { t } = useI18n()
const toasts = useToasts()
const localMobile = isLocalMobileMode()

const fromFolder = useBulkImportFromFolderMutation()
const fromArchive = useBulkImportFromArchiveMutation()
const bikesMutation = useImportStravaBikesMutation()
const shoesMutation = useImportStravaShoesMutation()

const job = useBulkImportJob('strava')
const zipFileInput = ref<HTMLInputElement | null>(null)
const csvFileInput = ref<HTMLInputElement | null>(null)
const pendingCsvChoice = ref<CsvChoice | null>(null)

const importing = computed(
  () =>
    fromFolder.isPending.value ||
    fromArchive.isPending.value ||
    (job.value !== null && !isTerminalIngestionJob(job.value)),
)
const isPending = computed(
  () => importing.value || bikesMutation.isPending.value || shoesMutation.isPending.value,
)

function onAccepted(acceptedJob: ActivityIngestionJob): void {
  if (isTerminalIngestionJob(acceptedJob) && acceptedJob.status === 'succeeded') {
    const total = acceptedJob.files_total ?? 0
    const done = acceptedJob.files_done ?? 0
    const failed = acceptedJob.files_failed ?? 0
    toasts.success(t('settings.import.job.finished', { done, failed, total, count: total }))
    return
  }
  toasts.info(t('settings.import.strava.activitiesQueued'))
}

function onActivitiesError(error: Error): void {
  if (isProblem(error, 'conflict')) {
    toasts.error(t('settings.import.bulk.alreadyRunning'))
    return
  }
  toasts.error(t('settings.import.strava.activitiesError'))
}

function importFromFolder(): void {
  fromFolder.mutate('strava', {
    onSuccess: onAccepted,
    onError: onActivitiesError,
  })
}

function chooseArchive(): void {
  // Call .click() synchronously inside the user gesture so iOS Safari/WKWebView never blocks the picker.
  zipFileInput.value?.click()
}

function chooseCsv(choice: CsvChoice): void {
  pendingCsvChoice.value = choice
  csvFileInput.value?.click()
}

function onZipFileChosen(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) {
    return
  }
  fromArchive.mutate(
    { file, source: 'strava' },
    { onSuccess: onAccepted, onError: onActivitiesError },
  )
}

function onCsvFileChosen(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  const choice = pendingCsvChoice.value
  input.value = ''
  pendingCsvChoice.value = null
  if (!file || choice === null) {
    return
  }
  if (choice === 'bikes') {
    bikesMutation.mutate(file, {
      onSuccess: () => toasts.success(t('settings.import.strava.bikesSuccess')),
      onError: () => toasts.error(t('settings.import.strava.bikesError')),
    })
  } else {
    shoesMutation.mutate(file, {
      onSuccess: () => toasts.success(t('settings.import.strava.shoesSuccess')),
      onError: () => toasts.error(t('settings.import.strava.shoesError')),
    })
  }
}
</script>

<template>
  <Card class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <img
          :src="INTEGRATION_LOGOS.stravaMark"
          :alt="t('settings.import.strava.title')"
          class="size-10 shrink-0 object-contain rounded"
        />
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="text-card-heading">{{ t('settings.import.strava.title') }}</h2>
            <Badge variant="secondary">{{ t('settings.import.beta') }}</Badge>
          </div>
          <p class="text-hint">{{ t('settings.import.strava.subtitle') }}</p>
        </div>
      </div>

      <input
        ref="zipFileInput"
        type="file"
        :accept="ZIP_ACCEPT"
        class="hidden"
        @change="onZipFileChosen"
      />
      <input
        ref="csvFileInput"
        type="file"
        :accept="CSV_ACCEPT"
        class="hidden"
        @change="onCsvFileChosen"
      />

      <div class="flex flex-wrap items-center gap-2">
        <Button size="sm" :disabled="isPending" @click="chooseArchive">
          <LoaderCircle
            v-if="fromArchive.isPending.value"
            class="size-4 animate-spin"
            aria-hidden="true"
          />
          <Upload v-else class="size-4" aria-hidden="true" />
          {{ t('settings.import.strava.uploadZipButton') }}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button variant="outline" size="sm" :disabled="isPending">
              {{ t('settings.import.strava.moreOptions') }}
              <ChevronDown class="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-64">
            <DropdownMenuItem @select="chooseArchive">
              {{ t('settings.import.strava.activitiesUpload') }}
            </DropdownMenuItem>
            <DropdownMenuItem v-if="!localMobile" @select="importFromFolder">
              {{ t('settings.import.strava.activitiesFolder') }}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem @select="chooseCsv('bikes')">
              {{ t('settings.import.strava.bikes') }}
            </DropdownMenuItem>
            <DropdownMenuItem @select="chooseCsv('shoes')">
              {{ t('settings.import.strava.shoes') }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>

    <BulkImportProgress v-if="job" :job="job" />
  </Card>
</template>
