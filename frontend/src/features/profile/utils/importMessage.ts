import type { ProfileImportStatus } from '@/features/profile/types'

/** Describes the same import job in the profile card and the native share notification. */
export function profileImportMessage(
  status: ProfileImportStatus,
  t: (key: string, params?: Record<string, number | string>) => string,
): string {
  if (status.error_code === 'files_incomplete' || status.imported?.warning_count)
    return t('settings.profile.dataTransfer.failure.files_incomplete')
  if (status.status === 'failed') {
    const reason = t(
      `settings.profile.dataTransfer.failure.${status.error_code ?? 'processing_failed'}`,
    )
    return t('settings.profile.dataTransfer.status.failed', { reason })
  }
  return t(`settings.profile.dataTransfer.status.${status.status}`, {
    activities: status.imported?.activities ?? 0,
    count: status.imported?.activities ?? 0,
    gears: status.imported?.gears ?? 0,
  })
}
