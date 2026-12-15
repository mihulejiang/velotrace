/**
 * The VeloCut bridge: the browser talks to the user's local VeloCut app directly (its origin is
 * `getVelocutUrl()`), to fetch the highlight clips VeloCut exported for a ride and to hand it the
 * finished film. Nothing goes through the VeloTrace server.
 */
import { materializeBlob } from '@/lib/download'

import { parseHighlightManifest, type HighlightManifest } from '../utils/filmClips'

/** Bridge protocol version this client speaks. */
export const BRIDGE_VERSION = 1

/** Why a bridge call failed. */
export type VelocutBridgeErrorCode = 'unreachable' | 'incompatible' | 'http' | 'invalid'

/** A failed bridge call. */
export class VelocutBridgeError extends Error {
  /**
   * @param code - `unreachable` (VeloCut not running or blocked), `incompatible` (not a VeloCut
   *   bridge this client speaks), `http` (VeloCut answered with an error) or `invalid` (an answer
   *   this client cannot read).
   * @param message - VeloCut's own message, when it sent one.
   * @param status - HTTP status, for `http`.
   */
  constructor(
    readonly code: VelocutBridgeErrorCode,
    message: string = code,
    readonly status: number | null = null,
  ) {
    super(message)
    this.name = 'VelocutBridgeError'
  }
}

/** One file of a highlight export. */
export interface HighlightExportFile {
  /** File name, as in the manifest. */
  filename: string
  /** Path on the VeloCut origin to download it from. */
  url: string
  /** Size in MB, or `null` when not given. */
  sizeMb: number | null
}

/** One highlight export of a VeloCut episode. */
export interface HighlightExport {
  /** The episode it was exported from. */
  episode: string
  /** Name of the export (its folder). */
  name: string
  /** When it was exported, as VeloCut wrote it. */
  exportedAt: string
  /** Number of clips. */
  count: number
  /** The VeloTrace activity its episode is linked to, or `null`. */
  activityId: string | null
  /** Its `highlights.json`. */
  manifest: HighlightManifest
  /** Its clip files. */
  files: HighlightExportFile[]
}

/** A VeloCut episode the film can be sent to. */
export interface VelocutEpisode {
  /** Episode name (its id in VeloCut). */
  name: string
  /** Display title. */
  title: string
  /** The VeloTrace activity it is linked to, or `null`. */
  activityId: string | null
  /** Whether it already has a VeloTrace film. */
  hasFilm: boolean
}

type Json = Record<string, unknown>

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function optionalId(value: unknown): string | null {
  return typeof value === 'string' && value ? value.toLowerCase() : null
}

async function call(base: string, path: string, init?: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`${base}${path}`, init)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new VelocutBridgeError('unreachable')
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as Json | null
    throw new VelocutBridgeError('http', str(body?.error) || response.statusText, response.status)
  }
  return response
}

async function callJson(base: string, path: string, init?: RequestInit): Promise<Json> {
  const response = await call(base, path, init)
  const body: unknown = await response.json().catch(() => null)
  if (!body || typeof body !== 'object') throw new VelocutBridgeError('invalid')
  return body as Json
}

/**
 * Checks that `base` is a VeloCut bridge this client speaks.
 *
 * @param base - VeloCut origin.
 * @param signal - Cancels the bridge check.
 * @returns Resolves when it is.
 * @throws VelocutBridgeError `unreachable`, `http` or `incompatible`.
 */
export async function checkBridge(base: string, signal?: AbortSignal): Promise<void> {
  const body = await callJson(base, '/api/bridge/status', { signal })
  if (body.app !== 'velocut' || body.bridge_version !== BRIDGE_VERSION) {
    throw new VelocutBridgeError('incompatible')
  }
}

function toExport(raw: unknown): HighlightExport | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Json
  const manifest = parseHighlightManifest(e.manifest)
  if (!manifest || !Array.isArray(e.files)) return null
  const files = (e.files as unknown[]).flatMap((f): HighlightExportFile[] => {
    if (!f || typeof f !== 'object') return []
    const file = f as Json
    const filename = str(file.filename)
    const url = str(file.url)
    // Only paths on the bridge itself: the export cannot point the browser elsewhere.
    if (!filename || !url.startsWith('/api/bridge/')) return []
    const sizeMb = typeof file.size_mb === 'number' && file.size_mb > 0 ? file.size_mb : null
    return [{ filename, url, sizeMb }]
  })
  return {
    episode: str(e.episode),
    name: str(e.name),
    exportedAt: str(e.exported_at),
    count: typeof e.count === 'number' ? e.count : files.length,
    activityId: optionalId(e.velotrace_activity_id) ?? optionalId(manifest.activityId),
    manifest,
    files,
  }
}

/**
 * VeloCut's highlight exports for an activity, newest first; all of them when none is linked to it.
 *
 * @param base - VeloCut origin.
 * @param activityId - The activity the film is of.
 * @returns The exports, and whether they are the activity's own.
 * @throws VelocutBridgeError when VeloCut cannot be reached or answers with an error.
 */
