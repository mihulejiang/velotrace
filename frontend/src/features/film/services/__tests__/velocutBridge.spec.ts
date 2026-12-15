import { afterEach, describe, expect, it, vi } from 'vitest'

import { readBlobBytes } from '@/lib/blob'
import { createNativeFileBlob } from '@/lib/download'
import type { NativeLocalStoragePlugin } from '@/local/db/driver'

import {
  bridgeErrorMessage,
  checkBridge,
  downloadHighlightFiles,
  listEpisodes,
  listHighlightExports,
  sendFilm,
  VelocutBridgeError,
} from '../velocutBridge'

const BASE = 'http://127.0.0.1:8765'
const ACTIVITY = '0b6f9a2e-1c1d-4c55-9a43-6f1f1b0c2a10'

const manifest = {
  format: 'velocut.highlight-clips',
  format_version: 1,
  episode_name: 'Lake loop',
  velotrace_activity_id: ACTIVITY,
  clips: [
    {
      shot_id: 's1',
      filename: 'VID_20261128_111830_s1.mp4',
      duration_sec: 4,
      recorded_at: '2026-11-28T03:18:30.500Z',
    },
  ],
}
const exportEntry = {
  episode: 'lake',
  name: '20261130-1200',
  exported_at: '2026-11-30T12:00:00Z',
  count: 1,
  velotrace_activity_id: ACTIVITY.toUpperCase(),
  manifest,
  files: [
    {
      filename: 'VID_20261128_111830_s1.mp4',
      url: '/api/bridge/highlights/lake/20261130-1200/VID_20261128_111830_s1.mp4',
      size_mb: 0.001,
    },
    { filename: 'evil.mp4', url: 'https://elsewhere.example/evil.mp4' },
  ],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const fn = vi.fn<typeof fetch>((input, init) => Promise.resolve(handler(String(input), init)))
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VeloCut bridge', () => {
  it('accepts a version-1 VeloCut bridge and rejects anything else', async () => {
    mockFetch(() => json({ app: 'velocut', bridge_version: 1 }))
    await expect(checkBridge(BASE)).resolves.toBeUndefined()
    mockFetch(() => json({ app: 'other', bridge_version: 1 }))
    await expect(checkBridge(BASE)).rejects.toMatchObject({ code: 'incompatible' })
  })

  it('says VeloCut is unreachable when the request fails', async () => {
    mockFetch(() => {
      throw new TypeError('Failed to fetch')
    })
    const error = await checkBridge(BASE).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VelocutBridgeError)
    expect(bridgeErrorMessage(error)).toEqual({ key: 'unreachable', detail: '' })
  })

  it("lists the activity's exports, keeping only files on the bridge", async () => {
    const fetch = mockFetch(() => json({ exports: [exportEntry] }))
    const { exports, matched } = await listHighlightExports(BASE, ACTIVITY)
    expect(fetch).toHaveBeenCalledWith(
      `${BASE}/api/bridge/highlights?activity_id=${ACTIVITY}`,
      undefined,
    )
    expect(matched).toBe(true)
    expect(exports).toHaveLength(1)
    expect(exports[0]).toMatchObject({
      episode: 'lake',
      activityId: ACTIVITY,
      manifest: { episodeName: 'Lake loop' },
    })
    expect(exports[0]!.files.map((f) => f.filename)).toEqual(['VID_20261128_111830_s1.mp4'])
  })

  it('falls back to every export when none is linked to the activity', async () => {
    const fetch = mockFetch((url) =>
      json({ exports: url.includes('activity_id') ? [] : [exportEntry, { bad: true }] }),
    )
    const { exports, matched } = await listHighlightExports(BASE, ACTIVITY)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(matched).toBe(false)
    expect(exports).toHaveLength(1)
  })

  it('downloads the clips as files with progress', async () => {
    const bytes = new Uint8Array(2048).fill(7)
    mockFetch(() => json({ exports: [exportEntry] }))
    const { exports } = await listHighlightExports(BASE, ACTIVITY)
    const fetch = mockFetch(
      () =>
        new Response(bytes, {
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(bytes.length) },
        }),
    )
    const progress: number[] = []
    const files = await downloadHighlightFiles(BASE, exports[0]!, (p) => progress.push(p))
    expect(fetch.mock.calls[0]![0]).toBe(`${BASE}${exportEntry.files[0]!.url}`)
    expect(files).toHaveLength(1)
    expect(files[0]!.name).toBe('VID_20261128_111830_s1.mp4')
    expect(files[0]!.size).toBe(2048)
    expect(files[0]!.lastModified).toBe(Date.UTC(2026, 10, 28, 3, 18, 30, 500))
    expect(progress[progress.length - 1]).toBe(1)
  })

  it('reports an HTTP error with VeloCut’s message', async () => {
    mockFetch(() => json({ error: 'episode not found' }, 404))
    const error = await sendFilm(BASE, 'lake', 'film.mp4', new Blob(['x'])).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'http', status: 404, message: 'episode not found' })
    expect(bridgeErrorMessage(error)).toEqual({ key: 'http', detail: 'episode not found' })
  })

  it('lists episodes linked to the activity first', async () => {
    mockFetch(() =>
      json({
        episodes: [
          { name: 'other', title: 'Other', velotrace_activity_id: null, has_film: false },
          { name: 'lake', title: '', velotrace_activity_id: ACTIVITY, has_film: true },
          { title: 'no name' },
        ],
      }),
    )
    const episodes = await listEpisodes(BASE, ACTIVITY)
    expect(episodes).toEqual([
      { name: 'lake', title: 'lake', activityId: ACTIVITY, hasFilm: true },
      { name: 'other', title: 'Other', activityId: null, hasFilm: false },
    ])

    const recapEpisodes = await listEpisodes(BASE, null)
    expect(recapEpisodes.map((ep) => ep.name)).toEqual(['other', 'lake'])
  })

  it('posts the sandbox file contents and never uploads a missing native film', async () => {
    const readFile = vi
      .fn<NativeLocalStoragePlugin['readFile']>()
      .mockResolvedValueOnce({ exists: true, dataBase64: 'AAH/' })
      .mockResolvedValueOnce({ exists: false, dataBase64: null })
    vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: { readFile } } })
    const fetch = mockFetch(() => json({ ok: true }))
    const film = createNativeFileBlob('exports/film.mp4', 'video/mp4')
    await sendFilm(BASE, 'lake', 'film.mp4', film)
    const body = fetch.mock.calls[0]![1]!.body as Blob
    expect(body).toMatchObject({ type: 'video/mp4', size: 3 })
    expect(await readBlobBytes(body)).toEqual(new Uint8Array([0, 1, 255]))
    expect(readFile).toHaveBeenCalledExactlyOnceWith({ path: 'exports/film.mp4' })
    await expect(sendFilm(BASE, 'lake', 'film.mp4', film)).rejects.toThrow(
      'Native export file not found: exports/film.mp4',
    )
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('posts the film to the episode', async () => {
    const fetch = mockFetch(() => json({ ok: true, episode: 'lake ride', film: {} }))
    const film = new Blob(['mp4'], { type: 'video/mp4' })
    await sendFilm(BASE, 'lake ride', 'velotrace 30s.mp4', film)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe(
      `${BASE}/api/bridge/episodes/lake%20ride/velotrace-film?filename=velotrace%2030s.mp4`,
    )
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'video/mp4' },
      body: film,
    })
  })
})
