import { reactive, readonly } from 'vue'
import { useQueryClient } from '@tanstack/vue-query'

import { HttpError } from '@/services/http'
import { fetchRideWindows, importFootprintPhotos } from '../services/footprintPhotos'
import type { FootprintPhotoMeta } from '../types'
import {
  hashFile,
  IMPORT_BATCH_BYTES,
  IMPORT_BATCH_SIZE,
  isAcceptedPhoto,
  isInImportRange,
  isTakenDuringRide,
  preparePhoto,
  readPhotoExif,
  type ImportRange,
} from '../utils/photoImport'

export type PhotoImportPhase = 'idle' | 'running' | 'done' | 'cancelled' | 'error'

/** Live counters of an import run, for the progress UI. */
export interface PhotoImportState {
  phase: PhotoImportPhase
  /** Photos picked (supported formats only). */
  total: number
  /** Photos checked so far, whatever the outcome. */
  processed: number
  imported: number
  /** Already imported (same file or a copy of the same shot), or picked twice. */
  duplicates: number
  /** Taken outside every ride. */
  outsideRide: number
  /** Taken outside the chosen date range. */
  outOfRange: number
  /** No capture time in the file. */
  noTime: number
  /** No GPS position in the file. */
  noLocation: number
  /** Picked files that are not photos the import reads. */
  unsupported: number
  /** Could not be decoded or were rejected by the server. */
  failed: number
}

const MAX_RETRIES = 3

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function initialState(): PhotoImportState {
  return {
    phase: 'idle',
    total: 0,
    processed: 0,
    imported: 0,
    duplicates: 0,
    outsideRide: 0,
    outOfRange: 0,
    noTime: 0,
    noLocation: 0,
    unsupported: 0,
    failed: 0,
  }
}

/** Server rejection reasons, mapped onto the counters. */
const REASON_COUNTER: Record<string, keyof PhotoImportState> = {
  no_location: 'noLocation',
  no_time: 'noTime',
  outside_ride: 'outsideRide',
}

/**
 * Imports the photos taken during the user's rides: for each picked photo the
 * EXIF capture time and position are read; photos outside the chosen range,
 * outside every ride or without a position are skipped before anything is
 * uploaded. The rest are resized and uploaded in batches while the next batch
 * is being prepared. The server applies the same rules again and drops
 * duplicates; rate-limited batches wait as it asks and retry.
 */
export function usePhotoImport() {
  const queryClient = useQueryClient()
  const state = reactive<PhotoImportState>(initialState())
  let cancelled = false

  function bump(key: keyof PhotoImportState, by = 1): void {
    ;(state[key] as number) += by
  }

  async function upload(files: File[], metas: FootprintPhotoMeta[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await importFootprintPhotos(files, metas)
        state.imported += result.imported
        state.duplicates += result.duplicates
        for (const failure of result.failed) bump(REASON_COUNTER[failure.reason] ?? 'failed')
        return
      } catch (err) {
        if (err instanceof HttpError && err.status === 429 && attempt < MAX_RETRIES && !cancelled) {
          await sleep((err.retryAfterSeconds ?? 15) * 1000)
          continue
        }
        state.failed += files.length
        return
      }
    }
  }

  /** Imports the picked photos taken during a ride within `range`. */
  async function run(picked: readonly File[], range: ImportRange): Promise<void> {
    Object.assign(state, initialState())
    cancelled = false
    const photos = picked.filter(isAcceptedPhoto)
    state.unsupported = picked.length - photos.length
    state.total = photos.length
    state.phase = 'running'

    let files: File[] = []
    let metas: FootprintPhotoMeta[] = []
    let bytes = 0
    let inFlight: Promise<void> = Promise.resolve()
    const seenHashes = new Set<string>()

    const flush = async () => {
      if (files.length === 0) return
      const batch = { files, metas }
      files = []
      metas = []
      bytes = 0
      // One upload at a time, overlapping with preparing the next batch.
      await inFlight
      inFlight = upload(batch.files, batch.metas)
    }

    try {
      const windows = await fetchRideWindows(range)
      for (const file of photos) {
        if (cancelled) break
        try {
          const exif = await readPhotoExif(file)
          if (!exif.takenLocal) {
            state.noTime += 1
          } else if (!isInImportRange(exif.takenLocal, range)) {
            state.outOfRange += 1
          } else if (!isTakenDuringRide(exif.takenLocal, exif.offset, windows)) {
            state.outsideRide += 1
          } else if (exif.latitude === null || exif.longitude === null) {
            state.noLocation += 1
          } else {
            const sourceHash = await hashFile(file)
            // The same file picked twice (e.g. a folder and a photo inside it).
            if (seenHashes.has(sourceHash)) {
              state.duplicates += 1
              continue
            }
            seenHashes.add(sourceHash)
            const prepared = await preparePhoto(file)
            files.push(prepared)
            metas.push({
              latitude: exif.latitude,
              longitude: exif.longitude,
              takenLocal: exif.takenLocal,
              offset: exif.offset,
              sourceHash,
            })
            bytes += prepared.size
            if (files.length >= IMPORT_BATCH_SIZE || bytes >= IMPORT_BATCH_BYTES) await flush()
          }
        } catch {
          state.failed += 1
        } finally {
          state.processed += 1
        }
      }
      if (!cancelled) await flush()
      await inFlight
      state.phase = cancelled ? 'cancelled' : 'done'
    } catch {
      state.phase = 'error'
    } finally {
      // Every date window of the photo layer: new photos may fall in any of them.
      await queryClient.invalidateQueries({ queryKey: ['activities', 'heatmap', 'photos'] })
    }
  }

  /** Stops after the photo being read; batches already sent still complete. */
  function cancel(): void {
    cancelled = true
  }

  function reset(): void {
    Object.assign(state, initialState())
  }

  return { state: readonly(state), run, cancel, reset }
}
