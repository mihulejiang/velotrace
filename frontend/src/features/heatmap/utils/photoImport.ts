/**
 * Client side of the geotagged photo import: read each photo's position and
 * capture time from its EXIF, keep only photos taken during one of the user's
 * rides (inside the chosen date range, with a position), and turn those into a
 * resized JPEG the server accepts. Works the same for a phone's
 * photo library and a desktop folder; iPhone HEIC files are decoded natively
 * where the browser can (Safari) and through a WebAssembly decoder elsewhere.
 */

import { parseTimestampMs, resolveRideWallTime } from '@/local/compute/metrics'

/** Photos per upload request; matches the server's per-request cap. */
export const IMPORT_BATCH_SIZE = 20
/** Upload a batch early once its prepared photos reach this many bytes. */
export const IMPORT_BATCH_BYTES = 40 * 1024 * 1024
/** Longest edge of the uploaded photo, in pixels (the server stores at most this). */
export const IMPORT_MAX_EDGE = 2048

const PHOTO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif'] as const

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot).toLowerCase() : ''
}

/** Whether a picked file is a photo format the import can read. */
export function isAcceptedPhoto(file: Pick<File, 'name' | 'type'>): boolean {
  if ((PHOTO_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) return true
  return /^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)
}

/** Whether a file is an iPhone HEIC/HEIF photo. */
export function isHeicFile(file: Pick<File, 'name' | 'type'>): boolean {
  return /^image\/hei[cf]/i.test(file.type) || ['.heic', '.heif'].includes(extensionOf(file.name))
}

/**
 * Converts an EXIF date (`2026:11:23 14:21:05`) to an ISO wall-clock string
 * (`2026-11-23T14:21:05`), or `null` when it is missing or malformed.
 */
export function exifDateToIso(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  if (y === '0000' || mo === '00' || d === '00') return null
  return `${y}-${mo}-${d}T${h}:${mi}:${s}`
}

/** Normalizes an EXIF `OffsetTimeOriginal` (`+08:00`), or `null` when unusable. */
export function normalizeOffset(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(value.trim())
  return m ? `${m[1]}${m[2]}:${m[3]}` : null
}

/**
 * Whether a decoded GPS position is real. A phone that redacts location (the
 * Android photo picker, iOS without "Location" in the picker options) leaves a
 * zeroed or unreadable block, which decodes to NaN or 0/0.
 */
export function isValidPosition(lat: unknown, lon: unknown): lat is number {
  if (typeof lat !== 'number' || typeof lon !== 'number') return false
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false
  return !(lat === 0 && lon === 0)
}

/** What the import reads from a photo's EXIF: position (if usable) and capture time. */
export interface PhotoExif {
  latitude: number | null
  longitude: number | null
  /** Camera wall-clock capture time, ISO without offset. */
  takenLocal: string | null
  offset: string | null
}

/**
 * Reads a photo's GPS position and capture time. A field the photo does not
 * carry (or carries redacted) is `null`; such photos are not imported.
 */
export async function readPhotoExif(file: File): Promise<PhotoExif> {
  const { default: exifr } = await import('exifr')
  let gps: { latitude?: number; longitude?: number } | undefined
  try {
    gps = await exifr.gps(file)
  } catch {
    gps = undefined
  }
  let tags: Record<string, unknown> | undefined
  try {
    // Raw strings: a revived Date would silently apply this browser's time zone to the camera's wall clock.
    tags = await exifr.parse(file, {
      pick: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTime'],
      reviveValues: false,
    })
  } catch {
    tags = undefined
  }
  const positioned = isValidPosition(gps?.latitude, gps?.longitude)
  return {
    latitude: positioned ? (gps!.latitude as number) : null,
    longitude: positioned ? (gps!.longitude as number) : null,
    takenLocal: exifDateToIso(tags?.DateTimeOriginal ?? tags?.CreateDate),
    offset: normalizeOffset(tags?.OffsetTimeOriginal ?? tags?.OffsetTime),
  }
}

/** 32-bit FNV-1a over bytes with a seed, as 8 hex digits. */
function fnv1a(bytes: Uint8Array, seed: number): string {
  let hash = 0x811c9dc5 ^ seed
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * A 64-hex fingerprint for when Web Crypto is unavailable (a phone opening the
 * app over plain http on the LAN is not a secure context). Dedup only, not security.
 */
export function fallbackFingerprint(bytes: Uint8Array, size: number): string {
  let out = ''
  for (let seed = 0; seed < 8; seed++) out += fnv1a(bytes, seed * 0x9e3779b1 + size)
  return out
}

/** SHA-256 of the original file (hex), so re-importing the same photo is a no-op. */
export async function hashFile(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  }
  return fallbackFingerprint(bytes, file.size)
}

