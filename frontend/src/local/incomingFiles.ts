/**
 * Connects native iOS/Android "Open with VeloTrace" / Share incoming activity files and
 * `.zip` bulk exports (`IncomingFile` Capacitor plugin) to the on-device SQLite ingestion engine.
 */

import {
  receiptFailures,
  type ImportReport,
  type ImportFile,
} from '@/features/upload/services/importFiles'
import i18n from '@/i18n'
import {
  recordProfileImport,
  stageIncomingProfileBackup,
} from '@/features/profile/composables/useDataTransfer'
import type { ProfileImportStatus } from '@/features/profile/types'
import { readBlobBytes, transferableBytes } from '@/lib/blob'
import { queryClient } from '@/plugins/vueQuery'
import { queryKeys } from '@/services/queryKeys'

import { base64ToUint8 } from './db/crypto'
import { BulkImportError } from './handlers/bulkImport'
import { ActivityParseError } from './parsers/activityParsers'
import { profileFormat } from './handlers/profileBackup'
import { getLocalEngine, getNativeFetch } from './install'
import {
  isZipBlob,
  isZipBytes,
  openZipArchive,
  openZipBlob,
  ZipFormatError,
} from './parsers/zipReader'
import type { LocalApiEngine } from './router'

export interface NativeIncomingFilePayload {
  id: string
  name: string
  mimeType: string
  size: number
  /** Inline base64 content (used for small single-activity files). */
  dataBase64?: string
  /** Absolute app-sandbox path for zero-base64 binary reading via `Capacitor.convertFileSrc`. */
  nativePath?: string
}

interface PluginListenerHandle {
  remove(): Promise<void>
}

/** A file the device refused to stage: over the 500 MiB limit, or not an activity file or archive. */
export interface NativeRejectedFile {
  name: string
  reason: 'tooLarge' | 'unsupported'
}

export interface NativeIncomingFilePlugin {
  /** `rejected` lists each refused file once; the native side clears it when it answers. */
  getPending(): Promise<{ files: NativeIncomingFilePayload[]; rejected?: NativeRejectedFile[] }>
  deletePending(options: { id: string }): Promise<{ deleted: boolean }>
  addListener(
    eventName: 'incomingFilesAvailable',
    listener: (event: { count: number }) => void,
  ): Promise<PluginListenerHandle>
}

export interface IncomingFileRouter {
  push(to: { name: string; params?: { id: string }; query?: { tab: 'privacy' } }): Promise<unknown>
}

export interface IncomingCrashStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface InstallIncomingFileOptions {
  router: IncomingFileRouter
  engine?: LocalApiEngine
  plugin?: NativeIncomingFilePlugin
  fetchBinary?: typeof fetch
  convertFileSrc?: (nativePath: string) => string
  crashStorage?: IncomingCrashStorage | null
  onReport?: (report: ImportReport) => void
  confirmProfileRestore?: (filename: string) => boolean | Promise<boolean>
  onProfileImport?: (job: ProfileImportStatus) => void
  onError?: (error: unknown, filename: string) => void
}

const IN_FLIGHT_STORAGE_KEY = 'velotrace_incoming_in_flight_id'

function resolveCrashStorage(
  override: IncomingCrashStorage | null | undefined,
): IncomingCrashStorage | null {
  if (override !== undefined) return override
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
  } catch {
    return null
  }
}

function readCrashMarker(storage: IncomingCrashStorage | null): string | null {
  if (!storage) return null
  try {
    return storage.getItem(IN_FLIGHT_STORAGE_KEY)
  } catch {
    return null
  }
}

