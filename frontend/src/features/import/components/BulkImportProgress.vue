<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { importSummary, receiptFailures } from '@/features/upload/services/importFiles'
import { type ActivityIngestionJob, isTerminalIngestionJob } from '@/features/upload/types'

const props = defineProps<{ job: ActivityIngestionJob }>()

const { t, te } = useI18n()

const total = computed(() => props.job.files_total ?? 0)
const done = computed(() => props.job.files_done ?? 0)
const failed = computed(() => props.job.files_failed ?? 0)
const finished = computed(() => isTerminalIngestionJob(props.job))
const issues = computed(() => (finished.value ? receiptFailures(props.job, '') : []))
const result = computed(() => {
  const receipt = props.job.import_receipt
  return receipt && importSummary(receipt.created_count, receipt.duplicate_count, failed.value)
})
const stagingFailed = computed(() => props.job.status === 'failed')
/** The failure text for the job's error code, or the generic one for a code the client does not know. */
const failureText = computed(() => {
  const key = `settings.import.job.failure.${props.job.error_code}`
  return te(key) ? t(key) : t('settings.import.job.failed')
})
</script>

<template>
  <p class="text-hint" role="status" aria-live="polite">
    <template v-if="stagingFailed">{{ failureText }}</template>
    <template v-else-if="finished && result">{{ result }}</template>
    <template v-else-if="finished">
      {{ t('settings.import.job.finished', { done, failed, total, count: total }) }}
    </template>
    <template v-else-if="total === 0">{{ t('settings.import.job.preparing') }}</template>
    <template v-else>{{
      t('settings.import.job.progress', { done, failed, total, count: total })
    }}</template>
  </p>
  <ul v-if="issues.length" class="max-h-48 space-y-1 overflow-auto text-hint">
    <li v-for="(issue, i) in issues" :key="i" class="break-words">
      <span v-if="issue.name" class="text-foreground">{{ issue.name }} · </span>{{ issue.reason }}
    </li>
  </ul>
</template>
