import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import type { ClipSound } from '../utils/filmAudio'
import { ClipFrames, decodeClipAudio, readClipSource } from '../utils/filmClipMedia'
import {
  alignClips,
  clipInPoint,
  distanceAtRideTime,
  pickClips,
  type AlignedClip,
  type FilmClipSource,
} from '../utils/filmClips'
import type { FilmEvent } from '../utils/filmEvents'
import type { FilmScript } from '../utils/filmScript'

export interface ClipEdits {
  /** Seconds added to every camera time. */
  offsetS: number
  /** Clip ids the user chose, or `null` to let the film pick. */
  picks: string[] | null
  /** In-point per clip id, in seconds. */
  inPoints: Record<string, number>
  /** Whether the clips' own sound is in the soundtrack. */
  audio: boolean
}

/**
 * The action-camera clips of one film: picked from this device (never uploaded), placed on the ride
 * by recording time, turned into film moments, and decoded for preview, export and the soundtrack.
 */
export function useFilmClips(options: {
  track: Ref<readonly AlignedTrackPoint[]>
  rideStartMs: Ref<number | null>
  timezone: Ref<string | null>
  edits: Ref<ClipEdits>
  /** Excerpt length the style asks for. */
  lengthS: Ref<number>
  /** How many clips fit the film by default. */
  defaultCount: Ref<number>
  /** Per-clip excerpt lengths the user set on the timeline. */
  lengthOverrides: Ref<Readonly<Record<string, number>>>
  frameSize: Ref<{ width: number; height: number }>
}) {
  const sources = shallowRef<FilmClipSource[]>([])
  const files = new Map<string, File>()
  const loading = ref(false)

  const rideDurationS = computed(() => {
    const pts = options.track.value
    return pts[pts.length - 1]?.timeS ?? 0
  })
  const aligned = computed<AlignedClip[]>(() =>
    options.rideStartMs.value === null
      ? []
      : alignClips(
          sources.value,
          options.rideStartMs.value,
          rideDurationS.value,
          options.edits.value.offsetS,
        ),
  )
  const chosen = computed<AlignedClip[]>(() => {
    const picks = options.edits.value.picks
    if (picks === null) return pickClips(aligned.value, options.defaultCount.value)
    return aligned.value.filter((c) => c.status === 'ok' && picks.includes(c.source.id))
  })
  const chosenIds = computed(() => new Set(chosen.value.map((c) => c.source.id)))

  function lengthOf(id: string): number {
    return options.lengthOverrides.value[`clip-${id}`] ?? options.lengthS.value
  }

  /** Film moments for the chosen clips, at the route position of each excerpt's first frame. */
  const events = computed<FilmEvent[]>(() =>
    chosen.value.map((clip) => {
      const inS = clipInPoint(
        clip,
        lengthOf(clip.source.id),
        rideDurationS.value,
        options.edits.value.inPoints[clip.source.id],
      )
      const rideTimeS = clip.rideStartS + inS
      return {
        id: `clip-${clip.source.id}`,
        kind: 'clip',
        distanceM: distanceAtRideTime(options.track.value, rideTimeS),
        value: null,
        clip: { clipId: clip.source.id, inS, rideTimeS },
      }
    }),
  )

  async function add(list: FileList | File[]): Promise<void> {
    loading.value = true
    try {
      const next = [...sources.value]
      for (const file of Array.from(list)) {
        if (!file.type.startsWith('video/') && !/\.(mp4|mov|m4v)$/i.test(file.name)) continue
        if (files.has(file.name)) continue
        try {
          next.push(await readClipSource(file, options.timezone.value))
          files.set(file.name, file)
        } catch {
          // Not a readable video: skipped.
        }
      }
      sources.value = next
    } finally {
      loading.value = false
    }
  }

  function clear(): void {
    for (const d of previewDecoders.values()) d.dispose()
    previewDecoders.clear()
    previewState.clear()
    for (const d of decoders.values()) d.dispose()
    decoders.clear()
    files.clear()
    sources.value = []
    sounds.value = []
  }

  // --- Preview: the same decoder at half size; the newest request wins and redraws when ready ---
  const previewDecoders = new Map<string, ClipFrames>()
  const previewState = new Map<
    string,
    { frame: CanvasImageSource | null; at: number; pending: boolean; wanted: number }
  >()
  function previewFrame(
    id: string,
    timestampS: number,
    onReady: () => void,
  ): { frame: CanvasImageSource; size: { width: number; height: number } } | null {
    const file = files.get(id)
    if (!file) return null
    let decoder = previewDecoders.get(id)
    if (!decoder) {
      const { width, height } = options.frameSize.value
      decoder = new ClipFrames(file, Math.round(width / 2), Math.round(height / 2))
      previewDecoders.set(id, decoder)
    }
    let state = previewState.get(id)
    if (!state) {
      state = { frame: null, at: -1, pending: false, wanted: timestampS }
      previewState.set(id, state)
    }
    state.wanted = timestampS
    const request = (d: ClipFrames, st: NonNullable<typeof state>) => {
      st.pending = true
      const t = st.wanted
      void d
        .frameAt(t)
        .then((frame) => {
          st.frame = frame
          st.at = t
        })
        .catch(() => undefined)
        .finally(() => {
          st.pending = false
          if (Math.abs(st.wanted - st.at) > 1 / 30) request(d, st)
          onReady()
        })
    }
    if (!state.pending && Math.abs(state.at - timestampS) > 1 / 30) request(decoder, state)
    const { width, height } = options.frameSize.value
    return state.frame
      ? { frame: state.frame, size: { width: width / 2, height: height / 2 } }
      : null
  }

  // --- Export: exact frames from the decoder ---
  const decoders = new Map<string, ClipFrames>()
  function exportFrames(id: string): ClipFrames | null {
    const file = files.get(id)
    if (!file) return null
    let d = decoders.get(id)
    if (!d) {
      d = new ClipFrames(file, options.frameSize.value.width, options.frameSize.value.height)
      decoders.set(id, d)
    }
    return d
  }
  watch(options.frameSize, () => {
    for (const d of [...decoders.values(), ...previewDecoders.values()]) d.dispose()
    decoders.clear()
    previewDecoders.clear()
    previewState.clear()
  })

  // --- Sound: each used clip's excerpt, placed where the script puts it ---
  const sounds = shallowRef<ClipSound[]>([])
  let soundToken = 0
  async function updateSounds(
    script: FilmScript | null,
    events: readonly FilmEvent[],
  ): Promise<void> {
    const token = ++soundToken
    if (!script || !options.edits.value.audio) {
      sounds.value = []
      return
    }
    const out: ClipSound[] = []
    for (const seg of script.segments) {
      if (seg.kind !== 'clip') continue
      const e = events.find((x) => x.id === seg.eventId)
      const file = e?.clip ? files.get(e.clip.clipId) : undefined
      const source = e?.clip ? sources.value.find((s) => s.id === e.clip!.clipId) : undefined
      if (!e?.clip || !file || !source?.hasAudio) continue
      const buffer = await decodeClipAudio(file, e.clip.inS, e.clip.inS + (seg.t1 - seg.t0)).catch(
        () => null,
      )
      if (token !== soundToken) return
      if (buffer) out.push({ t0: seg.t0, buffer })
    }
    sounds.value = out
  }

  onBeforeUnmount(clear)

  return {
    sources,
    aligned,
    chosen,
    chosenIds,
    events,
    loading,
    sounds,
    rideDurationS,
    add,
    clear,
    previewFrame,
    exportFrames,
    updateSounds,
    lengthOf,
  }
}
