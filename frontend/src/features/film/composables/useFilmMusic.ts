import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'

import {
  detectBeats,
  filmBeats,
  mixSoundtrack,
  toMono,
  type BeatGrid,
  type ClipSound,
} from '../utils/filmAudio'

/**
 * The film's sound: a music file the user picks (decoded locally, never uploaded), its beat grid,
 * and the soundtrack (music plus the clips' own sound) mixed to the film's length and played in step
 * with the preview.
 *
 * @param durationS - Film length.
 * @param offsetS - Where in the music the film starts.
 * @param volume - Music volume, 0–1.
 * @param clipSounds - The clips' own sound on the film's clock.
 */
export function useFilmMusic(
  durationS: Ref<number>,
  offsetS: Ref<number>,
  volume: Ref<number>,
  clipSounds: Ref<readonly ClipSound[]> = ref([]),
) {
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
    fileName.value = null
  }

  watch(
    [source, durationS, offsetS, volume, clipSounds],
    async () => {
      const token = ++mixToken
      const buffer = source.value
      try {
        const result = await mixSoundtrack(
          buffer
            ? { buffer, offsetS: offsetS.value, durationS: durationS.value, volume: volume.value }
            : null,
          clipSounds.value,
          durationS.value,
        )
        if (token === mixToken) mixed.value = result
      } catch {
        if (token === mixToken) {
          mixed.value = null
          error.value = true
        }
      }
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
    mixToken += 1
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
