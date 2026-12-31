import type { FilmChannel } from './filmHud'
import {
  FILM_CLIP_INSET_IDS,
  FILM_HUD_STYLE_IDS,
  FILM_TEMPLATE_IDS,
  HOLD_RANGE_S,
  type FilmClipInset,
  type FilmHudStyle,
  type FilmTemplateId,
} from './filmStyle'

/** The user's edits to one activity's film, kept in this browser between visits. */
export interface FilmEdits {
  template: FilmTemplateId
  aspect: 'landscape' | 'portrait'
  durationS: 15 | 30 | 60
  /** Export frame rate: 60 is smoother and takes about twice as long to export. */
  fps: 30 | 60
  title: string
  hook: string
  /** Old drafts use an empty string to request the automatic copy. */
  omitTitle: boolean
  omitHook: boolean
  showDashboard: boolean
  /** Explicit HUD look override, or `null` to follow the active template's look. */
  hudStyle: FilmHudStyle | null
  /** Channels hidden only when the rider explicitly chooses the telemetry dock. */
  hiddenChannels: FilmChannel[]
  /** Show telemetry along the sides while action-camera footage is playing. */
  clipFloating: boolean
  /** Corner route or map overlay shown during action-camera clips. */
  clipInset: FilmClipInset
  showPlaces: boolean
  excluded: string[]
  /** Hold length per event id, in seconds. */
  holds: Record<string, number>
  /** Highlight card start shift per event id, in seconds. */
  shifts: Record<string, number>
  /** Music start offset in seconds and volume (0–1); the file itself is not kept. */
  musicOffsetS: number
  musicVolume: number
  /** Seconds added to every camera time; the clip files themselves are not kept. */
  clipOffsetS: number
  /** Clip ids the user chose, or `null` to let the film pick. */
  clipPicks: string[] | null
  /** Excerpt in-point per clip id, in seconds. */
  clipIn: Record<string, number>
  /** Whether the clips' own sound is in the soundtrack. */
  clipAudio: boolean
}

export const DEFAULT_FILM_EDITS: FilmEdits = {
  template: 'documentary',
  aspect: 'landscape',
  durationS: 30,
  fps: 30,
  title: '',
  hook: '',
  omitTitle: false,
  omitHook: false,
  showDashboard: true,
  hudStyle: null,
  hiddenChannels: [],
  clipFloating: true,
  clipInset: 'route',
  showPlaces: true,
  excluded: [],
  holds: {},
  shifts: {},
  musicOffsetS: 0,
  musicVolume: 0.8,
  clipOffsetS: 0,
  clipPicks: null,
  clipIn: {},
  clipAudio: true,
}

const STORAGE_PREFIX = 'velotrace.film.v1.'
const OPTIONAL_CHANNELS: readonly FilmChannel[] = [
  'distance',
  'elevation',
  'grade',
  'hr',
  'power',
  'cadence',
]

/** Only manual telemetry honours the user's exclusions. Automatic layouts keep their own selection. */
export function visibleFilmChannels(channels: FilmChannel[], edits: FilmEdits): FilmChannel[] {
  return edits.hudStyle === 'telemetry'
    ? channels.filter((channel) => !edits.hiddenChannels.includes(channel))
    : channels
}

/** Highlight cards may move this far from where the ride reaches them. */
export const SHIFT_RANGE_S: readonly [number, number] = [-4, 4]
/** How far the camera clock may be corrected, in seconds. */
export const CLIP_OFFSET_RANGE_S: readonly [number, number] = [-3600, 3600]

function clamp(x: number, [lo, hi]: readonly [number, number]): number {
  return Math.min(hi, Math.max(lo, x))
}

function numberRecord(value: unknown, range: readonly [number, number]): Record<string, number> {
  const out: Record<string, number> = {}
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = clamp(v, range)
    }
  }
  return out
}

/**
 * Reads stored edits, keeping only well-formed fields; anything missing or invalid takes its
 * default, so an old or hand-edited entry never breaks the page.
 */
