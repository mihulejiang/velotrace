import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  triggerRef,
  watch,
  type Ref,
} from 'vue'
import { useI18n } from 'vue-i18n'

import { useToasts } from '@/composables/useToasts'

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
  const decodeFailed = ref(false)
  const mixFailed = ref(false)
  const error = computed(() => decodeFailed.value || mixFailed.value)
  const source = shallowRef<AudioBuffer | null>(null)
  const grid = shallowRef<BeatGrid | null>(null)
  const mixed = shallowRef<AudioBuffer | null>(null)
  let ctx: AudioContext | null = null
  let node: AudioBufferSourceNode | null = null
  let mixToken = 0
  let loadToken = 0
  let pendingMix: Promise<void>

  const trackDurationS = computed(() => source.value?.duration ?? 0)
  const beats = computed(() =>
    grid.value ? filmBeats(grid.value, offsetS.value, durationS.value) : [],
  )

  function audioContext(): AudioContext {
    ctx ??= new AudioContext()
    return ctx
  }

  async function load(file: File): Promise<void> {
    const request = ++loadToken
    stop()
    decoding.value = true
    decodeFailed.value = false
    mixFailed.value = false
    try {
      const buffer = await audioContext().decodeAudioData(await file.arrayBuffer())
      if (request !== loadToken) return
      source.value = buffer
      grid.value = detectBeats(toMono(buffer), buffer.sampleRate)
      fileName.value = file.name
    } catch {
      if (request === loadToken) decodeFailed.value = true
    } finally {
      if (request === loadToken) decoding.value = false
    }
  }

  function clear(): void {
    stop()
    loadToken++
    decoding.value = false
    decodeFailed.value = false
    mixFailed.value = false
    mixToken += 1
    mixed.value = null
    // A failed first selection leaves source null. Rebuild any clip audio in that case too.
    if (!source.value && clipSounds.value.length) triggerRef(source)
    source.value = null
    grid.value = null
    fileName.value = null
  }

  async function remix(): Promise<void> {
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
      if (token === mixToken) {
        mixed.value = result
        mixFailed.value = false
      }
    } catch {
      if (token === mixToken) {
        mixed.value = null
        mixFailed.value = true
      }
    }
  }

  watch(
    [source, durationS, offsetS, volume, clipSounds],
    () => {
      pendingMix = remix()
    },
    { immediate: true },
  )

  /** Waits for queued edits and any newer mix started while rendering. */
  async function ensureMixed(): Promise<void> {
    await nextTick()
    let current: Promise<void>
    do {
      current = pendingMix
      await current
    } while (current !== pendingMix)
  }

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
    loadToken++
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
    ensureMixed,
    clear,
    playFrom,
    stop,
  }
}

/**
 * Reports late audio failures in the editor and once per blocked export.
 *
 * @param music - The editor's soundtrack.
 * @param exporting - Whether an export is in progress.
 * @returns A check that waits for the soundtrack before encoding.
 */
export function useFilmMusicExport(
  music: ReturnType<typeof useFilmMusic>,
  exporting: Ref<boolean>,
) {
  const { t } = useI18n()
  const toasts = useToasts()
  const reportFailure = () => toasts.error(t('film.music.decodeFailed'))
  watch(music.error, (failed) => {
    if (failed && !exporting.value) reportFailure()
  })
  return async (): Promise<boolean> => {
    await music.ensureMixed()
    if (music.error.value) reportFailure()
    return !music.error.value
  }
}