export async function listHighlightExports(
  base: string,
  activityId: string,
): Promise<{ exports: HighlightExport[]; matched: boolean }> {
  const read = async (query: string) => {
    const body = await callJson(base, `/api/bridge/highlights${query}`)
    if (!Array.isArray(body.exports)) throw new VelocutBridgeError('invalid')
    return (body.exports as unknown[]).flatMap((e) => toExport(e) ?? [])
  }
  const own = await read(`?activity_id=${encodeURIComponent(activityId)}`)
  if (own.length > 0) return { exports: own, matched: true }
  return { exports: await read(''), matched: false }
}

/**
 * Downloads the clips of a highlight export as files.
 *
 * @param base - VeloCut origin.
 * @param exp - The export.
 * @param onProgress - Called with the share downloaded so far, 0 to 1.
 * @param signal - Cancels the download.
 * @returns One `File` per clip, named as in the manifest.
 * @throws VelocutBridgeError when a file cannot be fetched.
 */
export async function downloadHighlightFiles(
  base: string,
  exp: HighlightExport,
  onProgress: (share: number) => void,
  signal?: AbortSignal,
): Promise<File[]> {
  const expected = exp.files.map((f) => (f.sizeMb ?? 1) * 1024 * 1024)
  const total = expected.reduce((a, b) => a + b, 0)
  let before = 0
  const out: File[] = []
  for (const [i, file] of exp.files.entries()) {
    const response = await call(base, file.url, { signal })
    const length = Number(response.headers.get('content-length')) || expected[i]!
    const chunks: Uint8Array[] = []
    let received = 0
    const reader = response.body?.getReader()
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        received += value.byteLength
        onProgress(Math.min(1, (before + (expected[i]! * received) / length) / total))
      }
    } else {
      chunks.push(new Uint8Array(await response.arrayBuffer()))
    }
    before += expected[i]!
    onProgress(Math.min(1, before / total))
    const recorded = exp.manifest.clips.find((c) => c.filename === file.filename)?.recordedAtMs
    out.push(
      new File(chunks as BlobPart[], file.filename, {
        type: response.headers.get('content-type') || 'video/mp4',
        lastModified: recorded ?? Date.now(),
      }),
    )
  }
  return out
}

/**
 * VeloCut's episodes, with the ones linked to `activityId` first when an activity is given.
 *
 * @param base - VeloCut origin.
 * @param activityId - Optional activity id to prioritize matching episodes.
 * @param signal - Cancels the episode request.
 * @returns The episodes.
 * @throws VelocutBridgeError when VeloCut cannot be reached or answers with an error.
 */
export async function listEpisodes(
  base: string,
  activityId?: string | null,
  signal?: AbortSignal,
): Promise<VelocutEpisode[]> {
  const body = await callJson(base, '/api/bridge/episodes', { signal })
  if (!Array.isArray(body.episodes)) throw new VelocutBridgeError('invalid')
  const id = activityId ? activityId.toLowerCase() : null
  return (body.episodes as unknown[])
    .flatMap((raw): VelocutEpisode[] => {
      if (!raw || typeof raw !== 'object') return []
      const e = raw as Json
      const name = str(e.name)
      if (!name) return []
      return [
        {
          name,
          title: str(e.title) || name,
          activityId: optionalId(e.velotrace_activity_id),
          hasFilm: e.has_film === true,
        },
      ]
    })
    .sort(
      (a, b) =>
        Number(id !== null && b.activityId === id) - Number(id !== null && a.activityId === id),
    )
}

/**
 * Hands the finished film to a VeloCut episode.
 *
 * @param base - VeloCut origin.
 * @param episode - Episode name.
 * @param filename - File name to store the film under.
 * @param film - The MP4.
 * @param signal - Cancels the upload.
 * @returns Resolves once VeloCut has stored it.
 * @throws If a native film cannot be read, or VeloCut cannot be reached or refuses it.
 */
export async function sendFilm(
  base: string,
  episode: string,
  filename: string,
  film: Blob,
  signal?: AbortSignal,
): Promise<void> {
  const bodyBlob = await materializeBlob(film)
  const body = await callJson(
    base,
    `/api/bridge/episodes/${encodeURIComponent(episode)}/velotrace-film?filename=${encodeURIComponent(filename)}`,
    { method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: bodyBlob, signal },
  )
  if (body.ok !== true) throw new VelocutBridgeError('http', str(body.error))
}

/**
 * The `film.velocut.errors.*` message for a failed bridge call.
 *
 * @param error - What the call threw.
 * @returns The message key, and VeloCut's own message for `http`.
 */
export function bridgeErrorMessage(error: unknown): {
  key: VelocutBridgeErrorCode
  detail: string
} {
  if (error instanceof VelocutBridgeError) {
    return { key: error.code, detail: error.code === 'http' ? error.message : '' }
  }
  return { key: 'invalid', detail: '' }
}
