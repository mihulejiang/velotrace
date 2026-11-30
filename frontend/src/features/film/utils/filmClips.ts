/**
 * Action-camera clips in the film. A clip is placed on the ride by its recording time; the film
 * shows a short excerpt of it at that point, with the dashboard following the real telemetry.
 */
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { indexAtTime } from '@/features/activities/utils/playback'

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
 * @param offsetS - Seconds to add to every camera time (camera clock behind = positive).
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
      const rideStartS = (source.startMs - rideStartMs) / 1000 + offsetS
      const outside = rideStartS + source.durationS <= 0 || rideStartS >= rideDurationS
      if (!source.decodable) return { source, rideStartS, status: 'undecodable' }
      return { source, rideStartS, status: outside ? 'outside' : 'ok' }
    })
    .sort((a, b) => a.rideStartS - b.rideStartS)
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
  const fromRide = Math.max(0, -clip.rideStartS)
  const toRide = Math.min(clip.source.durationS, rideDurationS - clip.rideStartS)
  const latest = Math.max(fromRide, toRide - len)
  const wanted = requested ?? (clip.source.durationS - len) / 2
  return Math.min(latest, Math.max(fromRide, wanted))
}

/**
 * The clips the film uses by default: at most `count`, spread evenly over the usable ones in
 * recording order, so a long ride is not all from its first hour.
 */
export function pickClips(clips: readonly AlignedClip[], count: number): AlignedClip[] {
  const usable = clips.filter((c) => c.status === 'ok')
  if (count <= 0) return []
  if (usable.length <= count) return usable
  return Array.from(
    { length: count },
    (_, i) => usable[Math.round((i * (usable.length - 1)) / Math.max(1, count - 1))]!,
  )
}
