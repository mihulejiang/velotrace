import type { Schemas } from '@/types'
import { apiFetch } from '@/services/http'

import type { FootprintPhoto, FootprintPhotoImportResult, FootprintPhotoMeta } from '../types'
import type { ImportRange, RideWindow } from '../utils/photoImport'

type PhotoDto = Schemas['FootprintPhotoRead']

function mapPhoto(dto: PhotoDto): FootprintPhoto {
  return {
    id: dto.id,
    latitude: dto.latitude,
    longitude: dto.longitude,
    takenAt: dto.taken_at ?? null,
    takenLocal: dto.taken_local ?? null,
    activityId: dto.activity_id ?? null,
    activityName: dto.activity_name ?? null,
    url: dto.url,
    thumbUrl: dto.thumb_url,
    width: dto.width ?? null,
    height: dto.height ?? null,
  }
}

/**
 * Lists the user's geotagged photos for the heatmap, newest first.
 *
 * @param range - Optional inclusive local-date window (`YYYY-MM-DD`).
 * @param signal - Optional abort signal from TanStack Query.
 */
export async function fetchFootprintPhotos(
  range: { startDate: string | null; endDate: string | null },
  signal?: AbortSignal,
): Promise<{ photos: FootprintPhoto[]; truncated: boolean }> {
  const params = new URLSearchParams()
  if (range.startDate) params.set('start_date', range.startDate)
  if (range.endDate) params.set('end_date', range.endDate)
  const photos = new Map<string, FootprintPhoto>()
  let offset = 0
  while (true) {
    signal?.throwIfAborted()
    if (offset) params.set('offset', String(offset))
    const qs = params.toString()
    const dto = await apiFetch<Schemas['FootprintPhotoList']>(
      qs ? `/activities/heatmap/photos?${qs}` : '/activities/heatmap/photos',
      { signal },
    )
    for (const item of dto.photos ?? []) photos.set(item.id, mapPhoto(item))
    // Older servers report truncation without an offset. Keep their photos and warn once.
    if (!dto.truncated || !dto.next_offset || dto.next_offset <= offset) {
      return { photos: [...photos.values()], truncated: dto.truncated ?? false }
    }
    offset = dto.next_offset
  }
}

/**
 * Uploads one batch of prepared photos with the metadata read from their EXIF.
 *
 * @param files - Resized photos (JPEG), one per entry of `metas`.
 * @param metas - Position, capture time and original-file hash per photo.
 */
export async function importFootprintPhotos(
  files: readonly File[],
  metas: readonly FootprintPhotoMeta[],
): Promise<FootprintPhotoImportResult> {
  const form = new FormData()
  for (const file of files) form.append('files', file, file.name)
  form.append(
    'metadata',
    JSON.stringify(
      metas.map((m) => ({
        latitude: m.latitude,
        longitude: m.longitude,
        taken_local: m.takenLocal,
        offset: m.offset,
        source_hash: m.sourceHash,
      })),
    ),
  )
  const dto = await apiFetch<Schemas['FootprintPhotoImportResult']>('/activities/heatmap/photos', {
    method: 'POST',
    body: form,
    timeoutMs: 0,
  })
  return {
    imported: dto.imported ?? 0,
    duplicates: dto.duplicates ?? 0,
    failed: (dto.failed ?? []).map((f) => ({ index: f.index, reason: f.reason })),
  }
}

/** Deletes one of the user's photos. */
export async function deleteFootprintPhoto(photoId: string): Promise<void> {
  await apiFetch(`/activities/heatmap/photos/${encodeURIComponent(photoId)}`, {
    method: 'DELETE',
    responseType: 'void',
  })
}

/**
 * When the user's rides ran within a local-date range, so only photos taken
 * during a ride are uploaded.
 */
export async function fetchRideWindows(range: ImportRange): Promise<RideWindow[]> {
  const params = new URLSearchParams()
  if (range.startDate) params.set('start_date', range.startDate)
  if (range.endDate) params.set('end_date', range.endDate)
  const qs = params.toString()
  const dto = await apiFetch<Schemas['RideWindowList']>(
    qs
      ? `/activities/heatmap/photos/ride-windows?${qs}`
      : '/activities/heatmap/photos/ride-windows',
  )
  return (dto.windows ?? []).map((w) => ({
    startTime: w.start_time,
    endTime: w.end_time,
    startLocal: w.start_local,
    endLocal: w.end_local,
    ...('timezone' in w && typeof w.timezone === 'string' ? { timezone: w.timezone } : {}),
  }))
}
