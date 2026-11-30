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
  blob: Blob
  /** Frames encoded before all their tiles had loaded. */
  incompleteFrames: number
}

/**
 * Renders a film frame by frame and encodes it to an H.264 MP4 in the browser (WebCodecs, muxed
 * by Mediabunny). Each frame is drawn only once its tiles have loaded, so export runs slower than
 * real time but never drops frames or captures half-loaded maps.
 *
 * @param options - Frame size, rate and the frame painter.
 * @returns The video and how many frames had missing tiles.
 * @throws FilmExportError `unsupported` without an H.264 encoder, `aborted` when cancelled.
 */
export async function exportFilm(options: FilmExportOptions): Promise<FilmExportResult> {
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