async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch (err) {
    // Chrome, Edge and Firefox cannot decode HEIC: load the decoder only when one is needed.
    if (!isHeicFile(file)) throw err
    const { heicTo } = await import('heic-to/csp')
    return heicTo({ blob: file, type: 'bitmap' })
  }
}

/** Fit `width × height` inside a square of `maxEdge`, never upscaling. */
export function fitWithin(width: number, height: number, maxEdge: number): [number, number] {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))]
}

/**
 * Decodes a photo (HEIC included) and re-encodes it as a JPEG of at most
 * {@link IMPORT_MAX_EDGE} pixels, upright. The result carries no metadata.
 */
export async function preparePhoto(file: File): Promise<File> {
  const bitmap = await decode(file)
  try {
    const [width, height] = fitWithin(bitmap.width, bitmap.height, IMPORT_MAX_EDGE)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D is unavailable')
    ctx.drawImage(bitmap, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.86),
    )
    if (!blob) throw new Error('The photo could not be encoded')
    const base = file.name.replace(/\.[^.]+$/, '') || 'photo'
    return new File([blob], `${base}.jpg`, { type: 'image/jpeg' })
  } finally {
    bitmap.close()
  }
}

/** How far back the import looks for photos. */
export type ImportRangePreset = '1m' | '3m' | '6m' | 'year' | 'all' | 'custom'

export interface ImportRange {
  /** Inclusive `YYYY-MM-DD`, or `null` for no lower bound. */
  startDate: string | null
  /** Inclusive `YYYY-MM-DD`, or `null` for no upper bound. */
  endDate: string | null
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** `today` minus `months` calendar months, clamped to the month's last day. */
function monthsBefore(today: string, months: number): string {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  const index = y * 12 + (m - 1) - months
  const year = Math.floor(index / 12)
  const month = (index % 12) + 1
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${year}-${pad(month)}-${pad(Math.min(d, lastDay))}`
}

/** Resolves an import range preset to inclusive local dates. */
export function resolveImportRange(
  preset: ImportRangePreset,
  customStart: string,
  customEnd: string,
  today: string,
): ImportRange {
  switch (preset) {
    case '1m':
      return { startDate: monthsBefore(today, 1), endDate: today }
    case '3m':
      return { startDate: monthsBefore(today, 3), endDate: today }
    case '6m':
      return { startDate: monthsBefore(today, 6), endDate: today }
    case 'year':
      return { startDate: `${today.slice(0, 4)}-01-01`, endDate: today }
    case 'custom':
      return { startDate: customStart || null, endDate: customEnd || null }
    case 'all':
      return { startDate: null, endDate: null }
  }
}

/** Whether a wall-clock capture time (`YYYY-MM-DDTHH:MM:SS`) falls on a day inside the range. */
export function isInImportRange(takenLocal: string, range: ImportRange): boolean {
  const day = takenLocal.slice(0, 10)
  if (range.startDate && day < range.startDate) return false
  if (range.endDate && day > range.endDate) return false
  return true
}

/** When one ride ran: instants (ISO with offset) and its own wall clock (ISO, no offset). */
export interface RideWindow {
  startTime: string
  endTime: string
  startLocal: string
  endLocal: string
  /** Provided for local rides crossing an offset change. */
  timezone?: string
}

/**
 * Whether a photo was taken while a ride was in progress. With the camera's UTC
 * offset the instant is compared; without it the camera's wall clock is
 * compared with each ride's own wall clock, which is how the phone would have
 * read during that ride.
 */
export function isTakenDuringRide(
  takenLocal: string,
  offset: string | null,
  windows: readonly RideWindow[],
): boolean {
  const local = takenLocal.slice(0, 19)
  if (offset) {
    const instant = Date.parse(`${local}${offset}`)
    if (Number.isFinite(instant)) {
      return windows.some(
        (w) => Date.parse(w.startTime) <= instant && instant <= Date.parse(w.endTime),
      )
    }
  }
  const wallMs = parseTimestampMs(takenLocal)
  return windows.some((w) => {
    if (!w.timezone) return w.startLocal.slice(0, 19) <= local && local <= w.endLocal.slice(0, 19)
    const start = parseTimestampMs(w.startTime)
    const end = parseTimestampMs(w.endTime)
    return (
      wallMs !== null &&
      start !== null &&
      end !== null &&
      resolveRideWallTime(wallMs, start, end, w.timezone) !== null
    )
  })
}
