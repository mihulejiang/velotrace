import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { useRouter } from 'vue-router'
import { useQueryClient } from '@tanstack/vue-query'

import { useJobQuery } from '@/composables/useJobQuery'
import { useToasts } from '@/composables/useToasts'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useAuthStore } from '@/features/auth/stores/auth'
import { useBulkImportFromArchiveMutation } from '@/features/import/composables/useImport'
import { stageIncomingProfileBackup } from '@/features/profile/composables/useDataTransfer'
import {
  importSummary,
  receiptFailures,
  type ImportFailure,
  type ImportReport,
  inspectImport,
  type ImportFile,
} from '@/features/upload/services/importFiles'
import {
  IngestionJobFailedError,
  uploadErrorMessage,
  useUploadActivityFileMutation,
} from '@/features/upload/composables/useUpload'
import {
  type ActivityIngestionJob,
  isTerminalIngestionJob,
  UploadValidationError,
} from '@/features/upload/types'
import i18n from '@/i18n'
import { ZipFormatError } from '@/local/parsers/zipReader'
import { HttpError } from '@/services/http'
import { seedJob } from '@/services/jobStatus'

/** The picker and drag-and-drop share one sequential queue while the owner navigates. */
export const useActivityImport = defineStore('activityImport', () => {
  const { t } = i18n.global
  const router = useRouter()
  const client = useQueryClient()
  const toasts = useToasts()
  const auth = useAuthStore()
  const { data: user } = useCurrentUser()
  const owner = computed(() => user.value?.id)
  const failures = shallowRef<ImportFailure[]>([])
  const failedCount = computed(() => failures.value.reduce((n, item) => n + item.count, 0))
  const retries = computed(() => failures.value.flatMap((f) => (f.retry ? [f.retry] : [])))
  const unconfirmed = ref(0)
  const batch = ref<{ done: number; total: number } | null>(null)
  const jobId = ref<string | null>(null)
  const query = useJobQuery<'activity_upload' | 'activity_bulk_import'>(jobId, { intervalMs: 1500 })
  const progress = computed(() => {
    if (!batch.value) return ''
    if (jobId.value && query.isError.value) return t('home.upload.checking')
    const job = query.data.value
    if (jobId.value && job?.files_total) {
      return t('home.upload.uploadingBatch', {
        done: (job.files_done ?? 0) + (job.files_failed ?? 0),
        total: job.files_total,
      })
    }
    return batch.value.total > 1
      ? t('home.upload.uploadingBatch', batch.value)
      : t('home.upload.uploading')
  })

  function clearResults() {
    failures.value = []
    unconfirmed.value = 0
  }

  let session = 0
  watch(
    [owner, () => auth.sessionId],
    () => {
      session++
      jobId.value = null
      batch.value = null
      clearResults()
    },
    { flush: 'sync' },
  )

  // A timed-out read leaves the job in progress. The query resumes with the same ID.
  async function follow(request: Promise<ActivityIngestionJob>): Promise<ActivityIngestionJob> {
    const token = session
    const job = await request
    if (token !== session || !batch.value) throw new Error('Import session ended')
    if (isTerminalIngestionJob(job)) return job
    seedJob(client, job)
    jobId.value = job.id
    return new Promise((resolve, reject) => {
      const stop = watch([query.data, query.error, jobId], ([current, error, id]) => {
        const ended = id !== job.id
        const unavailable =
          error instanceof HttpError && [401, 403, 404, 410].includes(error.status)
        if (!ended && !unavailable && (current?.id !== job.id || !isTerminalIngestionJob(current)))
          return
        stop()
        if (!ended) jobId.value = null
        if (ended || unavailable || !current) reject(new Error('Import status unavailable'))
        else resolve(current)
      })
    })
  }
  const upload = useUploadActivityFileMutation(follow)
  const bulk = useBulkImportFromArchiveMutation(follow)

  function recordReport({ created, duplicates, issues, gears }: ImportReport) {
    failures.value = [...failures.value, ...issues]
    const failed = issues.reduce((n, item) => n + item.count, 0)
    const message = importSummary(created, duplicates, failed, gears)
    if (!message) return
    if (failed) {
      if (created || duplicates || gears) toasts.warning(message)
      else toasts.error(message)
    } else if (created || gears) toasts.success(message)
    else toasts.info(message)
  }

  async function run(files: ImportFile[], retry = false) {
    if (!files.length || batch.value || !owner.value) return
    const token = session
    if (retry) failures.value = failures.value.filter((item) => !item.retry)
    else clearResults()
    let created = 0
    let duplicates = 0
    const backups: File[] = []
    const issues: ImportFailure[] = []
    batch.value = { done: 0, total: files.length }

    for (const candidate of files) {
      let submitted = false
      try {
        const file = await candidate.read()
        const zip = await inspectImport(file)
        if (token !== session) return
        if (zip?.source === 'mobileBackup') {
          issues.push({ name: candidate.name, reason: t('home.upload.mobileBackup'), count: 1 })
          continue
        }
        if (zip?.source === 'backup') {
          backups.push(zip.file)
          continue
        }
        submitted = true
        const job = zip
          ? await bulk.mutateAsync({ file: zip.file, source: zip.source })
          : await upload.mutateAsync(file)
        if (token !== session) return
        const receipt = job.import_receipt
        if (job.status === 'failed') {
          const reason = uploadErrorMessage(new IngestionJobFailedError(job.error_code), t)
          issues.push({
            name: candidate.name,
            reason,
            count: 1,
            retry: zip ? undefined : candidate,
          })
          continue
        }
        created += receipt?.created_count ?? job.files_done ?? job.activity_ids.length
        duplicates += receipt?.duplicate_count ?? 0
        issues.push(...receiptFailures(job, candidate.name, zip ?? undefined))
      } catch (error) {
        if (token !== session) return
        const refused =
          error instanceof HttpError &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408
        if (submitted && !refused && !(error instanceof UploadValidationError)) {
          unconfirmed.value++
          continue
        }
        const reason =
          error instanceof ZipFormatError
            ? t(
                error.code === 'too_large'
                  ? 'home.upload.tooLarge'
                  : 'home.upload.failed.invalid_file',
              )
            : uploadErrorMessage(error, t)
        issues.push({
          name: candidate.name,
          reason,
          count: 1,
          retry: refused ? candidate : undefined,
        })
      } finally {
        if (token === session && batch.value) batch.value.done++
      }
    }

    if (token !== session) return
    batch.value = null
    recordReport({ created, duplicates, issues })
    if (backups.length) {
      backups.forEach(stageIncomingProfileBackup)
      await router.push({ name: 'settings-profile', query: { tab: 'privacy' } })
    }
  }

  function uploadFiles(files: File[]) {
    return run(files.map((file) => ({ name: file.name, read: async () => file })))
  }

  function retryFailed() {
    return run(retries.value, true)
  }

  return {
    failures,
    failedCount,
    retryCount: computed(() => retries.value.length),
    unconfirmed,
    progress,
    recordReport,
    uploadFiles,
    retryFailed,
    clearResults,
  }
})
