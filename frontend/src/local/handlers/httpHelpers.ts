/**
 * Shared HTTP response builders, RFC 9457 problem documents, `ETag` / `If-Match`
 * optimistic concurrency helpers, and blob-URL cache for local media rendering.
 */

import type { ProfileImportStatus } from '@/features/profile/types'
import type { ActivityIngestionJob } from '@/features/upload/types'
import { readBlobBuffer } from '@/lib/blob'

import { toLocalDateString } from '../compute/metrics'
import { uint8ToBase64 } from '../db/crypto'
import type { LocalDatabase } from '../db/database'

export interface LocalJobRecord {
  id: string
  kind:
    | 'activity_upload'
    | 'activity_bulk_import'
    | 'activity_refresh'
    | 'activities_bulk_edit'
    | 'gear_deletion'
    | 'profile_export'
    | 'profile_import'
  status: 'pending' | 'running' | 'succeeded' | 'failed'
  created_at: string
  updated_at?: string
  finished_at: string | null
  error_code?: string | null
  filename?: string | null
  import_source?: string | null
  files_total?: number | null
  files_done?: number | null
  files_failed?: number | null
  import_receipt?: ActivityIngestionJob['import_receipt']
  activity_ids?: string[]
  gear_id?: string
  updated_count?: number
  size_bytes?: number | null
  imported?: ProfileImportStatus['imported']
}

export interface LocalEngineContext {
  db: LocalDatabase
  jobs: Map<string, LocalJobRecord>
  mediaUrls: Map<string, string>
  readonly writeLocked?: true
}

const pendingMediaUrls = new WeakMap<LocalEngineContext, Map<string, Promise<string>>>()

function pendingMediaFor(ctx: LocalEngineContext): Map<string, Promise<string>> {
  let pending = pendingMediaUrls.get(ctx)
  if (!pending) {
    pending = new Map()
    pendingMediaUrls.set(ctx, pending)
  }
  return pending
}

/** Pass a scoped context to nested writes without marking unrelated requests as lock holders. */
export function withLocalWrite<T>(
  ctx: LocalEngineContext,
  fn: (locked: LocalEngineContext) => Promise<T>,
): Promise<T> {
  if (ctx.writeLocked) return fn(ctx)
  return ctx.db.withWriteLock(() => {
    const locked: LocalEngineContext = { ...ctx, writeLocked: true }
    // Reads and writes share both the completed URL cache and its in-flight reads.
    pendingMediaUrls.set(locked, pendingMediaFor(ctx))
    return fn(locked)
  })
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extraHeaders,
  }
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers })
}

export function versionedJsonResponse(body: unknown, version: number, status = 200): Response {
  return jsonResponse(body, status, { ETag: `"${version}"` })
}

export function problemResponse(
  status: number,
  problemSlug: string,
  detail: string,
  extra: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({
      type: `urn:velotrace:error:${problemSlug}`,
      title: detail,
      status,
      detail,
      ...extra,
    }),
    {
      status,
      headers: { 'Content-Type': 'application/problem+json' },
    },
  )
}

export function preconditionFailedResponse(): Response {
  return problemResponse(
    412,
    'precondition-failed',
    'Resource has been modified; reload and try again',
  )
}

/** Requires an If-Match header with a matching strong tag and rejects wildcard writes. */
export function checkIfMatch(headers: Headers, currentVersion: number): Response | null {
  const raw = headers.get('if-match')
  if (raw === null) return problemResponse(428, 'precondition-required', 'If-Match is required')
  const tags = raw.split(',').map((tag) => tag.trim().replace(/^"(.*)"$/, '$1'))
  if (tags.includes('*')) {
    return problemResponse(400, 'invalid-input', 'Wildcard If-Match is not allowed')
  }
  return tags.includes(String(currentVersion)) ? null : preconditionFailedResponse()
}

/** Parses a JSON request body safely, returning `null` on empty body. */
export async function readJsonBody<T extends Record<string, unknown>>(
  request: Request,
): Promise<T | null> {
  const text = await request.text()
  if (!text.trim()) return null
  return JSON.parse(text) as T
}

