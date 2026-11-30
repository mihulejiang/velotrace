import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { computeBearing } from '@/features/activities/utils/map3d'

import type { FilmEvent } from './filmEvents'
import { distanceAt, segmentAt, type FilmScript } from './filmScript'
import { FILM_TEMPLATES, type FilmStyle } from './filmStyle'
import { sampleAtDistance } from './filmTrack'

export interface FilmCamera {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
}

export interface FilmCameraOptions {
  /** Camera framing the whole route, used at the start and end of the film. */
  overview: FilmCamera
  /** Narrow (9:16) frames zoom out a little to keep the road ahead in view. */
  portrait: boolean
  /** Template camera tuning (smoothing, zoom, climb and summit angles). */
  style?: FilmStyle
}

/** One rendered frame: where the rider is and where the camera looks from. */
export interface FilmFrame {
  t: number
  distanceM: number
  camera: FilmCamera
}

const FOLLOW_PITCH = 60
const CLIMB_PITCH = 66

export function easeInOutCubic(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
}

/** Shortest signed difference `b - a` between two bearings, in (-180, 180]. */
export function bearingDelta(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180
}

/** Interpolates two cameras: centre, zoom and pitch linearly, bearing along the shorter arc. */
export function lerpCamera(a: FilmCamera, b: FilmCamera, f: number): FilmCamera {
  return {
    center: [
      a.center[0] + (b.center[0] - a.center[0]) * f,
      a.center[1] + (b.center[1] - a.center[1]) * f,
    ],
    zoom: a.zoom + (b.zoom - a.zoom) * f,
    pitch: a.pitch + (b.pitch - a.pitch) * f,
    bearing: (a.bearing + bearingDelta(a.bearing, b.bearing) * f + 360) % 360,
  }
}

/** Unwraps bearings so consecutive values never jump by more than 180°. */
export function unwrapBearings(values: readonly number[]): number[] {
  const out: number[] = []
  for (const v of values) {
    const prev = out[out.length - 1]
    out.push(prev === undefined ? v : prev + bearingDelta(prev, v))
  }
  return out
}

/** Gaussian smoothing with edge clamping. */
export function gaussianSmooth(values: readonly number[], sigma: number): number[] {
  if (sigma <= 0) return [...values]
  const radius = Math.ceil(sigma * 3)
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, k) =>
    Math.exp(-((k - radius) ** 2) / (2 * sigma * sigma)),
  )
  return values.map((_, i) => {
    let sum = 0
    let wsum = 0
    for (let k = -radius; k <= radius; k += 1) {
      const v = values[Math.min(values.length - 1, Math.max(0, i + k))]!
      const w = kernel[k + radius]!
      sum += v * w
      wsum += w
    }
    return sum / wsum
  })
}

/**
 * Computes every frame of the film up front, so preview and export show the same camera and the
 * export can render frames in any order.
 *
 * The ride camera follows the rider, looking toward a point ahead that is farther away the faster
 * the film moves, and zooms out as the pace rises. Climbs swing to a side view, the summit hold
 * orbits the top, and photo holds push in slightly. Bearing, zoom and pitch are smoothed over
 * time; the intro eases from the overview down to the start and the outro back out.
 *
 * @param script - The film script.
 * @param points - Prepared track.
 * @param events - The film's events (for climb ranges).
 * @param options - Overview camera and frame orientation.
 * @returns One frame per `1 / fps` second.
 */
