/**
 * Worker-backed activity file parser with automatic synchronous/inline fallback
 * in test environments (Vitest/jsdom) where `Worker` is unavailable.
 */

import { transferableBytes } from '@/lib/blob'

import {
  ActivityParseError,
  type ParseActivityOptions,
  type ParsedActivityPayload,
  parseActivityFileBytes,
} from '../parsers/activityParsers'
import type { ParseWorkerRequest, ParseWorkerResponse } from './parseWorker'

export interface ParsedFileResult {
  payloads: ParsedActivityPayload[]
  decompressedBytes: Uint8Array
  fileExt: 'fit' | 'gpx' | 'tcx'
}

let workerInstance: Worker | null = null
let workerFailed = false
let nextRequestId = 1

const pending = new Map<
  number,
  { resolve: (value: ParsedFileResult) => void; reject: (err: unknown) => void }
>()

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null
  if (workerInstance) return workerInstance
  try {
    const worker = new Worker(new URL('./parseWorker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', (event: MessageEvent<ParseWorkerResponse>) => {
      const data = event.data
      const entry = pending.get(data.id)
      if (!entry) return
      pending.delete(data.id)
      if (data.ok) {
        entry.resolve({
          payloads: data.payloads,
          decompressedBytes: data.decompressedBytes,
          fileExt: data.fileExt,
        })
      } else if (data.code !== 'processing_failed') {
        entry.reject(new ActivityParseError(data.code, data.message))
      } else {
        entry.reject(new Error(data.message))
      }
    })
    worker.addEventListener('error', () => {
      workerFailed = true
      worker.terminate()
      workerInstance = null
      for (const [, entry] of pending) {
        entry.reject(new Error('Parse worker crashed'))
      }
      pending.clear()
    })
    workerInstance = worker
    return worker
  } catch {
    workerFailed = true
    return null
  }
}

/**
 * Parses an activity file using a Web Worker when available.
 *
 * @param bytes - File contents, reusable unless ownership is transferred.
 * @param filename - Original filename for format detection.
 * @param options - Parser settings. Enable `transferBytes` only for disposable inputs.
 * @returns Parsed activities and the decompressed bytes to persist.
 * @throws If parsing fails or a worker crashes after taking ownership of the input.
 */
export async function parseActivityFileInWorker(
  bytes: Uint8Array,
  filename: string,
  { transferBytes = false, ...options }: ParseActivityOptions & { transferBytes?: boolean } = {},
): Promise<ParsedFileResult> {
  const worker = getWorker()
  if (!worker) {
    return parseActivityFileBytes(bytes, filename, options)
  }

  const payloadBytes = transferBytes ? transferableBytes(bytes) : null
  const id = nextRequestId++
  try {
    return await new Promise<ParsedFileResult>((resolve, reject) => {
      pending.set(id, { resolve, reject })
      const request: ParseWorkerRequest = { id, bytes: payloadBytes ?? bytes, filename, options }
      if (payloadBytes) worker.postMessage(request, [payloadBytes.buffer])
      else worker.postMessage(request)
    })
  } catch (error) {
    pending.delete(id)
    if (error instanceof ActivityParseError) throw error
    // The original bytes are no longer available if the worker owns the buffer.
    if (workerFailed && bytes.byteLength > 0) {
      return parseActivityFileBytes(bytes, filename, options)
    }
    throw error
  }
}
