<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { INTEGRATION_LOGOS } from '@/constants/integrationLogos'
import { useToasts } from '@/composables/useToasts'
import BulkImportProgress from '@/features/import/components/BulkImportProgress.vue'
import {
  useBulkImportFromFolderMutation,
  useBulkImportJob,
  useImportStravaBikesMutation,
  useImportStravaShoesMutation,
} from '@/features/import/composables/useImport'
import { isTerminalIngestionJob } from '@/features/upload/types'
import { isProblem } from '@/services/problems'
import { isLocalMobileMode } from '@/services/runtime'

type CsvChoice = 'bikes' | 'shoes'

const CSV_ACCEPT = '.csv,text/csv'

const { t } = useI18n()
const toasts = useToasts()
const localMobile = isLocalMobileMode()

const fromFolder = useBulkImportFromFolderMutation()
const bikesMutation = useImportStravaBikesMutation()
const shoesMutation = useImportStravaShoesMutation()

const job = localMobile ? ref(null) : useBulkImportJob('strava', fromFolder.data)
const csvFileInput = ref<HTMLInputElement | null>(null)
const pendingCsvChoice = ref<CsvChoice | null>(null)

const importing = computed(
  () => fromFolder.isPending.value || (job.value !== null && !isTerminalIngestionJob(job.value)),
)
const isPending = computed(
  () => importing.value || bikesMutation.isPending.value || shoesMutation.isPending.value,
)

function onActivitiesError(error: Error): void {
  if (isProblem(error, 'conflict')) {
    toasts.error(t('settings.import.bulk.alreadyRunning'))
    return
  }
  toasts.error(t('settings.import.strava.activitiesError'))
}

function importFromFolder(): void {
  fromFolder.mutate('strava', {
    onError: onActivitiesError,
  })
}

function chooseCsv(choice: CsvChoice): void {
  pendingCsvChoice.value = choice
  csvFileInput.value?.click()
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
        ref="csvFileInput"
        type="file"
        :accept="CSV_ACCEPT"
        class="hidden"
        @change="onCsvFileChosen"
      />

      <div class="flex flex-wrap items-center gap-2">
        <Button v-if="!localMobile" size="sm" :disabled="isPending" @click="importFromFolder">
          {{ t('settings.import.strava.activitiesFolder') }}
        </Button>
        <Button
          v-for="kind in ['bikes', 'shoes'] as const"
          :key="kind"
          size="sm"
          variant="outline"
          :disabled="isPending"
          @click="chooseCsv(kind)"
        >
          {{
            t(kind === 'bikes' ? 'settings.import.strava.bikes' : 'settings.import.strava.shoes')
          }}
        </Button>
      </div>
    </div>

    <BulkImportProgress v-if="job" :job="job" />
  </Card>
</template>
