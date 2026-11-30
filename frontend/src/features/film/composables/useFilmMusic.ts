import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'

import { detectBeats, filmBeats, mixFilmAudio, toMono, type BeatGrid } from '../utils/filmAudio'

/**
 * The film's music: a file the user picks (decoded locally, never uploaded), its beat grid, the
 * soundtrack mixed to the film's length, and playback in step with the preview.
 *
 * @param durationS - Film length.
 * @param offsetS - Where in the track the film starts.
 * @param volume - 0–1.
 */
export function useFilmMusic(durationS: Ref<number>, offsetS: Ref<number>, volume: Ref<number>) {
  const fileName = ref<string | null>(null)
  const decoding = ref(false)
  const error = ref(false)
  const source = shallowRef<AudioBuffer | null>(null)
  const grid = shallowRef<BeatGrid | null>(null)
  const mixed = shallowRef<AudioBuffer | null>(null)
  let ctx: AudioContext | null = null
  let node: AudioBufferSourceNode | null = null
  let mixToken = 0

  const trackDurationS = computed(() => source.value?.duration ?? 0)
  const beats = computed(() =>
    grid.value ? filmBeats(grid.value, offsetS.value, durationS.value) : [],
  )

  function audioContext(): AudioContext {
    ctx ??= new AudioContext()
    return ctx
  }

  async function load(file: File): Promise<void> {
    stop()
    decoding.value = true
    error.value = false
    try {
      const buffer = await audioContext().decodeAudioData(await file.arrayBuffer())
      source.value = buffer
      grid.value = detectBeats(toMono(buffer), buffer.sampleRate)
      fileName.value = file.name
    } catch {
      error.value = true
    } finally {
      decoding.value = false
    }
  }

  function clear(): void {
    stop()
    source.value = null
    grid.value = null
    mixed.value = null
    fileName.value = null
  }

  watch(
    [source, durationS, offsetS, volume],
    async () => {
      const token = ++mixToken
      const buffer = source.value
      if (!buffer) {
        mixed.value = null
        return
      }
      const result = await mixFilmAudio(buffer, {
        offsetS: offsetS.value,
        durationS: durationS.value,
        volume: volume.value,
      })
      if (token === mixToken) mixed.value = result
    },
    { immediate: true },
  )

  /** Plays the soundtrack from film time `t`. */
  function playFrom(t: number): void {
    stop()
    const buffer = mixed.value
    if (!buffer) return
    const audio = audioContext()
    void audio.resume()
    node = audio.createBufferSource()
    node.buffer = buffer
    node.connect(audio.destination)
    node.start(0, Math.min(Math.max(0, t), buffer.duration))
  }

  function stop(): void {
    try {
      node?.stop()
    } catch {
      // Already stopped.
    }
    node?.disconnect()
    node = null
  }

  onBeforeUnmount(() => {
    stop()
    void ctx?.close()
  })

  return {
    fileName,
    decoding,
    error,
    grid,
    beats,
    mixed,
    trackDurationS,
    load,
    clear,
    playFrom,
    stop,
  }
}
