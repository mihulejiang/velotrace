// @vitest-environment node
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { parseActivityFileInWorker } from '@/local/workers/parseClient'
import type { ParseWorkerRequest, ParseWorkerResponse } from '@/local/workers/parseWorker'

const gpx = new TextEncoder().encode(`<gpx><trk><trkseg>
  <trkpt lat="31.2" lon="121.3"><time>2026-12-10T03:00:00Z</time></trkpt>
  <trkpt lat="31.3" lon="121.4"><time>2026-12-10T03:05:00Z</time></trkpt>
</trkseg></trk></gpx>`)

// Run both real handlers with structuredClone so transfer actually detaches the sender.
const scope = new EventTarget()
type PostMessage<T> = (message: T, transfer?: ArrayBuffer[]) => void
const reply = vi.fn<PostMessage<ParseWorkerResponse>>((message, transfer = []) => {
  const data = structuredClone(message, { transfer })
  ParseWorker.instance.dispatchEvent(new MessageEvent('message', { data }))
})
class ParseWorker extends EventTarget {
  static instance: ParseWorker
  constructor() {
    super()
    ParseWorker.instance = this
  }
  postMessage = vi.fn<PostMessage<ParseWorkerRequest>>((message, transfer = []) => {
    const data = structuredClone(message, { transfer })
    scope.dispatchEvent(new MessageEvent('message', { data }))
  })
  terminate = vi.fn<Worker['terminate']>()
}

describe('activity parser transfer lists', () => {
  beforeAll(async () => {
    vi.stubGlobal('Worker', ParseWorker)
    vi.stubGlobal('self', Object.assign(scope, { postMessage: reply }))
    await import('@/local/workers/parseWorker')
  })
  afterAll(() => vi.unstubAllGlobals())

  it('preserves reusable inputs by default and transfers the exact response bytes', async () => {
    const padded = new Uint8Array([0, ...gpx, 0])
    const view = padded.subarray(1, -1)
    for (let i = 0; i < 2; i += 1) {
      const result = await parseActivityFileInWorker(view, 'ride.gpx')
      expect(view).toEqual(gpx)
      expect(result.decompressedBytes).toEqual(gpx)
      expect(result.decompressedBytes.buffer.byteLength).toBe(gpx.length)
      expect(reply.mock.lastCall?.[1]?.[0]?.byteLength).toBe(0)
    }
  })

  it('transfers fresh files both ways and returns decompressed data for gzip inputs', async () => {
    const bytes = new Uint8Array(gzipSync(gpx))
    const buffer = bytes.buffer
    const result = await parseActivityFileInWorker(bytes, 'ride.gpx.gz', { transferBytes: true })
    expect(ParseWorker.instance.postMessage.mock.lastCall?.[1]?.[0]).toBe(buffer)
    expect(buffer.byteLength).toBe(0)
    expect(result.decompressedBytes).toEqual(gpx)
    expect(reply.mock.lastCall?.[1]?.[0]?.byteLength).toBe(0)
  })

  it('copies only the supplied subarray and leaves adjacent bytes accessible', async () => {
    const bytes = new Uint8Array([42, ...gpx, 43])
    const result = await parseActivityFileInWorker(bytes.subarray(1, -1), 'ride.gpx', {
      transferBytes: true,
    })
    expect(ParseWorker.instance.postMessage.mock.lastCall?.[1]?.[0]?.byteLength).toBe(0)
    expect(bytes[0]).toBe(42)
    expect(bytes[bytes.length - 1]).toBe(43)
    expect(result.decompressedBytes).toEqual(gpx)
    expect(result.decompressedBytes.buffer.byteLength).toBe(gpx.length)
  })

  it('preserves parse errors when the input has been detached', async () => {
    const bytes = Uint8Array.of(1, 2, 3)
    await expect(
      parseActivityFileInWorker(bytes, 'invalid.fit', { transferBytes: true }),
    ).rejects.toMatchObject({ code: 'unsupported_format' })
    expect(bytes.byteLength).toBe(0)
  })

  it('isolates shared buffers before transferring them', async () => {
    const shared = new Uint8Array(new SharedArrayBuffer(gpx.byteLength))
    shared.set(gpx)
    const result = await parseActivityFileInWorker(shared, 'ride.gpx', { transferBytes: true })
    expect(ParseWorker.instance.postMessage.mock.lastCall?.[1]?.[0]?.byteLength).toBe(0)
    expect(shared).toEqual(gpx)
    expect(result.decompressedBytes).toEqual(gpx)
  })
})

it('keeps the first disposable file intact when module startup fails asynchronously', async () => {
  vi.resetModules()
  const posted = vi.fn<(message: unknown) => void>()
  class BrokenModuleWorker extends EventTarget {
    postMessage(message: unknown, transfer: ArrayBuffer[] = []) {
      posted(structuredClone(message, { transfer }))
      queueMicrotask(() => this.dispatchEvent(new Event('error')))
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', BrokenModuleWorker)
  try {
    const { parseActivityFileInWorker } = await import('@/local/workers/parseClient')
    const bytes = gpx.slice()
    const parsed = await parseActivityFileInWorker(bytes, 'ride.gpx', { transferBytes: true })
    expect(posted).toHaveBeenCalledOnce()
    expect(bytes).toEqual(gpx)
    expect(parsed.decompressedBytes).toEqual(gpx)
    expect(parsed.payloads[0]?.streams.lat_lon).toHaveLength(2)
  } finally {
    vi.unstubAllGlobals()
  }
})
