/**
 * Dedicated Web Worker that runs FIT/GPX/TCX decoding, elevation smoothing,
 * Normalized Power, power curve bests, and zoom-14 explorer tiles off the UI thread.
 */

import {
  ActivityParseError,
  type ParseActivityOptions,
  type ParsedActivityPayload,
  parseActivityFileBytes,
} from '../parsers/activityParsers'

export interface ParseWorkerRequest {
  id: number
  bytes: Uint8Array
  filename: string
  options: ParseActivityOptions
}

export type ParseWorkerResponse =
  | {
      id: number
      ok: true
      payloads: ParsedActivityPayload[]
      decompressedBytes: Uint8Array
      fileExt: 'fit' | 'gpx' | 'tcx'
    }
  | {
      id: number
      ok: false
      code: 'unsupported_format' | 'invalid_file' | 'no_activities_found' | 'processing_failed'
      message: string
    }

self.addEventListener('message', async (event: MessageEvent<ParseWorkerRequest>) => {
  const { id, bytes, filename, options } = event.data
  try {
    const result = await parseActivityFileBytes(bytes, filename, options)
    const response: ParseWorkerResponse = {
      id,
      ok: true,
      payloads: result.payloads,
      decompressedBytes: result.decompressedBytes,
      fileExt: result.fileExt,
    }
    self.postMessage(response)
  } catch (error) {
    const code = error instanceof ActivityParseError ? error.code : 'processing_failed'
    const message = error instanceof Error ? error.message : String(error)
    const response: ParseWorkerResponse = { id, ok: false, code, message }
    self.postMessage(response)
  }
})
