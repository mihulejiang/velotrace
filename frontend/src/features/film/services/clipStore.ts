/**
 * The film's picked clips kept in this browser (IndexedDB), per activity, so they survive a reload.
 * The files stay on this device; nothing is uploaded.
 */
import type { HighlightClip } from '../utils/filmClips'
import { clipSourceId } from '../utils/filmClipMedia'

const DB_NAME = 'velotrace-film'
const DB_VERSION = 1
const STORE = 'clips'
const BY_ACTIVITY = 'activityId'

/** One picked clip as kept for an activity. */
export interface StoredClip {
  /** The video file. */
  file: File
  /** Its VeloCut highlight entry, or `null` for an ordinary clip. */
  highlight: HighlightClip | null
}

/** The record IndexedDB holds per clip; `key` is `<activityId>/<file name>`. */
interface ClipRecord {
  key: string
  activityId: string
  name: string
  file: Blob
  lastModified: number
  highlight: HighlightClip | null
}

let opening: Promise<IDBDatabase> | null = null

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'))
  })
}

function openDb(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new DOMException('IndexedDB is not available', 'NotSupportedError'))
        return
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: 'key' })
        store.createIndex(BY_ACTIVITY, 'activityId')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    }).catch((error: unknown) => {
      opening = null
      throw error
    })
  }
  return opening
}

/**
 * The clip a record holds, as a `File` again.
 *
 * @param record - The stored record.
 * @returns The clip.
 */
function fromRecord(record: ClipRecord): StoredClip {
  const file =
    record.file instanceof File && record.file.name === record.name
      ? record.file
      : new File([record.file], record.name, {
          type: record.file.type,
          lastModified: record.lastModified,
        })
  return { file, highlight: record.highlight }
}

/**
 * Keeps clips for an activity, replacing a kept clip of the same file name.
 *
 * @param activityId - The activity the film is of.
 * @param clips - The clips to keep.
 * @returns Resolves once stored.
 * @throws DOMException `QuotaExceededError` when the browser has no room, or when IndexedDB is
 *   unavailable.
 */
export async function saveClips(activityId: string, clips: readonly StoredClip[]): Promise<void> {
  if (clips.length === 0) return
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  for (const { file, highlight } of clips) {
    // Clean up any legacy filename-only key from prior builds so re-saving does not duplicate clips.
    store.delete(`${activityId}/${file.name}`)
    const record: ClipRecord = {
      key: `${activityId}/${clipSourceId(file)}`,
      activityId,
      name: file.name,
      file,
      lastModified: file.lastModified,
      highlight,
    }
    store.put(record)
  }
  await done(tx)
}

/**
 * The clips kept for an activity.
 *
 * @param activityId - The activity the film is of.
 * @returns The clips, in file-name order.
 * @throws DOMException when IndexedDB is unavailable.
 */
export async function loadClips(activityId: string): Promise<StoredClip[]> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readonly')
  const records = await request(
    tx.objectStore(STORE).index(BY_ACTIVITY).getAll(activityId) as IDBRequest<ClipRecord[]>,
  )
  return records.sort((a, b) => a.name.localeCompare(b.name)).map(fromRecord)
}

/**
 * Forgets every clip kept for an activity.
 *
 * @param activityId - The activity the film is of.
 * @returns Resolves once removed.
 * @throws DOMException when IndexedDB is unavailable.
 */
export async function deleteClips(activityId: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  const keys = await request(store.index(BY_ACTIVITY).getAllKeys(activityId))
  for (const key of keys) store.delete(key)
  await done(tx)
}
