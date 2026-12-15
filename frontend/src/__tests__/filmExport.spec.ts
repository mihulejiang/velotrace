import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'

import {
  exportFilm,
  FilmExportError,
  type FilmExportOptions,
} from '@/features/film/utils/filmExport'
import { getNativeFileBlobPath } from '@/lib/download'
import { base64ToUint8 } from '@/local/db/crypto'
import type { NativeLocalStoragePlugin } from '@/local/db/driver'

function soundtrack(...channels: Float32Array<ArrayBuffer>[]): AudioBuffer {
  return {
    numberOfChannels: channels.length,
    length: channels[0]!.length,
    sampleRate: 48_000,
    getChannelData: (index: number) => channels[index]!,
  } as AudioBuffer
}

function nativeExport() {
  const pixels = new Uint8ClampedArray([99, 1, 2, 3, 255, 99]).subarray(1, 5)
  const ctx = {
    clearRect: vi.fn<CanvasRenderingContext2D['clearRect']>(),
    getImageData: vi.fn<() => Pick<ImageData, 'data'>>(() => ({ data: pixels })),
  }
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  const video = {
    beginSession: vi
      .fn<
        (options: {
          outputPath: string
          soundtrackPath: string | null
        }) => Promise<{ sessionId: string }>
      >()
      .mockResolvedValue({ sessionId: 'session' }),
    appendFrame: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    finishSession: vi
      .fn<() => Promise<{ path: string; size: number }>>()
      .mockResolvedValue({ path: 'exports/encoded.mp4', size: 42 }),
    cancelSession: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  }
  const storage = {
    writeFileChunk: vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
      .mockResolvedValue({ size: 1 }),
    writeFile: vi.fn<NativeLocalStoragePlugin['writeFile']>().mockResolvedValue({ size: 1 }),
    deleteFile: vi
      .fn<NativeLocalStoragePlugin['deleteFile']>()
      .mockResolvedValue({ deleted: true }),
  }
  vi.stubGlobal('Capacitor', { Plugins: { VideoExport: video, LocalStorage: storage } })
  vi.stubGlobal('VideoEncoder', undefined)
  const controller = new AbortController()
  const options = {
    width: 1,
    height: 1,
    fps: 30,
    frameCount: 2,
    drawFrame: vi
      .fn<FilmExportOptions['drawFrame']>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true),
    onProgress: vi.fn<NonNullable<FilmExportOptions['onProgress']>>(),
    signal: controller.signal,
  }
  return { options, controller, ctx, getContext, video, storage }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('native film export', () => {
  it('streams only the RGBA view in order without WebCodecs and returns the native path', async () => {
    const { options, ctx, getContext, video } = nativeExport()
    vi.stubGlobal('Capacitor', { Plugins: { VideoExport: video } })
    const result = await exportFilm(options)
    expect(getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true })
    expect(getContext.mock.contexts[0]).toMatchObject({ width: 1, height: 1 })
    expect(video.beginSession).toHaveBeenCalledWith({
      outputPath: expect.stringMatching(/^exports\/film-\d+-[0-9a-z]+\.mp4$/),
      width: 1,
      height: 1,
      fps: 30,
      videoBitrate: 2_000_000,
      soundtrackPath: null,
    })
    expect(ctx.clearRect).toHaveBeenCalledTimes(2)
    expect(options.drawFrame).toHaveBeenNthCalledWith(1, 0, ctx)
    expect(ctx.getImageData).toHaveBeenCalledWith(0, 0, 1, 1)
    expect(video.appendFrame.mock.calls).toEqual([
      [{ sessionId: 'session', index: 0, rgbaBase64: 'AQID/w==' }],
      [{ sessionId: 'session', index: 1, rgbaBase64: 'AQID/w==' }],
    ])
    expect(options.onProgress.mock.calls).toEqual([
      [1, 2],
      [2, 2],
    ])
    expect(video.finishSession).toHaveBeenCalledWith({ sessionId: 'session' })
    expect(video.cancelSession).not.toHaveBeenCalled()
    expect(result.incompleteFrames).toBe(1)
    expect(result.blob).toMatchObject({ type: 'video/mp4', size: 0 })
    expect(getNativeFileBlobPath(result.blob)).toBe('exports/encoded.mp4')
  })

  it.each([
    [1920, 1080, 9_331_200],
    [3840, 2160, 16_000_000],
  ])(
    'uses the requested output path and bounded bitrate for %i × %i',
    async (width, height, videoBitrate) => {
      const { options, video, storage } = nativeExport()
      video.finishSession.mockResolvedValue({ path: '', size: 42 })
      const { blob } = await exportFilm({
        ...options,
        width,
        height,
        audio: soundtrack(new Float32Array(0)),
      })
      expect(video.beginSession).toHaveBeenCalledWith(expect.objectContaining({ videoBitrate }))
      expect(getNativeFileBlobPath(blob)).toBe(video.beginSession.mock.calls[0]![0].outputPath)
      expect(storage.writeFileChunk).not.toHaveBeenCalled()
    },
  )

  it('writes bounded chunks of a little-endian stereo WAV, clamping and interleaving samples', async () => {
    const { options, video, storage } = nativeExport()
    const frames = 131_073
    const left = new Float32Array(frames)
    const right = new Float32Array(frames)
    left.set([-2, 0.5])
    right.set([2, -0.5])
    left[frames - 1] = 1
    await exportFilm({ ...options, audio: soundtrack(left, right, right) })
    const { outputPath, soundtrackPath } = video.beginSession.mock.calls[0]![0]
    expect(soundtrackPath).toBe(outputPath.replace('film-', 'tmp-audio-').replace('.mp4', '.wav'))
    expect(storage.writeFile).not.toHaveBeenCalled()
    const writes = storage.writeFileChunk.mock.calls
    expect(writes.length).toBeGreaterThan(1)
    const wav = new Uint8Array(44 + frames * 4)
    let offset = 0
    for (const [write] of writes) {
      expect(write).toMatchObject({ path: soundtrackPath, append: offset > 0 })
      const chunk = base64ToUint8(write.dataBase64)
      expect(chunk.byteLength).toBeLessThanOrEqual(512 * 1024)
      wav.set(chunk, offset)
      offset += chunk.length
    }
    expect(offset).toBe(wav.length)
    const view = new DataView(wav.buffer)
    const tag = (at: number) => new TextDecoder().decode(wav.subarray(at, at + 4))
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
    expect([4, 16, 24, 28, 40].map((at) => view.getUint32(at, true))).toEqual([
      36 + frames * 4,
      16,
      48_000,
      192_000,
      frames * 4,
    ])
    expect([20, 22, 32, 34].map((at) => view.getUint16(at, true))).toEqual([1, 2, 4, 16])
    expect([44, 46, 48, 50, wav.length - 4].map((at) => view.getInt16(at, true))).toEqual([
      -32768, 32767, 16384, -16384, 32767,
    ])
    expect(storage.deleteFile).toHaveBeenCalledWith({ path: soundtrackPath })
  })

  it('writes a complete mono WAV on a legacy file bridge', async () => {
    const { options, video, storage } = nativeExport()
    vi.stubGlobal('Capacitor', {
      Plugins: { VideoExport: video, LocalStorage: { ...storage, writeFileChunk: undefined } },
    })
    await exportFilm({ ...options, audio: soundtrack(new Float32Array([0, -1])) })
    expect(storage.writeFile).toHaveBeenCalledTimes(1)
    const [write] = storage.writeFile.mock.calls[0]!
    expect(write.path).toBe(video.beginSession.mock.calls[0]![0].soundtrackPath)
    const bytes = base64ToUint8(write.dataBase64)
    expect(bytes).toHaveLength(48)
    expect(bytes[22]).toBe(1)
    expect([...bytes.subarray(44)]).toEqual([0, 0, 0, 128])
  })

  it('fails before opening a session when a soundtrack cannot be stored', async () => {
    const { options, video } = nativeExport()
    vi.stubGlobal('Capacitor', { Plugins: { VideoExport: video } })
    await expect(
      exportFilm({ ...options, audio: soundtrack(new Float32Array(1)) }),
    ).rejects.toMatchObject({ code: 'failed' })
    expect(video.beginSession).not.toHaveBeenCalled()
  })

  it('does no work for a pre-aborted signal', async () => {
    const { options, controller, video, getContext } = nativeExport()
    controller.abort()
    await expect(exportFilm(options)).rejects.toMatchObject({ code: 'aborted' })
    expect(getContext).not.toHaveBeenCalled()
    expect(video.beginSession).not.toHaveBeenCalled()
  })

  it('reports a missing canvas before starting native work', async () => {
    const { options, getContext, video } = nativeExport()
    getContext.mockReturnValue(null)
    await expect(exportFilm(options)).rejects.toMatchObject({
      code: 'failed',
      message: 'no 2d context',
    })
    expect(video.beginSession).not.toHaveBeenCalled()
  })

  it('removes a partial soundtrack when cancelled between writes', async () => {
    const { options, controller, video, storage } = nativeExport()
    storage.writeFileChunk.mockImplementationOnce(async () => {
      controller.abort()
      return { size: 524288 }
    })
    await expect(
      exportFilm({ ...options, audio: soundtrack(new Float32Array(300_000)) }),
    ).rejects.toMatchObject({ code: 'aborted' })
    expect(storage.writeFileChunk).toHaveBeenCalledTimes(1)
    expect(storage.deleteFile).toHaveBeenCalledWith({
      path: storage.writeFileChunk.mock.calls[0]![0].path,
    })
    expect(video.beginSession).not.toHaveBeenCalled()
    expect(video.cancelSession).not.toHaveBeenCalled()
  })

  it.each(['write', 'begin'])(
    'removes the soundtrack if %s fails before a session exists',
    async (stage) => {
      const { options, video, storage } = nativeExport()
      const failed = stage === 'write' ? storage.writeFileChunk : video.beginSession
      failed.mockRejectedValueOnce(new Error('failure'))
      await expect(
        exportFilm({ ...options, audio: soundtrack(new Float32Array(1)) }),
      ).rejects.toMatchObject({ code: 'failed', message: 'failure' })
      expect(storage.deleteFile).toHaveBeenCalledWith({
        path: storage.writeFileChunk.mock.calls[0]![0].path,
      })
      expect(video.cancelSession).not.toHaveBeenCalled()
    },
  )

  it('cancels even after the last frame and removes the soundtrack', async () => {
    const { options, controller, video, storage } = nativeExport()
    options.onProgress.mockImplementation((done: number, total: number) => {
      if (done === total) controller.abort()
    })
    await expect(
      exportFilm({ ...options, audio: soundtrack(new Float32Array(1)) }),
    ).rejects.toMatchObject({ code: 'aborted' })
    expect(video.finishSession).not.toHaveBeenCalled()
    expect(video.cancelSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session' })
    expect(storage.deleteFile).toHaveBeenCalledWith({
      path: video.beginSession.mock.calls[0]![0].outputPath,
    })
    expect(storage.deleteFile).toHaveBeenCalledWith({
      path: video.beginSession.mock.calls[0]![0].soundtrackPath,
    })
  })

  it('does not append a frame to a session cancelled during rendering', async () => {
    const { options, controller, video } = nativeExport()
    options.drawFrame.mockReset().mockImplementation(async () => {
      controller.abort()
      return true
    })
    await expect(exportFilm(options)).rejects.toMatchObject({ code: 'aborted' })
    expect(video.cancelSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session' })
    expect(video.appendFrame).not.toHaveBeenCalled()
    expect(video.finishSession).not.toHaveBeenCalled()
  })

  it.each(['exports/late.mp4', '', null])(
    'cancels a pending finish immediately and removes the late output for path %j',
    async (path) => {
      const { options, controller, video, storage } = nativeExport()
      let finish!: () => void
      video.finishSession.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = () => {
            if (path === null) reject(new Error('late failure'))
            else resolve({ path, size: 42 })
          }
        }),
      )
      const result = exportFilm(options)
      await flushPromises()
      expect(video.finishSession).toHaveBeenCalledOnce()
      const { outputPath } = video.beginSession.mock.calls[0]![0]
      controller.abort()
      expect(video.cancelSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session' })
      await expect(result).rejects.toMatchObject({ code: 'aborted' })
      expect(storage.deleteFile).toHaveBeenCalledWith({ path: outputPath })
      storage.deleteFile.mockClear()
      finish()
      await flushPromises()
      expect(storage.deleteFile).toHaveBeenCalledExactlyOnceWith({ path: path || outputPath })
    },
  )

  it('removes a failed output and detaches the session from subsequent aborts', async () => {
    const { options, controller, video, storage } = nativeExport()
    video.finishSession.mockRejectedValueOnce(new Error('mux failed'))
    await expect(exportFilm(options)).rejects.toMatchObject({
      code: 'failed',
      message: 'mux failed',
    })
    controller.abort()
    expect(video.cancelSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session' })
    expect(storage.deleteFile).toHaveBeenCalledExactlyOnceWith({
      path: video.beginSession.mock.calls[0]![0].outputPath,
    })
  })

  it('leaves a successful native export available if its old signal is aborted', async () => {
    const { options, controller, video, storage } = nativeExport()
    await exportFilm(options)
    controller.abort()
    expect(video.cancelSession).not.toHaveBeenCalled()
    expect(storage.deleteFile).not.toHaveBeenCalled()
  })

  it('preserves the original error even if cancellation and WAV cleanup fail', async () => {
    const { options, video, storage } = nativeExport()
    video.appendFrame.mockRejectedValueOnce(new Error('encoder failed'))
    video.cancelSession.mockRejectedValueOnce(new Error('cancel failed'))
    storage.deleteFile.mockRejectedValue(new Error('delete failed'))
    await expect(
      exportFilm({ ...options, audio: soundtrack(new Float32Array(1)) }),
    ).rejects.toMatchObject({ code: 'failed', message: 'encoder failed' })
    expect(options.onProgress).not.toHaveBeenCalled()
    expect(video.cancelSession).toHaveBeenCalledWith({ sessionId: 'session' })
    expect(storage.deleteFile).toHaveBeenCalledWith({
      path: video.beginSession.mock.calls[0]![0].soundtrackPath,
    })
  })

  it('preserves FilmExportError from the renderer', async () => {
    const { options, video } = nativeExport()
    const error = new FilmExportError('aborted')
    options.drawFrame.mockRejectedValueOnce(error)
    await expect(exportFilm(options)).rejects.toBe(error)
    expect(video.cancelSession).toHaveBeenCalledWith({ sessionId: 'session' })
  })

  it('keeps the unsupported browser result when neither encoder exists', async () => {
    const { options } = nativeExport()
    vi.stubGlobal('Capacitor', undefined)
    await expect(exportFilm(options)).rejects.toMatchObject({ code: 'unsupported' })
  })
})
