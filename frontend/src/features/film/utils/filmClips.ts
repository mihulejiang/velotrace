/**
 * Action-camera clips in the film. A clip is placed on the ride by its recording time; the film
 * shows a short excerpt of it at that point, with the dashboard following the real telemetry.
 */
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { indexAtTime } from '@/features/activities/utils/playback'
import { parseFixedUtcOffsetMinutes } from '@/utils/datetime'

import { CLIP_OFFSET_RANGE_S } from './filmEdits'
import { FILM_TIME_EPSILON_S, HOLD_RANGE_S } from './filmStyle'

/** A video file the user picked, as read from its container. */
export interface FilmClipSource {
  /** Stable id: the file name (recording names are unique per camera). */
  id: string
  name: string
  /** Recording start, epoch ms (UTC), or `null` when the file does not say. */
  startMs: number | null
  durationS: number
  width: number
  height: number
  hasAudio: boolean
  /** Whether this browser can decode the video. */
  decodable: boolean
  /** The shot VeloCut cut this file to, when it came from a VeloCut highlight export. */
  highlight?: HighlightClip | null
}

/** One clip of a VeloCut highlight export (`highlights.json`): a file already cut to one shot. */
export interface HighlightClip {
  /** VeloCut's id of the chosen shot. */
  shotId: string
  /** File name of the exported clip. */
  filename: string
  /** Length of the clip in seconds, or `null` when the manifest does not say. */
  durationS: number | null
  /** When the shot was recorded, epoch ms (UTC), or `null` when the manifest does not say. */
  recordedAtMs: number | null
}

/** A VeloCut highlight export manifest (`format: velocut.highlight-clips`, version 1). */
export interface HighlightManifest {
  /** VeloCut episode the clips were exported from. */
  episodeName: string
  /** The VeloTrace activity the episode is linked to, or `null`. */
  activityId: string | null
  /** The exported clips. */
  clips: HighlightClip[]
}

/**
 * Longest a VeloCut highlight plays in the film by default, in seconds: the longest hold the
 * timeline allows, so a curated shot plays whole up to that and the user can still trim it there.
 */
export const HIGHLIGHT_MAX_S = HOLD_RANGE_S[1]

const MANIFEST_FORMAT = 'velocut.highlight-clips'

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function optionalTime(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Reads a VeloCut `highlights.json`.
 *
 * @param data - The parsed JSON.
 * @returns The manifest, or `null` when it is not a version-1 VeloCut highlight manifest.
 */
export function parseHighlightManifest(data: unknown): HighlightManifest | null {
  if (!data || typeof data !== 'object') return null
  const raw = data as Record<string, unknown>
  if (raw.format !== MANIFEST_FORMAT || raw.format_version !== 1 || !Array.isArray(raw.clips)) {
    return null
  }
  const clips: HighlightClip[] = []
  for (const item of raw.clips as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const c = item as Record<string, unknown>
    if (typeof c.filename !== 'string' || !c.filename) continue
    clips.push({
      shotId: typeof c.shot_id === 'string' ? c.shot_id : String(c.shot_id ?? ''),
      filename: c.filename,
      durationS: optionalNumber(c.duration_sec),
      recordedAtMs: optionalTime(c.recorded_at),
    })
  }
  return {
    episodeName: typeof raw.episode_name === 'string' ? raw.episode_name : '',
    activityId:
      typeof raw.velotrace_activity_id === 'string' && raw.velotrace_activity_id
        ? raw.velotrace_activity_id
        : null,
    clips,
  }
}

/**
 * Marks a clip as a VeloCut highlight: its recording start becomes the manifest's `recorded_at`
 * (to the millisecond, where the container only keeps whole seconds), else stays as read.
 *
 * @param source - The clip as read from its file.
 * @param highlight - The manifest entry for this file.
 * @returns The clip with its highlight.
 */
export function withHighlight(source: FilmClipSource, highlight: HighlightClip): FilmClipSource {
  return { ...source, startMs: highlight.recordedAtMs ?? source.startMs, highlight }
}

/** A clip placed on the ride. */
export interface AlignedClip {
  source: FilmClipSource
  /** Seconds since the ride started at which the recording starts (after the clock offset). */
  rideStartS: number
  status: 'ok' | 'outside' | 'noTime' | 'undecodable'
}

/**
 * Recording start from a camera file name like `VID_20261128_111830_242.mp4` (Insta360, many phones),
 * read as wall-clock time in `timezone`.
 *
 * @returns Epoch ms, or `null` when the name carries no date and time.
 */
export function startFromFileName(name: string, timezone: string | null): number | null {
  const m = /(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/.exec(name)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m.map(Number) as number[]
  const asUtc = Date.UTC(y!, mo! - 1, d!, h!, mi!, s!)
  if (!Number.isFinite(asUtc)) return null
  const offset = parseFixedUtcOffsetMinutes(timezone)
  if (offset !== null) return asUtc - offset * 60_000
  // The offset of `timezone` at that moment: format the UTC instant there and compare.
  const zone = timezone ?? 'UTC'
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(asUtc))
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
    const shown = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    )
    return asUtc - (shown - asUtc)
  } catch {
    return asUtc
  }
}

