import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { deleteClips, loadClips, saveClips, type StoredClip } from '../services/clipStore'
import type { ClipSound } from '../utils/filmAudio'
import { ClipFrames, clipSourceId, decodeClipAudio, readClipSource } from '../utils/filmClipMedia'
import {
  alignClips,
  clipInPoint,
  clipWindow,
  defaultClipLength,
  distanceAtRideTime,
  parseHighlightManifest,
  pickClips,
  withHighlight,
  type AlignedClip,
  type FilmClipSource,
  type HighlightClip,
  type HighlightManifest,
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

/** Whether a picked file is a video the film can read. */
function isVideo(file: File): boolean {
  return file.type.startsWith('video/') || /\.(mp4|mov|m4v)$/i.test(file.name)
}

/** Whether a picked file may be a VeloCut highlight manifest (its content decides). */
function isManifest(file: File): boolean {
  return /\.json$/i.test(file.name)
}

/** The highlight manifests among picked files; one that does not parse is skipped. */
async function readManifests(files: readonly File[]): Promise<HighlightManifest[]> {
  const out: HighlightManifest[] = []
  for (const file of files.filter(isManifest)) {
    try {
      const manifest = parseHighlightManifest(JSON.parse(await file.text()))
      if (manifest) out.push(manifest)
    } catch {
      // Not JSON: skipped.
    }
  }
  return out
}

/**
 * The action-camera clips of one film: picked from this device (never uploaded), placed on the ride
 * by recording time, turned into film moments, and decoded for preview, export and the soundtrack.
 * Signed-in editors can reopen their own clips. Guest clips only live on the current page.
 */
export function useFilmClips(options: {
  /** The editing account, which can differ from the ride owner. */
  accountId: Ref<string | null>
  activityId: Ref<string | null>
  track: Ref<readonly AlignedTrackPoint[]>
  rideStartMs: Ref<number | null>
  timezone: Ref<string | null>
  edits: Ref<ClipEdits>
  /** Excerpt length the style asks for. */
  lengthS: Ref<number>
  /** Seconds the film has for clips by default. */
  budgetS: Ref<number>
  /** Per-clip excerpt lengths the user set on the timeline. */
  lengthOverrides: Ref<Readonly<Record<string, number>>>
  frameSize: Ref<{ width: number; height: number }>
}) {
  const sources = shallowRef<FilmClipSource[]>([])
  const files = new Map<string, File>()
  const loading = ref(false)
  /** Set when the clips could not be kept in this browser; the film works on without. */
  const storeFailed = ref(false)
  const storageKey = computed(() => {
    const user = options.accountId.value
    const ride = options.activityId.value
    return user && ride ? user + ':' + ride : null
  })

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
  const sourcesById = computed(() => new Map(sources.value.map((s) => [s.id, s])))
  const nameCounts = computed(() => {
    const counts = new Map<string, number>()
    for (const s of sources.value) counts.set(s.name, (counts.get(s.name) ?? 0) + 1)
    return counts
  })
  /** Legacy pre-`clipSourceId` key (`file.name`) when that filename is unique among loaded clips. */
  function legacyKeyFor(source: FilmClipSource | undefined): string | null {
    return source && nameCounts.value.get(source.name) === 1 ? source.name : null
  }

  function editedLength(id: string): number | undefined {
    const override = options.lengthOverrides.value[`clip-${id}`]
    if (override !== undefined) return override
    const legacy = legacyKeyFor(sourcesById.value.get(id))
    return legacy !== null ? options.lengthOverrides.value[`clip-${legacy}`] : undefined
  }
  function savedInPoint(source: FilmClipSource): number | undefined {
    const legacy = legacyKeyFor(source)
    return (
      options.edits.value.inPoints[source.id] ??
      (legacy !== null ? options.edits.value.inPoints[legacy] : undefined)
    )
  }
  /** How long a clip plays: the user's length, else its default. */
  function requestedLength(id: string): number {
    const override = editedLength(id)
    if (override !== undefined) return override
    const source = sourcesById.value.get(id)
    return source
      ? defaultClipLength(source, options.lengthS.value, options.budgetS.value)
      : options.lengthS.value
  }

  const windows = computed(
    () => new Map(aligned.value.map((c) => [c.source.id, clipWindow(c, rideDurationS.value)])),
  )
  function lengthOf(id: string) {
    const window = windows.value.get(id)
    const requested = requestedLength(id)
    return window ? Math.min(requested, window.last - window.first) : requested
  }

  const chosen = computed<AlignedClip[]>(() => {
    const picks = options.edits.value.picks
    if (picks === null) {
      // The available window or a manual trim can be shorter than the template excerpt.
      return pickClips(aligned.value, aligned.value.length, {
        seconds: options.budgetS.value,
        lengthOf: (c) => lengthOf(c.source.id),
        edited: (c) =>
          editedLength(c.source.id) !== undefined || savedInPoint(c.source) !== undefined,
      })
    }
    return aligned.value.filter((c) => {
      if (c.status !== 'ok') return false
      if (picks.includes(c.source.id)) return true
      const legacy = legacyKeyFor(c.source)
      return legacy !== null && picks.includes(legacy)
    })
  })
  const chosenIds = computed(() => new Set(chosen.value.map((c) => c.source.id)))

  /** Bound even manual hold lengths to the part of the recording inside this ride. */
  const holdDefaults = computed<Record<string, number>>(() =>
    Object.fromEntries(chosen.value.map((c) => [`clip-${c.source.id}`, lengthOf(c.source.id)])),
  )

  /** Film moments for the chosen clips, at the route position of each excerpt's first frame. */
  const events = computed<FilmEvent[]>(() =>
    chosen.value.map((clip) => {
      // A highlight is already cut to its shot: it plays from the start unless the user moves it.
      const savedIn = savedInPoint(clip.source)
      const inS = clipInPoint(
        clip,
        lengthOf(clip.source.id),
        rideDurationS.value,
        savedIn ?? (clip.source.highlight ? 0 : undefined),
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

  /** Highlight entries by file name, from every manifest picked or imported so far. */
  const highlightsByName = new Map<string, HighlightClip>()

  /**
   * Reads videos into the film. A VeloCut `highlights.json` among them, or `highlights` given with
   * them, marks the matching clips as highlights, including clips added before it.
   *
   * @param list - Picked files: videos, and optionally VeloCut manifests.
   * @param highlights - Highlight entries that came with the files from elsewhere.
   * @param keep - Whether to keep the new and newly marked clips in this browser.
   */
  async function addFiles(
    list: readonly File[],
    highlights: readonly HighlightClip[],
    keep: boolean,
  ): Promise<void> {
    const token = mediaToken
    const manifests = await readManifests(list)
    if (token !== mediaToken) return
    for (const c of [...manifests.flatMap((m) => m.clips), ...highlights]) {
      highlightsByName.set(c.filename, c)
    }
    const changed: StoredClip[] = []
    const next = sources.value.map((s) => {
      const highlight = highlightsByName.get(s.name)
      if (s.highlight || !highlight) return s
      changed.push({ file: files.get(s.id)!, highlight })
      return withHighlight(s, highlight)
    })
    for (const file of list) {
      const id = clipSourceId(file)
      if (!isVideo(file) || files.has(id)) continue
      try {
        const source = await readClipSource(file, options.timezone.value)
        if (token !== mediaToken) return
        const highlight = highlightsByName.get(file.name) ?? null
        next.push(highlight ? withHighlight(source, highlight) : source)
        files.set(source.id, file)
        changed.push({ file, highlight })
      } catch {
        // Not a readable video: skipped.
      }
    }
    if (token !== mediaToken) return
    sources.value = next
    if (keep) await keepClips(changed)
  }

  async function keepClips(list: readonly StoredClip[]): Promise<void> {
    const id = storageKey.value
    if (!id || list.length === 0 || storeFailed.value) return
    try {
      await saveClips(id, list)
    } catch {
      // Out of room, or no IndexedDB (private window): the film works on, the clips are not kept.
      if (id === storageKey.value) storeFailed.value = true
    }
  }

  /**
   * Adds picked files to the film and keeps them in this browser.
   *
   * @param list - Videos, and optionally a VeloCut `highlights.json`.
   * @param manifest - A VeloCut manifest describing the videos, when they came from the bridge.
   */
  async function add(list: FileList | File[], manifest: HighlightManifest | null = null) {
    const request = mediaToken
    loading.value = true
    try {
      await addFiles(Array.from(list), manifest?.clips ?? [], true)
    } finally {
      if (request === mediaToken) loading.value = false
    }
  }

  /** Brings back the clips kept for the activity, once per activity. */
  let mediaToken = 0
  let soundToken = 0
  async function restore(id: string): Promise<void> {
    const request = mediaToken
    loading.value = true
    try {
      const kept = await loadClips(id)
      if (request !== mediaToken || storageKey.value !== id) return
      await addFiles(
        kept.map((k) => k.file),
        kept.flatMap((k) => (k.highlight ? [k.highlight] : [])),
        false,
      )
    } catch {
      // Nothing kept, or no IndexedDB: the film starts without clips.
    } finally {
      if (request === mediaToken) loading.value = false
    }
  }
  watch(
    [options.accountId, options.activityId, () => options.rideStartMs.value !== null],
    ([, , ready], previous) => {
      if (previous.length) {
        dispose()
        loading.value = false
        storeFailed.value = false
      }
      if (storageKey.value && ready) void restore(storageKey.value)
    },
    { immediate: true, flush: 'sync' },
  )

  /** Removes every clip from the film and from this browser. */
  async function clear(): Promise<void> {
    dispose()
    const id = storageKey.value
    if (!id) return
    try {
      await deleteClips(id)
    } catch {
      // No IndexedDB: nothing was kept.
    }
  }

  /** Releases the decoders and forgets the clips in memory (kept clips stay in the browser). */
  function dispose(): void {
    mediaToken += 1
    soundToken += 1
    disposeFrames()
    files.clear()
    highlightsByName.clear()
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
          if (previewState.get(id) !== st) return
          if (Math.abs(st.wanted - t) > 1 / 30) request(d, st)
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

  /** Releases the full-resolution decoders once encoding ends, keeping the preview available. */
  function disposeExportFrames(): void {
    for (const d of decoders.values()) d.dispose()
    decoders.clear()
  }

  function disposeFrames(): void {
    disposeExportFrames()
    for (const d of previewDecoders.values()) d.dispose()
    previewDecoders.clear()
    previewState.clear()
  }
  watch(options.frameSize, disposeFrames)

  // --- Sound: each used clip's excerpt, placed where the script puts it ---
  const sounds = shallowRef<ClipSound[]>([])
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

  onBeforeUnmount(dispose)

  return {
    fileFor: (id: string) => files.get(id),
    windows,
    sources,
    aligned,
    chosen,
    chosenIds,
    events,
    holdDefaults,
    loading,
    storeFailed,
    sounds,
    rideDurationS,
    add,
    clear,
    previewFrame,
    exportFrames,
    disposeExportFrames,
    updateSounds,
    lengthOf,
  }
}
