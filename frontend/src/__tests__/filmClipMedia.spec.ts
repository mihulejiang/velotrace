import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { InputDisposedError } from 'mediabunny'

import { useFilmClips } from '@/features/film/composables/useFilmClips'
import { ClipFrames } from '@/features/film/utils/filmClipMedia'

const video = { canDecode: async () => true }
const track = vi.fn<() => Promise<typeof video>>(async () => video)
const release = vi.fn<() => void>()
const createSink = vi.fn<() => void>()
const getCanvas = vi.fn<() => Promise<{ canvas: HTMLCanvasElement }>>(async () => ({
  canvas: document.createElement('canvas'),
}))

vi.mock('mediabunny', () => ({
  ALL_FORMATS: [],
  InputDisposedError: class extends Error {},
  BlobSource: class {},
  Input: class {
    getMetadataTags = async () => ({})
    computeDuration = async () => 3
    getPrimaryVideoTrack = track
    getPrimaryAudioTrack = async () => null
    dispose = release
  },
  CanvasSink: class {
    constructor() {
      createSink()
    }
    getCanvas = getCanvas
  },
}))

enableAutoUnmount(afterEach)
afterEach(() => vi.clearAllMocks())

describe('ClipFrames', () => {
  it('does not open a sink when track lookup finishes after disposal', async () => {
    let resolve!: (value: typeof video) => void
    track.mockReturnValueOnce(new Promise((done) => (resolve = done)))
    const frames = new ClipFrames(new Blob(), 1920, 1080)
    const pending = frames.frameAt(0)
    frames.dispose()
    expect(release).toHaveBeenCalledOnce()
    resolve(video)
    await expect(pending).resolves.toBeNull()
    expect(createSink).not.toHaveBeenCalled()
  })

  it('stops reading an initialized sink after disposal', async () => {
    const frames = new ClipFrames(new Blob(), 1920, 1080)
    await expect(frames.frameAt(0)).resolves.toBeInstanceOf(HTMLCanvasElement)
    frames.dispose()
    await expect(frames.frameAt(1)).resolves.toBeNull()
    expect(getCanvas).toHaveBeenCalledOnce()
  })

  it('treats cancellation of pending input reads as disposal', async () => {
    track.mockRejectedValueOnce(new InputDisposedError())
    const frames = new ClipFrames(new Blob(), 1920, 1080)
    const pending = frames.frameAt(0)
    frames.dispose()
    await expect(pending).resolves.toBeNull()
    expect(createSink).not.toHaveBeenCalled()
  })

  it('distinguishes an interrupted frame read from an actual decoder failure', async () => {
    const frames = new ClipFrames(new Blob(), 1920, 1080)
    getCanvas.mockRejectedValueOnce(new Error('decode failed'))
    await expect(frames.frameAt(0)).rejects.toThrow('decode failed')
    let reject!: (error: Error) => void
    getCanvas.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)))
    const pending = frames.frameAt(1)
    await flushPromises()
    frames.dispose()
    reject(new InputDisposedError())
    await expect(pending).resolves.toBeNull()
  })
})

describe('useFilmClips', () => {
  it('releases only export frames between exports and all remaining frames on unmount', async () => {
    let clips!: ReturnType<typeof useFilmClips>
    const view = mount({
      setup() {
        clips = useFilmClips({
          accountId: ref(null),
          activityId: ref(null),
          track: ref([]),
          rideStartMs: ref(null),
          timezone: ref(null),
          edits: ref({ offsetS: 0, picks: null, inPoints: {}, audio: false }),
          lengthS: ref(3),
          budgetS: ref(10),
          lengthOverrides: ref({}),
          frameSize: ref({ width: 1920, height: 1080 }),
        })
        return () => null
      },
    })
    await clips.add([new File([], 'a.mp4'), new File([], 'b.mp4')])
    const ids = clips.sources.value.map((source) => source.id)
    expect(ids).toHaveLength(2)
    release.mockClear()
    const decoders = ids.map((id) => clips.exportFrames(id))
    const id = ids[0]!
    expect(clips.exportFrames(id)).toBe(decoders[0])
    clips.previewFrame(id, 1, () => {})
    await flushPromises()
    clips.disposeExportFrames()
    expect(release).toHaveBeenCalledTimes(2)
    expect(clips.previewFrame(id, 1, () => {})?.frame).toBeInstanceOf(HTMLCanvasElement)
    expect(clips.exportFrames(id)).not.toBe(decoders[0])
    view.unmount()
    expect(release).toHaveBeenCalledTimes(4)
    clips.disposeExportFrames()
    expect(release).toHaveBeenCalledTimes(4)
  })
})