/**
 * Places clips on the ride: the recording start, shifted by the camera's clock offset, relative to
 * the ride start. A clip that does not overlap the ride, has no time, or cannot be decoded is kept
 * with a status saying why, so the list can show it.
 *
 * @param sources - Picked clips.
 * @param rideStartMs - Epoch ms of the first track sample.
 * @param rideDurationS - Seconds from the first to the last track sample.
 * @param offsetS - Seconds to add to every camera time (camera clock behind = positive); not applied to
 *   VeloCut highlights, whose times are already on the ride's clock.
 * @returns Clips in recording order.
 */
export function alignClips(
  sources: readonly FilmClipSource[],
  rideStartMs: number,
  rideDurationS: number,
  offsetS: number,
): AlignedClip[] {
  return sources
    .map((source): AlignedClip => {
      if (source.startMs === null) return { source, rideStartS: 0, status: 'noTime' }
      // VeloCut already synced a highlight's time to the ride (its sync offset is in `recorded_at`
      // and the file's creation time), so the camera clock offset would count twice.
      const clockS = source.highlight ? 0 : offsetS
      const rideStartS = (source.startMs - rideStartMs) / 1000 + clockS
      const outside = rideStartS + source.durationS <= 0 || rideStartS >= rideDurationS
      if (!source.decodable) return { source, rideStartS, status: 'undecodable' }
      return { source, rideStartS, status: outside ? 'outside' : 'ok' }
    })
    .sort((a, b) => a.rideStartS - b.rideStartS)
}

/**
 * A pair of matching instants fixes the camera clock against the original recording timestamp.
 * @returns Absolute offset in seconds, or null when it cannot be applied to this source.
 */
export function cameraOffset(
  source: FilmClipSource,
  rideStartMs: number,
  frameS: number,
  rideS: number,
): number | null {
  if (
    source.highlight ||
    source.startMs === null ||
    frameS < 0 ||
    frameS > source.durationS ||
    rideS < 0
  )
    return null
  const shift = Math.round((rideS - frameS - (source.startMs - rideStartMs) / 1000) * 1000) / 1000
  return shift >= CLIP_OFFSET_RANGE_S[0] && shift <= CLIP_OFFSET_RANGE_S[1] ? shift : null
}

/** In-file times that actually overlap this ride or excerpt. */
export function clipWindow(clip: AlignedClip, durationS: number) {
  const first = Math.max(0, -clip.rideStartS)
  return {
    first,
    last: Math.max(first, Math.min(clip.source.durationS, durationS - clip.rideStartS)),
  }
}

/** Distance along the route at a ride time (seconds since the first sample). */
export function distanceAtRideTime(points: readonly AlignedTrackPoint[], timeS: number): number {
  const idx = indexAtTime(points, timeS)
  if (idx === null) return 0
  const i = Math.floor(idx)
  const a = points[i]!
  const b = points[Math.min(points.length - 1, i + 1)]!
  return a.distanceM + (b.distanceM - a.distanceM) * (idx - i)
}

/**
 * Where an excerpt of `lengthS` starts within a clip: the requested in-point, else centred, kept
 * inside the clip and inside the ride.
 */
export function clipInPoint(
  clip: AlignedClip,
  lengthS: number,
  rideDurationS: number,
  requested?: number,
): number {
  const len = Math.min(lengthS, clip.source.durationS)
  const { first: fromRide, last: toRide } = clipWindow(clip, rideDurationS)
  const latest = Math.max(fromRide, toRide - len)
  const wanted = requested ?? (clip.source.durationS - len) / 2
  return Math.min(latest, Math.max(fromRide, wanted))
}