const ATTACHED_FORM_DATA = new WeakMap<Request, FormData>()

function isFormDataLike(value: unknown): value is FormData {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as FormData).get === 'function' &&
    typeof (value as FormData).entries === 'function'
  )
}

/**
 * Builds a `Request` while preserving `FormData` bodies directly across JS realms
 * (avoiding redundant multipart encode/decode in WebViews and jsdom/undici mismatches in tests).
 */
export function buildLocalRequest(input: RequestInfo | URL, init?: RequestInit): Request {
  if (init?.body && isFormDataLike(init.body)) {
    const rest: RequestInit = { ...init }
    delete rest.body
    const req = input instanceof Request ? new Request(input, rest) : new Request(input, rest)
    ATTACHED_FORM_DATA.set(req, init.body)
    return req
  }
  return input instanceof Request ? new Request(input, init) : new Request(input, init)
}

/** Reads `FormData` attached via {@link buildLocalRequest} or parses a multipart `Request`. */
export async function readFormData(request: Request): Promise<FormData> {
  const attached = ATTACHED_FORM_DATA.get(request)
  if (attached) return attached
  return request.formData()
}

export interface UploadedFileLike {
  readonly name: string
  readonly type: string
  readonly blob?: Blob
  arrayBuffer(): Promise<ArrayBuffer>
}

/**
 * Cross-realm check for a multipart `File`/`Blob` entry returned by `readFormData()`.
 * Handles browser `File`, Node undici `File`, and jsdom `File` (which relies on `FileReader`).
 */
export function asUploadedFile(value: unknown): UploadedFileLike | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as {
    name?: unknown
    type?: unknown
    size?: unknown
    slice?: unknown
    arrayBuffer?: unknown
  }
  const hasArrayBuffer = typeof candidate.arrayBuffer === 'function'
  const isBlobLike = typeof candidate.size === 'number' && typeof FileReader !== 'undefined'
  if (!hasArrayBuffer && !isBlobLike) return null
  return {
    name: typeof candidate.name === 'string' && candidate.name ? candidate.name : 'upload.bin',
    type: typeof candidate.type === 'string' ? candidate.type : 'application/octet-stream',
    blob:
      typeof candidate.size === 'number' && typeof candidate.slice === 'function'
        ? (value as Blob)
        : undefined,
    arrayBuffer: () => readBlobBuffer(value as Blob),
  }
}

const MAX_MEDIA_URL_CACHE_ENTRIES = 200

function revokeBlobUrl(url: string | undefined): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url)
  }
}

/** Evicts a cached media blob URL and revokes it to release browser/WebView memory. */
export function revokeLocalMediaUrl(
  ctx: LocalEngineContext,
  relPath: string | null | undefined,
): void {
  if (!relPath) return
  const existing = ctx.mediaUrls.get(relPath)
  if (existing) {
    revokeBlobUrl(existing)
    ctx.mediaUrls.delete(relPath)
  }
}

/**
 * Deletes a sandboxed `media/*` file when no remaining DB row references it, and revokes any cached
 * `blob:` URL pointing to it.
 */
export async function cleanupUnreferencedMediaFile(
  ctx: LocalEngineContext,
  relPath: string | null | undefined,
): Promise<void> {
  if (!relPath) return
  const [actMedia, footprint, profile] = await Promise.all([
    ctx.db.queryOne<{ id: string }>('SELECT id FROM activity_media WHERE file_path = ?', [relPath]),
    ctx.db.queryOne<{ id: string }>('SELECT id FROM footprint_photos WHERE file_path = ?', [
      relPath,
    ]),
    ctx.db.queryOne<{ id: string }>('SELECT id FROM user_profile WHERE photo_path = ?', [relPath]),
  ])
  if (actMedia || footprint || profile) {
    return
  }
  revokeLocalMediaUrl(ctx, relPath)
  await ctx.db.deleteMediaFile(relPath).catch(() => {})
}