export function buildFilmFrames(
  script: FilmScript,
  points: readonly AlignedTrackPoint[],
  events: readonly FilmEvent[],
  options: FilmCameraOptions,
): FilmFrame[] {
  const { fps, frameCount, totalM } = script
  const times = Array.from({ length: frameCount }, (_, i) => i / fps)
  const dist = times.map((t) => distanceAt(script, t))
  const half = Math.max(1, Math.round(fps / 2))
  const climbs = events.flatMap((e) => (e.climb ? [e.climb] : []))
  const style = options.style ?? FILM_TEMPLATES.documentary

  const rawBearing: number[] = []
  const rawZoom: number[] = []
  const rawPitch: number[] = []
  for (let i = 0; i < frameCount; i += 1) {
    const d = dist[i]!
    const a = dist[Math.max(0, i - half)]!
    const b = dist[Math.min(frameCount - 1, i + half)]!
    const span = (Math.min(frameCount - 1, i + half) - Math.max(0, i - half)) / fps
    const metresPerSecond = span > 0 ? Math.abs(b - a) / span : 0
    const lookAhead = Math.min(2500, Math.max(120, metresPerSecond * 1.2))
    const here = sampleAtDistance(points, d)
    const ahead = sampleAtDistance(points, Math.min(totalM, d + lookAhead))
    const behind = sampleAtDistance(points, Math.max(0, d - lookAhead))
    const [from, to] = ahead.distanceM - here.distanceM > 20 ? [here, ahead] : [behind, here]
    let bearing = computeBearing(from.lng, from.lat, to.lng, to.lat)
    let zoom =
      Math.min(15.4, Math.max(12.3, 15.4 - 0.7 * Math.log2(Math.max(1, metresPerSecond / 120)))) -
      (options.portrait ? 0.25 : 0) +
      style.zoomBias
    let pitch = FOLLOW_PITCH

    const seg = segmentAt(script, times[i]!)
    if (seg.kind === 'ride' && climbs.some((c) => d >= c.startM && d <= c.startM + c.lengthM)) {
      bearing += style.climbBearingOffset
      pitch = CLIMB_PITCH
    } else if (seg.kind === 'clip') {
      // The map is a small inset beside the video: come in close on the rider.
      zoom += 0.8
    } else if (seg.kind === 'hold') {
      const f = (times[i]! - seg.t0) / (seg.t1 - seg.t0)
      const kind = events.find((e) => e.id === seg.eventId)?.kind
      if (kind === 'summit') {
        bearing += style.summitOrbitDeg * easeInOutCubic(f)
        zoom -= 0.3
      } else {
        zoom += 0.3 * easeInOutCubic(f)
      }
    }
    rawBearing.push(bearing)
    rawZoom.push(zoom)
    rawPitch.push(pitch)
  }

  // During holds the raw bearing is frozen, so the look-ahead jitter is gone; still smooth all of
  // it so the transitions in and out of climbs and holds glide.
  const sigma = style.smoothSigmaS * fps
  const bearings = gaussianSmooth(unwrapBearings(rawBearing), sigma)
  const zooms = gaussianSmooth(rawZoom, sigma)
  const pitches = gaussianSmooth(rawPitch, sigma)
  const rideCam = (i: number): FilmCamera => {
    const s = sampleAtDistance(points, dist[i]!)
    return {
      center: [s.lng, s.lat],
      zoom: zooms[i]!,
      pitch: pitches[i]!,
      bearing: ((bearings[i]! % 360) + 360) % 360,
    }
  }

  const intro = script.segments.find((s) => s.kind === 'intro')
  const outro = script.segments.find((s) => s.kind === 'outro')
  const introEnd = intro ? Math.min(frameCount - 1, Math.round(intro.t1 * fps)) : 0
  const outroStart = outro ? Math.min(frameCount - 1, Math.round(outro.t0 * fps)) : frameCount - 1
  const introCam = rideCam(introEnd)
  const outroCam = rideCam(outroStart)

  return times.map((t, i) => {
    let camera: FilmCamera
    if (intro && t < intro.t1) {
      camera = lerpCamera(options.overview, introCam, easeInOutCubic(t / intro.t1))
    } else if (outro && t >= outro.t0) {
      const f = easeInOutCubic((t - outro.t0) / ((outro.t1 - outro.t0) * 0.75))
      camera = lerpCamera(outroCam, options.overview, f)
    } else {
      camera = rideCam(i)
    }
    return { t, distanceM: dist[i]!, camera }
  })
}
