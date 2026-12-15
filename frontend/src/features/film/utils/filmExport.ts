import {
  AudioBufferSource,
  BufferTarget,
  canEncodeAudio,
  CanvasSource,
  canEncodeVideo,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
} from 'mediabunny'

import { createNativeFileBlob, deleteNativeExport } from '@/lib/download'
import { uint8ToBase64 } from '@/local/db/crypto'
import {
  getNativeLocalStoragePlugin,
  NATIVE_FILE_CHUNK_BYTES,
  type NativeLocalStoragePlugin,
} from '@/local/db/driver'

interface NativeVideoExportPlugin {
  beginSession(options: {
    outputPath: string
    width: number
    height: number
    fps: number
    videoBitrate: number
    soundtrackPath?: string | null
  }): Promise<{ sessionId: string }>
  appendFrame(options: { sessionId: string; index: number; rgbaBase64: string }): Promise<void>
  finishSession(options: { sessionId: string }): Promise<{ path: string; size: number }>
  cancelSession(options: { sessionId: string }): Promise<void>
}

function getNativeVideoExportPlugin(): NativeVideoExportPlugin | null {
  const cap = (
    globalThis as { Capacitor?: { Plugins?: { VideoExport?: NativeVideoExportPlugin } } }
  ).Capacitor
  return cap?.Plugins?.VideoExport ?? null
}

export class FilmExportError extends Error {
  constructor(
    public code: 'unsupported' | 'aborted' | 'failed',
    message?: string,
  ) {
    super(message ?? code)
  }
}

export interface FilmExportOptions {
  width: number
  height: number
  fps: number
  frameCount: number
  /**
   * Draws frame `index` onto `ctx` (map then overlay), after waiting for the frame's tiles.
   *
   * @returns `false` when some tiles were still missing.
   */
  drawFrame: (index: number, ctx: CanvasRenderingContext2D) => Promise<boolean>
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
  /** Soundtrack, exactly as long as the film, or `null` for a silent film. */
  audio?: AudioBuffer | null
}

export interface FilmExportResult {
  /** A browser MP4 or a native file handle for downloadBlob. */
  blob: Blob
  /** Frames encoded before all their tiles had loaded. */
  incompleteFrames: number
}

/** Writes interleaved PCM16 with a RIFF header in the first chunk only. */
async function writeSoundtrack(
  storage: NativeLocalStoragePlugin,
  path: string,
  audio: AudioBuffer,
  signal?: AbortSignal,
): Promise<void> {
  const numChannels = Math.max(1, Math.min(2, audio.numberOfChannels))
  const channels = Array.from({ length: numChannels }, (_, i) => audio.getChannelData(i))
  const blockAlign = numChannels * 2
  const dataByteLength = audio.length * blockAlign
  const capacity =
    typeof storage.writeFileChunk === 'function' ? NATIVE_FILE_CHUNK_BYTES : 44 + dataByteLength
  let frame = 0
  while (frame < audio.length) {
    if (signal?.aborted) throw new FilmExportError('aborted')
    const headerBytes = frame === 0 ? 44 : 0
    const count = Math.min(audio.length - frame, Math.floor((capacity - headerBytes) / blockAlign))
    const bytes = new Uint8Array(headerBytes + count * blockAlign)
    const view = new DataView(bytes.buffer)
    if (frame === 0) {
      const encoder = new TextEncoder()
      bytes.set(encoder.encode('RIFF'), 0)
      view.setUint32(4, 36 + dataByteLength, true)
      bytes.set(encoder.encode('WAVEfmt '), 8)
      view.setUint32(16, 16, true)
      view.setUint16(20, 1, true)
      view.setUint16(22, numChannels, true)
      view.setUint32(24, audio.sampleRate, true)
      view.setUint32(28, audio.sampleRate * blockAlign, true)
      view.setUint16(32, blockAlign, true)
      view.setUint16(34, 16, true)
      bytes.set(encoder.encode('data'), 36)
      view.setUint32(40, dataByteLength, true)
    }
    let offset = headerBytes
    for (let i = frame; i < frame + count; i += 1) {
      for (const channel of channels) {
        const sample = Math.max(-1, Math.min(1, channel[i]!))
        view.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
        offset += 2
      }
    }
    const dataBase64 = uint8ToBase64(bytes)
    if (typeof storage.writeFileChunk === 'function') {
      await storage.writeFileChunk({ path, dataBase64, append: frame > 0 })
    } else {
      await storage.writeFile({ path, dataBase64 })
    }
    frame += count
  }
}