/** Deletes a content-addressed `raw/<hash>.<ext>` file when no activity row references it. */
export async function cleanupUnreferencedRawFile(
  ctx: LocalEngineContext,
  hash: string | null | undefined,
  ext: string | null | undefined,
): Promise<void> {
  if (!hash || !ext) return
  const remaining = await ctx.db.queryOne<{ id: string }>(
    'SELECT id FROM activities WHERE raw_file_hash = ? AND raw_file_ext = ?',
    [hash, ext],
  )
  if (remaining) return
  await ctx.db.deleteRawFile(hash, ext).catch(() => {})
}

/**
 * Produces a displayable URL (`blob:` in browsers/WebViews, `data:` fallback in tests)
 * for a sandboxed media file so `<img :src>` loads cleanly without hitting a network server.
 * Maintains a bounded LRU cache so long sessions do not leak object URLs.
 */
export async function resolveLocalMediaUrl(
  ctx: LocalEngineContext,
  relPath: string,
  mimeType: string,
): Promise<string> {
  const cached = ctx.mediaUrls.get(relPath)
  if (cached) {
    // Refresh recency in insertion-ordered Map.
    ctx.mediaUrls.delete(relPath)
    ctx.mediaUrls.set(relPath, cached)
    return cached
  }
  const pending = pendingMediaFor(ctx)
  const existing = pending.get(relPath)
  if (existing) return existing
  const resolution = loadLocalMediaUrl(ctx, relPath, mimeType).finally(() =>
    pending.delete(relPath),
  )
  pending.set(relPath, resolution)
  return resolution
}

async function loadLocalMediaUrl(
  ctx: LocalEngineContext,
  relPath: string,
  mimeType: string,
): Promise<string> {
  const bytes = await ctx.db.readMediaFile(relPath)
  if (!bytes) return ''
  let url: string
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    url = URL.createObjectURL(new Blob([copy], { type: mimeType }))
  } else {
    url = `data:${mimeType};base64,${uint8ToBase64(bytes)}`
  }
  while (ctx.mediaUrls.size >= MAX_MEDIA_URL_CACHE_ENTRIES) {
    const oldestKey = ctx.mediaUrls.keys().next().value
    if (oldestKey === undefined) break
    revokeBlobUrl(ctx.mediaUrls.get(oldestKey))
    ctx.mediaUrls.delete(oldestKey)
  }
  ctx.mediaUrls.set(relPath, url)
  return url
}

export function buildPage<T>(
  items: T[],
  pageNumber: number,
  numRecords: number,
): {
  items: T[]
  total: number
  page: number
  page_size: number
  next: number | null
  previous: number | null
} {
  const safePage = Math.max(1, pageNumber)
  const safeSize = Math.max(1, Math.min(200, numRecords))
  const start = (safePage - 1) * safeSize
  const slice = items.slice(start, start + safeSize)
  const hasNext = start + safeSize < items.length
  return {
    items: slice,
    total: items.length,
    page: safePage,
    page_size: safeSize,
    next: hasNext ? safePage + 1 : null,
    previous: safePage > 1 ? safePage - 1 : null,
  }
}

export function parseIntParam(params: URLSearchParams, key: string, fallback: number): number {
  const raw = params.get(key)
  if (!raw) return fallback
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) ? n : fallback
}

export function weekDayIndex(firstDayOfWeek: string): number {
  switch (firstDayOfWeek) {
    case 'tuesday':
      return 1
    case 'wednesday':
      return 2
    case 'thursday':
      return 3
    case 'friday':
      return 4
    case 'sunday':
      return 6
    case 'saturday':
      return 5
    case 'monday':
    default:
      return 0
  }
}

/** Returns ISO `YYYY-MM-DD` start of the week containing `isoDate` (Mon=0..Sun=6). */
export function startOfWeekIso(isoDate: string, firstDayOfWeek: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`)
  const mondayBased = (d.getUTCDay() + 6) % 7
  const firstIdx = weekDayIndex(firstDayOfWeek)
  const diff = (mondayBased - firstIdx + 7) % 7
  d.setUTCDate(d.getUTCDate() - diff)
  return d.toISOString().slice(0, 10)
}

export function addDaysIsoDate(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function todayLocalDate(timezone: string): string {
  return toLocalDateString(new Date().toISOString(), timezone)
}
