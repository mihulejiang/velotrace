<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { FolderInput, LoaderCircle } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useToasts } from '@/composables/useToasts'
import BulkImportProgress from '@/features/import/components/BulkImportProgress.vue'
import {
  useBulkImportFromFolderMutation,
  useBulkImportJob,
} from '@/features/import/composables/useImport'
import { isTerminalIngestionJob } from '@/features/upload/types'
import { isProblem } from '@/services/problems'

const { t } = useI18n()
const toasts = useToasts()

const fromFolder = useBulkImportFromFolderMutation()

const job = useBulkImportJob('generic', fromFolder.data)

const running = computed(
  () => fromFolder.isPending.value || (job.value !== null && !isTerminalIngestionJob(job.value)),
)

function onError(error: Error): void {
  if (isProblem(error, 'conflict')) {
    toasts.error(t('settings.import.bulk.alreadyRunning'))
    return
  }
  toasts.error(t('settings.import.bulk.error'))
}

function importFromFolder(): void {
  fromFolder.mutate('generic', {
    onError,
  })
}
</script>

<template>
  <Card class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <div
          class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted-foreground/15 text-muted-foreground"
        >
          <FolderInput class="size-5" aria-hidden="true" />
        </div>
        <div class="min-w-0">
          <h2 class="text-card-heading">{{ t('settings.import.bulk.title') }}</h2>
          <p class="text-hint">{{ t('settings.import.bulk.subtitle') }}</p>
        </div>
      </div>

      <div class="flex flex-wrap gap-2">
        <Button size="sm" :disabled="running" @click="importFromFolder">
          <LoaderCircle
            v-if="fromFolder.isPending.value"
            class="size-4 animate-spin"
            aria-hidden="true"
          />
          {{ t('settings.import.bulk.folderButton') }}
        </Button>
      </div>
    </div>

    <BulkImportProgress v-if="job" :job="job" />
  </Card>
</template>