export function parseFilmEdits(raw: string | null): FilmEdits {
  if (!raw) return { ...DEFAULT_FILM_EDITS }
  let data: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return { ...DEFAULT_FILM_EDITS }
    data = parsed as Record<string, unknown>
  } catch {
    return { ...DEFAULT_FILM_EDITS }
  }
  const d = DEFAULT_FILM_EDITS
  const hidden = Array.isArray(data.hiddenChannels) ? data.hiddenChannels : []
  const pick = <T>(value: unknown, ok: (v: unknown) => boolean, fallback: T): T =>
    ok(value) ? (value as T) : fallback
  return {
    template: pick(
      data.template,
      (v) => FILM_TEMPLATE_IDS.includes(v as FilmTemplateId),
      d.template,
    ),
    aspect: pick(data.aspect, (v) => v === 'landscape' || v === 'portrait', d.aspect),
    durationS: pick(data.durationS, (v) => v === 15 || v === 30 || v === 60, d.durationS),
    fps: pick(data.fps, (v) => v === 30 || v === 60, d.fps),
    title: pick(data.title, (v) => typeof v === 'string', d.title),
    hook: pick(data.hook, (v) => typeof v === 'string', d.hook),
    omitTitle: data.omitTitle === true && data.title === '',
    omitHook: data.omitHook === true && data.hook === '',
    showDashboard: pick(data.showDashboard, (v) => typeof v === 'boolean', d.showDashboard),
    hudStyle: pick(
      data.hudStyle,
      (v) => v === null || FILM_HUD_STYLE_IDS.includes(v as FilmHudStyle),
      data.showDashboard === false ? 'off' : d.hudStyle,
    ),
    hiddenChannels: OPTIONAL_CHANNELS.filter((channel) => hidden.includes(channel)),
    clipFloating: data.clipFloating === true,
    // Saved films from before the inset picker always had a 3D map.
    clipInset: pick(
      data.clipInset,
      (v) => FILM_CLIP_INSET_IDS.includes(v as FilmClipInset),
      data.clipInset === undefined ? 'map' : d.clipInset,
    ),
    showPlaces: pick(data.showPlaces, (v) => typeof v === 'boolean', d.showPlaces),
    excluded: Array.isArray(data.excluded)
      ? data.excluded.filter((v) => typeof v === 'string')
      : [],
    holds: numberRecord(data.holds, HOLD_RANGE_S),
    shifts: numberRecord(data.shifts, SHIFT_RANGE_S),
    musicOffsetS: pick(data.musicOffsetS, (v) => typeof v === 'number' && v >= 0, d.musicOffsetS),
    musicVolume: pick(
      data.musicVolume,
      (v) => typeof v === 'number' && v >= 0 && v <= 1,
      d.musicVolume,
    ),
    clipOffsetS:
      typeof data.clipOffsetS === 'number' && Number.isFinite(data.clipOffsetS)
        ? clamp(data.clipOffsetS, CLIP_OFFSET_RANGE_S)
        : d.clipOffsetS,
    clipPicks: Array.isArray(data.clipPicks)
      ? data.clipPicks.filter((v) => typeof v === 'string')
      : null,
    clipIn: numberRecord(data.clipIn, [0, 24 * 3600]),
    clipAudio: pick(data.clipAudio, (v) => typeof v === 'boolean', d.clipAudio),
  }
}

export function loadFilmEdits(activityId: string): FilmEdits {
  try {
    return parseFilmEdits(localStorage.getItem(STORAGE_PREFIX + activityId))
  } catch {
    return { ...DEFAULT_FILM_EDITS }
  }
}

export function saveFilmEdits(activityId: string, edits: FilmEdits): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + activityId, JSON.stringify(edits))
  } catch {
    // Storage full or blocked: edits last for this visit only.
  }
}

export function clampHold(seconds: number): number {
  return clamp(seconds, HOLD_RANGE_S)
}

export function clampShift(seconds: number): number {
  return clamp(seconds, SHIFT_RANGE_S)
}