function writeCrashMarker(storage: IncomingCrashStorage | null, id: string): void {
  if (!storage) return
  try {
    storage.setItem(IN_FLIGHT_STORAGE_KEY, id)
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function clearCrashMarker(storage: IncomingCrashStorage | null): void {
  if (!storage) return
  try {
    storage.removeItem(IN_FLIGHT_STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

interface CapacitorBridgeGlobal {
  Capacitor?: {
    Plugins?: { IncomingFile?: NativeIncomingFilePlugin }
    convertFileSrc?: (filePath: string) => string
  }
}

function getNativeIncomingFilePlugin(): NativeIncomingFilePlugin | null {
  return (globalThis as CapacitorBridgeGlobal).Capacitor?.Plugins?.IncomingFile ?? null
}

function defaultConvertFileSrc(nativePath: string): string {
  const cap = (globalThis as CapacitorBridgeGlobal).Capacitor
  if (cap && typeof cap.convertFileSrc === 'function') {
    return cap.convertFileSrc(nativePath)
  }
  return nativePath
}

async function readIncomingFile(
  item: NativeIncomingFilePayload,
  fetchBinary: typeof fetch,
  convertFileSrc: (nativePath: string) => string,
): Promise<Uint8Array | Blob> {
  if (item.nativePath) {
    const srcUrl = convertFileSrc(item.nativePath)
    const response = await fetchBinary(srcUrl)
    if (!response.ok) {
      throw new Error(`Failed to read staged native file (${response.status})`)
    }
    return response.blob()
  }
  if (item.dataBase64) {
    return base64ToUint8(item.dataBase64)
  }
  throw new Error('Incoming file payload has neither nativePath nor dataBase64')
}

function isZipFilename(name: string): boolean {
  return name.trim().toLowerCase().endsWith('.zip')
}

/**
 * Starts listening for OS-delivered `.fit`/`.gpx`/`.tcx`/`.gz`/`.zip` files (both cold-start
 * launch queue and warm-resume events), imports them into local SQLite, refreshes UI
 * caches, displays a toast, and opens the imported activity or import summary screen.
 */
export function installIncomingFileListener(
  options: InstallIncomingFileOptions,
): { drainNow: () => Promise<void>; dispose: () => void } | null {
  const plugin = options.plugin ?? getNativeIncomingFilePlugin()
  if (!plugin) return null

  const fetchBinary = options.fetchBinary ?? getNativeFetch()
  const convertFileSrc = options.convertFileSrc ?? defaultConvertFileSrc
  const crashStorage = resolveCrashStorage(options.crashStorage)

  let disposed = false
  let inFlight: Promise<void> | null = null
  let rerunRequested = false
  let checkedCrashMarker = false

  async function drainPending(): Promise<void> {
    if (disposed) return
    const engine = options.engine ?? getLocalEngine()
    if (!engine) return

    const { files, rejected = [] } = await plugin!.getPending()
    const { t } = i18n.global
    const report: ImportReport = { created: 0, duplicates: 0, issues: [] }
    for (const item of rejected) {
      report.issues.push({
        name: item.name,
        reason: t(
          item.reason === 'tooLarge'
            ? 'settings.import.incomingTooLarge'
            : 'home.upload.failed.unsupported_format',
        ),
        count: 1,
      })
    }
    if (!files.length && !checkedCrashMarker) clearCrashMarker(crashStorage)
    const crashedId = checkedCrashMarker ? null : readCrashMarker(crashStorage)
    checkedCrashMarker = true

    let activityId: string | null = null
    let showProfile = false
    let hasArchive = false

    for (const item of files) {
      if (disposed) break

      // If the previous process crashed (e.g. OOM) while importing this exact pending id,
      // remove it immediately so the app cannot enter a permanent launch crash loop.
      if (crashedId && item.id === crashedId) {
        clearCrashMarker(crashStorage)
        await plugin!.deletePending({ id: item.id }).catch(() => {})
        options.onError?.(
          new Error('Incoming file import previously crashed and was aborted to prevent a loop'),
          item.name,
        )
        continue
      }

      let retry: ImportFile | undefined
      writeCrashMarker(crashStorage, item.id)
      try {
        const source = await readIncomingFile(item, fetchBinary, convertFileSrc)
        if (
          isZipFilename(item.name) ||
          (ArrayBuffer.isView(source) ? isZipBytes(source) : await isZipBlob(source))
        ) {
          const archive = ArrayBuffer.isView(source)
            ? openZipArchive(source)
            : await openZipBlob(source)
          if (profileFormat(archive)) {
            if (!options.confirmProfileRestore) {
              // Keep the fetched contents independent of the native path deleted below.
              const content = ArrayBuffer.isView(source) ? transferableBytes(source) : source
              stageIncomingProfileBackup(
                new File([content], item.name, { type: 'application/zip' }),
              )
              showProfile = true
            } else if (await options.confirmProfileRestore(item.name)) {
              const job = await engine.importProfileBackup(source, item.name)
              recordProfileImport(queryClient, job)
              showProfile = true
              options.onProfileImport?.(job)
            }
          } else {
            const archiveResult = await engine.ingestArchive(source, item.name, 'auto')
            hasArchive = true
            report.created += archiveResult.createdCount
            report.duplicates += archiveResult.duplicateCount
            report.gears = (report.gears ?? 0) + archiveResult.gearsCreated
            report.issues.push(
              ...receiptFailures(archiveResult.job, item.name, {
                archive,
                source: archiveResult.source,
              }),
            )
          }
        } else {
          // Inline bytes can be transferred to a worker. Re-decode them only on explicit retry.
          retry = {
            name: item.name,
            read: async () =>
              new File(
                [
                  ArrayBuffer.isView(source)
                    ? transferableBytes(base64ToUint8(item.dataBase64!))
                    : source,
                ],
                item.name,
              ),
          }
          const bytes = ArrayBuffer.isView(source) ? source : await readBlobBytes(source)
          const result = await engine.ingestFile(bytes, item.name, { transferBytes: true })
          report.created += result.activityIds.length
          report.duplicates += result.duplicateIds.length
          activityId = result.activityIds[0] ?? result.duplicateIds[0] ?? null
        }
      } catch (error) {
        const reason =
          error instanceof ActivityParseError
            ? t(`home.upload.failed.${error.code}`)
            : (error instanceof ZipFormatError && error.code === 'too_large') ||
                (error instanceof BulkImportError && error.status === 413)
              ? t('home.upload.tooLarge')
              : error instanceof ZipFormatError || error instanceof BulkImportError
                ? t('home.upload.failed.invalid_file')
                : t('home.upload.error')
        report.issues.push({ name: item.name, reason, count: 1, retry })
      } finally {
        await plugin!.deletePending({ id: item.id }).catch(() => {})
        clearCrashMarker(crashStorage)
      }
    }

    if (hasArchive || activityId) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.activities.all() }),
        hasArchive && queryClient.invalidateQueries({ queryKey: queryKeys.gears.all() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.goals.results() }),
      ])
    }
    const showResults = hasArchive || activityId !== null || report.issues.length > 0
    if (showResults) options.onReport?.(report)
    if (showProfile) {
      await options.router.push({ name: 'settings-profile', query: { tab: 'privacy' } })
    } else if (
      activityId &&
      !report.issues.length &&
      !hasArchive &&
      report.created + report.duplicates === 1
    ) {
      await options.router.push({ name: 'activity', params: { id: activityId } })
    } else if (showResults) {
      await options.router.push({ name: 'home' })
    }
  }

  function scheduleDrain(): Promise<void> {
    if (inFlight) {
      rerunRequested = true
      return inFlight
    }
    inFlight = (async () => {
      try {
        do {
          rerunRequested = false
          await drainPending()
        } while (rerunRequested && !disposed)
      } catch (error) {
        options.onError?.(error, '')
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  const listenerPromise = plugin.addListener('incomingFilesAvailable', () => {
    void scheduleDrain()
  })

  // Process any file queued during cold start before JS mounted.
  void scheduleDrain()

  return {
    drainNow: () => scheduleDrain(),
    dispose: () => {
      disposed = true
      void listenerPromise.then((handle) => handle.remove()).catch(() => {})
    },
  }
}