async function exportNativeFilm(
  videoExport: NativeVideoExportPlugin,
  options: FilmExportOptions,
): Promise<FilmExportResult> {
  const { width, height, fps, frameCount, drawFrame, onProgress, signal, audio } = options
  if (signal?.aborted) throw new FilmExportError('aborted')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new FilmExportError('failed', 'no 2d context')

  const exportId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const outputPath = `exports/film-${exportId}.mp4`
  const videoBitrate = Math.min(
    16_000_000,
    Math.max(2_000_000, Math.round(width * height * fps * 0.15)),
  )
  let soundtrackPath: string | null = null
  let sessionId: string | undefined
  let abortFinish: ((value: null) => void) | undefined
  async function cancelSession() {
    if (sessionId === undefined) return
    const session = { sessionId }
    sessionId = undefined
    abortFinish?.(null)
    await videoExport.cancelSession(session).catch(() => {})
  }

  try {
    if (audio && audio.length > 0) {
      const storage = getNativeLocalStoragePlugin()
      if (!storage) throw new FilmExportError('failed', 'no native soundtrack storage')
      soundtrackPath = `exports/tmp-audio-${exportId}.wav`
      await writeSoundtrack(storage, soundtrackPath, audio, signal)
      if (signal?.aborted) throw new FilmExportError('aborted')
    }
    const session = await videoExport.beginSession({
      outputPath,
      width,
      height,
      fps,
      videoBitrate,
      soundtrackPath,
    })
    sessionId = session.sessionId
    signal?.addEventListener('abort', cancelSession)
    let incompleteFrames = 0
    for (let i = 0; i < frameCount; i += 1) {
      if (signal?.aborted) throw new FilmExportError('aborted')
      ctx.clearRect(0, 0, width, height)
      if (!(await drawFrame(i, ctx))) incompleteFrames += 1
      if (signal?.aborted) throw new FilmExportError('aborted')
      const { data } = ctx.getImageData(0, 0, width, height)
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      await videoExport.appendFrame({ sessionId, index: i, rgbaBase64: uint8ToBase64(bytes) })
      onProgress?.(i + 1, frameCount)
    }
    if (signal?.aborted) throw new FilmExportError('aborted')
    const aborted = new Promise<null>((resolve) => {
      abortFinish = resolve
    })
    const finishing = videoExport.finishSession({ sessionId })
    const finished = await Promise.race([finishing, aborted])
    if (!finished || signal?.aborted) {
      // A late native completion can recreate the output or return a different path.
      void finishing.then(
        ({ path }) => deleteNativeExport(path || outputPath),
        () => deleteNativeExport(outputPath),
      )
      throw new FilmExportError('aborted')
    }
    return {
      blob: createNativeFileBlob(finished.path || outputPath, 'video/mp4'),
      incompleteFrames,
    }
  } catch (error) {
    await cancelSession()
    await deleteNativeExport(outputPath)
    if (signal?.aborted) throw new FilmExportError('aborted')
    if (error instanceof FilmExportError) throw error
    throw new FilmExportError('failed', error instanceof Error ? error.message : String(error))
  } finally {
    signal?.removeEventListener('abort', cancelSession)
    // The WAV is temporary even if a write or beginSession failed before a session existed.
    if (soundtrackPath) await deleteNativeExport(soundtrackPath)
  }
}

/**
 * Renders a film frame by frame and encodes an MP4 using the native VideoExport plugin
 * when present, otherwise using WebCodecs and Mediabunny in the browser.
 *
 * @param options - Frame size, rate and the frame painter.
 * @returns The video and how many frames had missing tiles.
 * @throws FilmExportError `unsupported` without an encoder, `aborted` when cancelled or `failed` on encoding errors.
 */
export async function exportFilm(options: FilmExportOptions): Promise<FilmExportResult> {
  const videoExport = getNativeVideoExportPlugin()
  if (videoExport) return exportNativeFilm(videoExport, options)

  const { width, height, fps, frameCount, drawFrame, onProgress, signal, audio } = options
  if (typeof VideoEncoder === 'undefined' || !(await canEncodeVideo('avc', { width, height }))) {
    throw new FilmExportError('unsupported')
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new FilmExportError('failed', 'no 2d context')

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  })
  const source = new CanvasSource(canvas, {
    codec: 'avc',
    quality: QUALITY_HIGH,
    keyFrameInterval: 2,
  })
  output.addVideoTrack(source, { frameRate: fps })
  let audioSource: AudioBufferSource | null = null
  if (audio) {
    const audioOptions = { numberOfChannels: audio.numberOfChannels, sampleRate: audio.sampleRate }
    const codec = (await canEncodeAudio('aac', audioOptions))
      ? 'aac'
      : (await canEncodeAudio('opus', audioOptions))
        ? 'opus'
        : null
    if (!codec) throw new FilmExportError('unsupported')
    audioSource = new AudioBufferSource({ codec, quality: QUALITY_HIGH })
    output.addAudioTrack(audioSource)
  }
  await output.start()

  let incompleteFrames = 0
  try {
    if (audioSource && audio) {
      await audioSource.add(audio)
      audioSource.close()
    }
    for (let i = 0; i < frameCount; i += 1) {
      if (signal?.aborted) throw new FilmExportError('aborted')
      ctx.clearRect(0, 0, width, height)
      if (!(await drawFrame(i, ctx))) incompleteFrames += 1
      await source.add(i / fps, 1 / fps)
      onProgress?.(i + 1, frameCount)
    }
    await output.finalize()
  } catch (error) {
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel()
    throw error instanceof FilmExportError ? error : new FilmExportError('failed', String(error))
  }
  const buffer = (output.target as BufferTarget).buffer
  if (!buffer) throw new FilmExportError('failed', 'empty output')
  return { blob: new Blob([buffer], { type: 'video/mp4' }), incompleteFrames }
}
