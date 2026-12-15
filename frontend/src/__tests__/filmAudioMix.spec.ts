import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'

import { useFilmMusic } from '@/features/film/composables/useFilmMusic'
import { DUCK_LEVEL, mixSoundtrack } from '@/features/film/utils/filmAudio'

function buffer(duration: number): AudioBuffer {
  return { duration } as AudioBuffer
}

function clip(t0: number, duration: number) {
  return { t0, buffer: buffer(duration) }
}

function audioContext() {
  const gains: [number, number][][] = []
  const start = vi.fn<(time: number, offset?: number) => void>()
  const render = vi.fn<() => Promise<AudioBuffer>>(async () => buffer(10))
  const connect = (node: unknown) => node
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      createBufferSource = () => ({ connect, start })
      startRendering = render
      createGain() {
        const points: [number, number][] = []
        gains.push(points)
        const record = (value: number, time: number) => {
          if (points.length && time <= points[points.length - 1]![0]) {
            throw new DOMException('Out-of-order automation', 'NotSupportedError')
          }
          points.push([time, value])
        }
        return { connect, gain: { setValueAtTime: record, linearRampToValueAtTime: record } }
      }
    },
  )
  return { gains, start, render }
}

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

describe('mixSoundtrack', () => {
  const music = { buffer: buffer(10), durationS: 10, offsetS: 0, volume: 1 }

  it('merges overlapping clips and gaps up to two ramps into one ducking window', async () => {
    const { gains, start } = audioContext()
    const clips = [clip(4.25, 1), clip(3.5, 0.25), clip(1, 2), clip(2, 1.25), clip(8, 1)]
    await mixSoundtrack(music, clips, 10)
    expect(gains[1]).toEqual([
      [0, 1],
      [0.75, 1],
      [1, DUCK_LEVEL],
      [5.25, DUCK_LEVEL],
      [5.5, 1],
      [7.75, 1],
      [8, DUCK_LEVEL],
      [9, DUCK_LEVEL],
      [9.25, 1],
    ])
    expect(start).toHaveBeenCalledTimes(clips.length + 1)
  })

  it('clips fades to the audible interval, even for tiny clips at either boundary', async () => {
    const { gains, start } = audioContext()
    await mixSoundtrack(music, [clip(-0.5, 0.5625), clip(9.9375, 2), clip(10, 1), clip(5, 0)], 10)
    expect(gains[1]).toEqual([
      [0, DUCK_LEVEL],
      [0.0625, DUCK_LEVEL],
      [0.3125, 1],
      [9.6875, 1],
      [9.9375, DUCK_LEVEL],
      [10, DUCK_LEVEL],
    ])
    expect(gains.slice(2)).toEqual([
      [
        [0, 0],
        [0.03125, 1],
        [0.0625, 0],
      ],
      [
        [9.9375, 0],
        [9.96875, 1],
        [10, 0],
      ],
    ])
    expect(start).toHaveBeenCalledWith(0, 0.5)
    expect(start).toHaveBeenCalledTimes(3)
  })

  it('skips an empty render if no clip intersects the film', async () => {
    const { render } = audioContext()
    await expect(
      mixSoundtrack(null, [clip(-3, 1), clip(5, 0), clip(10, 2)], 10),
    ).resolves.toBeNull()
    expect(render).not.toHaveBeenCalled()
  })
})

describe('useFilmMusic', () => {
  it('drops the current mix on dismissal and rebuilds clip sound without the failed track', async () => {
    const { render } = audioContext()
    vi.stubGlobal(
      'AudioContext',
      class {
        async decodeAudioData() {
          throw new Error('invalid audio')
        }
        close() {}
      },
    )
    let music!: ReturnType<typeof useFilmMusic>
    mount({
      setup() {
        music = useFilmMusic(ref(10), ref(0), ref(1), ref([clip(0, 1)]))
        return () => null
      },
    })
    await music.ensureMixed()
    expect(music.mixed.value).toBeTruthy()
    await music.load(new File([], 'broken.wav'))
    expect(music.error.value).toBe(true)
    music.clear()
    expect(music.error.value).toBe(false)
    expect(music.mixed.value).toBeNull()
    await music.ensureMixed()
    expect(render).toHaveBeenCalledTimes(2)
    expect(music.mixed.value).toBeTruthy()
  })

  it('clears the mix immediately and keeps a later decode error across duration edits', async () => {
    audioContext()
    const decode = vi.fn<AudioContext['decodeAudioData']>().mockResolvedValue({
      duration: 10,
      sampleRate: 48000,
      numberOfChannels: 0,
      length: 0,
    } as AudioBuffer)
    vi.stubGlobal(
      'AudioContext',
      class {
        decodeAudioData = decode
        close() {}
      },
    )
    const duration = ref(10)
    let music!: ReturnType<typeof useFilmMusic>
    mount({
      setup() {
        music = useFilmMusic(duration, ref(0), ref(1))
        return () => null
      },
    })
    await music.load(new File([], 'music.wav'))
    await music.ensureMixed()
    expect(music.mixed.value).toBeTruthy()
    music.clear()
    expect(music.mixed.value).toBeNull()
    expect(music.trackDurationS.value).toBe(0)
    expect(music.fileName.value).toBeNull()
    expect(music.grid.value).toBeNull()
    decode.mockRejectedValueOnce(new Error('invalid audio'))
    await music.load(new File([], 'bad.wav'))
    expect(music.error.value).toBe(true)
    duration.value = 20
    await music.ensureMixed()
    expect(music.error.value).toBe(true)
    music.clear()
    await music.ensureMixed()
    expect(music.error.value).toBe(false)
    expect(music.mixed.value).toBeNull()
  })

  it('only clears the mix and reports an offline render failure for the latest request', async () => {
    const { render } = audioContext()
    let reject!: (error: Error) => void
    render.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)))
    const duration = ref(10)
    const onError = vi.fn<(error: unknown) => void>()
    let music!: ReturnType<typeof useFilmMusic>
    mount(
      {
        setup() {
          music = useFilmMusic(duration, ref(0), ref(1), ref([clip(0, 1)]))
          return () => null
        },
      },
      { global: { config: { errorHandler: onError } } },
    )
    duration.value = 12
    await flushPromises()
    reject(new Error('outdated'))
    await flushPromises()
    expect(music.mixed.value).toBeTruthy()
    expect(music.error.value).toBe(false)
    render.mockRejectedValueOnce(new Error('rendering failed'))
    duration.value = 15
    await flushPromises()
    expect(music.mixed.value).toBeNull()
    expect(music.error.value).toBe(true)
    let finish!: (audio: AudioBuffer) => void
    render.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    duration.value = 20
    const ready = vi.fn<() => void>()
    const exporting = music.ensureMixed().then(ready)
    await flushPromises()
    expect(ready).not.toHaveBeenCalled()
    const audio = buffer(20)
    finish(audio)
    await exporting
    expect(music.mixed.value).toBe(audio)
    expect(music.error.value).toBe(false)
    render.mockRejectedValueOnce(new Error('rendering failed'))
    duration.value = 30
    await music.ensureMixed()
    expect(music.error.value).toBe(true)
    music.clear()
    expect(music.error.value).toBe(false)
    expect(onError).not.toHaveBeenCalled()
  })
})