/**
 * How long a clip plays in the film by default. A VeloCut highlight plays whole, up to
 * {@link HIGHLIGHT_MAX_S} and to the film's clip budget (so a short film can still hold one); any
 * other clip plays the style's excerpt length.
 *
 * @param source - The clip.
 * @param styleLengthS - Excerpt length the style asks for.
 * @param budgetS - Seconds the film has for clips.
 * @returns Seconds, within the timeline's hold range for a highlight.
 */
export function defaultClipLength(
  source: FilmClipSource,
  styleLengthS: number,
  budgetS: number,
): number {
  if (!source.highlight) return styleLengthS
  const longest = Math.min(HIGHLIGHT_MAX_S, Math.max(styleLengthS, budgetS))
  const length = Math.min(source.durationS, longest)
  // Down to a tenth, so a length that fills the budget still fits it.
  return Math.max(HOLD_RANGE_S[0], Math.floor((length + FILM_TIME_EPSILON_S) * 10) / 10)
}

/** `count` clips spread evenly over `list`, first and last included. */
function spread(list: readonly AlignedClip[], count: number): AlignedClip[] {
  if (count <= 0) return []
  if (list.length <= count) return [...list]
  return Array.from(
    { length: count },
    (_, i) => list[Math.round((i * (list.length - 1)) / Math.max(1, count - 1))]!,
  )
}

/** The most clips of `list`, spread evenly, whose lengths fit in `seconds`. */
function spreadWithin(
  list: readonly AlignedClip[],
  seconds: number,
  lengthOf: (clip: AlignedClip) => number,
  count = list.length,
): AlignedClip[] {
  const available = seconds + FILM_TIME_EPSILON_S
  const eligible = list.filter((clip) => lengthOf(clip) <= available)
  const shortest = eligible.reduce((min, clip) => Math.min(min, lengthOf(clip)), Infinity)
  const max = Math.min(count, eligible.length, Math.floor(available / shortest))
  for (let k = max; k > 0; k -= 1) {
    const picked = spread(eligible, k)
    if (picked.reduce((sum, c) => sum + lengthOf(c), 0) <= available) return picked
  }
  return []
}

/**
 * The clips the film uses by default: at most `count`, spread evenly over the usable ones in
 * recording order, so a long ride is not all from its first hour.
 *
 * VeloCut highlights were chosen by hand, so when there are any and `budget` is given they come
 * first: all of them when their lengths fit the budget, else the most that fit, spread evenly.
 * Other clips fill what is left of the budget, retaining hand-edited excerpts first.
 *
 * @param clips - Clips placed on the ride.
 * @param count - How many ordinary clips fit the film.
 * @param budget - Seconds the film has for clips, and each clip's length in it.
 * @returns The picked clips in recording order.
 */
export function pickClips(
  clips: readonly AlignedClip[],
  count: number,
  budget?: {
    seconds: number
    lengthOf: (clip: AlignedClip) => number
    edited?: (clip: AlignedClip) => boolean
  },
): AlignedClip[] {
  const usable = clips.filter((c) => c.status === 'ok')
  if (!budget) return spread(usable, count)
  const highlights = usable.filter((c) => c.source.highlight)
  const kept = spreadWithin(highlights, budget.seconds, budget.lengthOf)
  const ordinary = usable.filter((c) => !c.source.highlight)
  const left = budget.seconds - kept.reduce((sum, c) => sum + budget.lengthOf(c), 0)
  let others = spreadWithin(ordinary, left, budget.lengthOf, count)
  const edited = budget.edited ? ordinary.filter(budget.edited) : []
  // Preserve the usual spacing when it already includes the edited clips.
  if (edited.some((clip) => !others.includes(clip))) {
    const preferred = spreadWithin(edited, left, budget.lengthOf, count)
    const remaining = left - preferred.reduce((sum, c) => sum + budget.lengthOf(c), 0)
    const unedited = ordinary.filter((c) => !budget.edited!(c))
    others = [
      ...preferred,
      ...spreadWithin(unedited, remaining, budget.lengthOf, count - preferred.length),
    ]
  }
  return [...kept, ...others].sort((a, b) => a.rideStartS - b.rideStartS)
}
