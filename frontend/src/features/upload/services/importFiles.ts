import type { BulkImportSource } from '@/features/import/services/import'
import {
  IngestionJobFailedError,
  uploadErrorMessage,
} from '@/features/upload/composables/useUpload'
import i18n from '@/i18n'
import { isLocalMobileMode } from '@/services/runtime'
import {
  ACTIVITY_FILE_EXTENSIONS,
  MAX_ACTIVITY_FILE_BYTES,
  type ActivityIngestionJob,
} from '@/features/upload/types'
import {
  isZipBlob,
  isZipBytes,
  openZipBlob,
  type ZipArchive,
  ZipFormatError,
} from '@/local/parsers/zipReader'

export interface ImportFile {
  name: string
  read: () => Promise<File>
}

/** Inspect the directory first so a profile backup never enters activity ingestion. */
export async function inspectImport(file: File) {
  if (!/\.zip$/i.test(file.name) && (file.size < 4 || !(await isZipBlob(file)))) return null
  const archive = await openZipBlob(file)
  const { profileFormat } = await import('@/local/handlers/profileBackup')
  const format = profileFormat(archive)
  if (format && format !== 'server' && !isLocalMobileMode())
    return { source: 'mobileBackup' as const }
  const zip = /\.zip$/i.test(file.name)
    ? file
    : new File([file], `${file.name}.zip`, { type: 'application/zip' })
  if (format) return { file: zip, source: 'backup' as const }
  const { isStravaExportArchive } = await import('@/local/handlers/bulkImport')
  const source: BulkImportSource = isStravaExportArchive(archive) ? 'strava' : 'generic'
  return { file: zip, archive, source }
}

/** Read only a confirmed failed member, one at a time. Strava files need the original manifest. */
function failedMember(archive: ZipArchive, name: string): ImportFile | undefined {
  const entry = archive.getEntry(name)
  if (
    !entry ||
    entry.name !== name ||
    ![0, 8].includes(entry.compressionMethod) ||
    entry.isEncrypted ||
    !entry.uncompressedSize ||
    entry.uncompressedSize > MAX_ACTIVITY_FILE_BYTES
  )
    return
  const filename = name.split('/').at(-1)!
  if (!ACTIVITY_FILE_EXTENSIONS.some((ext) => filename.toLowerCase().endsWith(`.${ext}`))) return
  return {
    name,
    read: async () => {
      const bytes = await archive.readEntry(entry, MAX_ACTIVITY_FILE_BYTES)
      if (!bytes || isZipBytes(bytes))
        throw new ZipFormatError('invalid_zip', 'Expected an activity file')
      return new File([bytes], filename)
    },
  }
}

export interface ImportFailure {
  name: string
  reason: string
  retry?: ImportFile
  count: number
}

export interface ImportReport {
  created: number
  duplicates: number
  issues: ImportFailure[]
  gears?: number
}

/** A failed member is retryable only if its standalone source bytes are available. */
export function receiptFailures(
  job: Pick<ActivityIngestionJob, 'import_receipt' | 'files_failed'>,
  name: string,
  zip?: { source: BulkImportSource; archive: ZipArchive },
): ImportFailure[] {
  const { t } = i18n.global
  const files = job.import_receipt?.failed_files ?? []
  const issues: ImportFailure[] = files.map((file) => {
    const label = name ? `${name} / ${file.name}` : file.name
    const member = zip?.source === 'generic' ? failedMember(zip.archive, file.name) : undefined
    const reason = uploadErrorMessage(new IngestionJobFailedError(file.error_code), t)
    return {
      name: label,
      count: 1,
      reason: zip?.source === 'strava' ? reason + ' · ' + t('home.upload.stravaFailure') : reason,
      retry: member && { ...member, name: label },
    }
  })
  const remaining = (job.files_failed ?? 0) - files.length
  if (remaining > 0)
    issues.push({ name, reason: t('home.upload.unnamed', { count: remaining }), count: remaining })
  return issues
}

/** Keep the counts distinct even when the only result is a duplicate or a failure. */
export function importSummary(created: number, duplicates: number, failed: number, gears = 0) {
  const { t } = i18n.global
  if (failed && created && !duplicates && !gears) {
    return t('home.upload.batchPartial', { succeeded: created, total: created + failed, failed })
  }
  const parts = []
  if (created)
    parts.push(
      created === 1 ? t('home.upload.success') : t('home.upload.batchSuccess', { count: created }),
    )
  if (duplicates) parts.push(t('home.upload.duplicates', { count: duplicates }))
  if (gears) parts.push(t('home.upload.gears', { count: gears }))
  if (failed) parts.push(t('home.upload.failures', { count: failed }))
  return parts.join(' · ')
}
