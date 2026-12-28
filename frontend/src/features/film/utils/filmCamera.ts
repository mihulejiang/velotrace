import {
  bearingDelta,
  buildCameraPath,
  cameraAtDistance,
  type CameraPathOptions,
  gaussianSmooth,
  pathDistanceAtIndex,
  unwrapBearings,
} from '@/features/activities/utils/cameraPath'
import { haversineMeters } from '@/features/activities/utils/map3d'
import { trackSegments, type AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import type { FilmEvent } from './filmEvents'
import { distanceAt, segmentAt, type FilmScript } from './filmScript'
import { FILM_TEMPLATES, type FilmStyle } from './filmStyle'
import { fractionalIndexAtDistance } from './filmTrack'

export { bearingDelta, gaussianSmooth, unwrapBearings }

export interface FilmCamera {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
  /**
   * Ground elevation under the centre in metres, smoothed along the route; the renderer holds the
   * camera at this height instead of the terrain's, so it glides over bumps. Absent without data.
   */
  groundM?: number
}

export interface FilmCameraOptions {
  /** Camera framing the whole route, used at the start of the film (and end unless overridden). */
  overview: FilmCamera
  /** Optional outro overview camera (e.g. shifted upward to clear a split-composition summary). */
  outroOverview?: FilmCamera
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
  /** A distant restart. Never interpolate the GPS fix across it in the preview. */
  cutBefore?: boolean
  /** Opacity of the dip covering a distant camera change, below the dashboard. */
  mapFade?: number
}

/** Keep nearby stops in one shot, even when the recording was paused for a long time. */
const LOCAL_RESTART_M = 150
const FOLLOW_PITCH = 60
const CLIMB_PITCH = 66
/** Gaussian sigma, in seconds, of the rider's position along the route. */
const POSITION_SMOOTH_S = 0.25
/** Bends that turn the road by less than this do not turn the camera, in degrees. */
const HEADING_DEADBAND_DEG = 15

/**
 * Camera path settings scaled to how fast the film covers the route, so the same bend looks the
 * same in a 30 s film of a long ride and a 60 s film of a short one.
 */
function cameraPathOptions(totalM: number, script: FilmScript): CameraPathOptions {
  const movingS = script.segments
    .filter((s) => s.kind === 'ride' || s.kind === 'clip')
    .reduce((sum, s) => sum + (s.t1 - s.t0), 0)
  const pace = movingS > 0 ? totalM / movingS : 0
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
  return {
    centerSigmaM: clamp(pace * 0.16, 20, 800),
    headingWindowM: clamp(pace, 250, 4000),
    deadbandDeg: HEADING_DEADBAND_DEG,
    recenterM: Math.max(500, pace * 2.5),
    headingSigmaM: clamp(pace * 0.5, 60, 2500),
  }
}

export function easeInOutCubic(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
}

/** Low peak speed and zero velocity at each end of a camera move. */
function smoothstep(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

/** Ease the full-frame camera back to centre as the 3D inset takes over. */
export function filmTopBias(
  height: number,
  portrait: boolean,
  dashboardAlpha: number,
  insetAlpha: number,
): number {
  return height * (portrait ? 0.08 : 0.1) * dashboardAlpha * (1 - easeInOutCubic(insetAlpha))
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
    groundM:
      a.groundM !== undefined && b.groundM !== undefined
        ? a.groundM + (b.groundM - a.groundM) * f
        : (b.groundM ?? a.groundM),
  }
}

/**
 * Computes every frame of the film up front, so preview and export show the same camera and the
 * export can render frames in any order.
 *
 * The ride camera follows the rider along a smoothed camera path sized to the film's pace: the
 * centre rides a smoothed copy of the route and the heading looks well ahead, ignoring small bends
 * (see {@link buildCameraPath}). The rider's position eases into and out of holds instead of
 * stopping dead, and the camera zooms out as the pace rises. Climbs swing to a side view, the
 * summit hold orbits the top, and photo holds push in slightly. Bearing, zoom and pitch are smoothed
 * over time; the intro eases from the overview down to the start and the outro back out.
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
  // The position on the route eases in and out of holds rather than stopping within one frame.
  const dist = gaussianSmooth(
    times.map((t) => distanceAt(script, t)),
    POSITION_SMOOTH_S * fps,
  ).map((d) => Math.min(totalM, Math.max(0, d)))
  const half = Math.max(1, Math.round(fps / 2))
  const climbs = events.flatMap((e) => (e.climb ? [e.climb] : []))
  const style = options.style ?? FILM_TEMPLATES.documentary
  const pathOptions = cameraPathOptions(totalM, script)
  const runAtPoint = new Uint32Array(points.length)
  // Only the camera can span a local pause. The route, rider and telemetry keep both fixes.
  const paths = trackSegments(points.length, (i) => {
    const b = points[i]!
    if (!b.breakBefore) return false
    const a = points[i - 1]!
    return (
      Math.abs(b.lng - a.lng) > 180 || haversineMeters(a.lat, a.lng, b.lat, b.lng) > LOCAL_RESTART_M
    )
  }).map(({ start, end }, i) => {
    runAtPoint.fill(i, start, end)
    const shot = points.slice(start, end)
    return {
      start,
      path: buildCameraPath(shot, pathOptions),
      hasPause: shot.some((p, j) => j > 0 && p.breakBefore),
    }
  })
  const positions = dist.map((d) => {
    const index = fractionalIndexAtDistance(points, d)
    const run = runAtPoint[Math.floor(index)]!
    const { start, path } = paths[run]!
    return { run, camera: cameraAtDistance(path, pathDistanceAtIndex(path, index - start)) }
  })
  const cuts = trackSegments(frameCount, (i) => positions[i]!.run !== positions[i - 1]!.run)
  // A restart has two fixes at the same distance. Ease the camera centre in time too,
  // so even a sideways step or a U-turn cannot move the whole scene in one frame.
  for (const { start, end } of cuts) {
    if (!paths[positions[start]!.run]!.hasPause) continue
    const shot = positions.slice(start, end)
    for (const key of ['lng', 'lat', 'groundM'] as const) {
      if (shot[0]!.camera[key] === null) continue
      const values = gaussianSmooth(
        shot.map((p) => p.camera[key]!),
        POSITION_SMOOTH_S * fps,
      )
      shot.forEach((p, i) => {
        p.camera[key] = values[i]!
      })
    }
  }

  const intro = script.segments.find((s) => s.kind === 'intro')
  const outro = script.segments.find((s) => s.kind === 'outro')
  const introEnd = intro ? Math.min(frameCount - 1, Math.round(intro.t1 * fps)) : 0
  const outroStart = outro ? Math.min(frameCount - 1, Math.round(outro.t0 * fps)) : frameCount - 1
  const rawBearing: number[] = []
  const rawZoom: number[] = []
  const rawPitch: number[] = []
  for (let i = 0; i < frameCount; i += 1) {
    const d = dist[i]!
    // Keep the overview holds out of the pace estimate to avoid a second push-in at the finish.
    const from = Math.max(introEnd, Math.min(i - half, outroStart - 2 * half))
    const to = Math.min(outroStart, from + 2 * half)
    const metresPerSecond = to > from ? (Math.abs(dist[to]! - dist[from]!) * fps) / (to - from) : 0
    let bearing = positions[i]!.camera.bearing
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
      // Keep the inset map close enough to track progress without overshooting crisp tile detail.
      zoom = Math.min(14.8, zoom + 0.25)
    } else if (seg.kind === 'hold') {
      const f = (times[i]! - seg.t0) / (seg.t1 - seg.t0)
      const kind = events.find((e) => e.id === seg.eventId)?.kind
      if (kind === 'summit') {
        // Finish the orbit facing down the road, without snapping the offset back to zero.
        bearing += style.summitOrbitDeg * (1 - smoothstep(f))
        zoom -= 0.3
      } else {
        zoom += 0.3 * easeInOutCubic(f)
      }
    }
    rawBearing.push(bearing)
    rawZoom.push(zoom)
    rawPitch.push(pitch)
  }

  // The path heading is already steady; smooth over time as well so the turns into climbs and the
  // summit orbit glide. Give the slower pan more lead time than the zoom and tilt.
  const sigma = style.smoothSigmaS * fps
  const smooth = (values: number[], heading = false) =>
    cuts.flatMap(({ start, end }) => {
      const part = values.slice(start, end)
      return gaussianSmooth(heading ? unwrapBearings(part) : part, heading ? sigma * 1.25 : sigma)
    })
  const bearings = smooth(rawBearing, true)
  const zooms = smooth(rawZoom)
  const pitches = smooth(rawPitch)
  const rideCam = (i: number): FilmCamera => {
    const c = positions[i]!.camera
    return {
      center: [c.lng, c.lat],
      zoom: zooms[i]!,
      pitch: pitches[i]!,
      bearing: ((bearings[i]! % 360) + 360) % 360,
      ...(c.groundM === null ? {} : { groundM: c.groundM }),
    }
  }
  // The overview hovers at the route's mean ground height, so the intro and outro glide too.
  const ground = paths.reduce(
    (sum, { path }) => sum + (path.ground?.reduce((a, b) => a + b, 0) ?? 0),
    0,
  )
  const count = paths.reduce((sum, { path }) => sum + (path.ground?.length ?? 0), 0)
  const overview: FilmCamera = count
    ? { ...options.overview, groundM: ground / count }
    : options.overview
  const outroBase = options.outroOverview ?? options.overview
  const outroOverview: FilmCamera = count ? { ...outroBase, groundM: ground / count } : outroBase

  // Blend with the moving shot so position and velocity both match at the hand-off. Pan
  // while still high, and keep the same turn direction if the heading crosses 180 degrees.
  function approach(wide: FilmCamera, i: number, anchor: number, progress: number): FilmCamera {
    const f = smoothstep(progress)
    const follow = rideCam(i)
    const camera = lerpCamera(wide, follow, f)
    camera.center = lerpCamera(camera, follow, f).center
    const heading = bearings[anchor]!
    const turn = bearingDelta(wide.bearing, heading) + (bearings[i]! - heading)
    camera.bearing = (wide.bearing + turn * f + 360) % 360
    return camera
  }

  const frames: FilmFrame[] = times.map((t, i) => {
    let camera: FilmCamera
    if (intro && t < intro.t1) {
      camera = approach(overview, i, introEnd, t / intro.t1)
    } else if (outro && t >= outro.t0) {
      const f = (t - outro.t0) / ((outro.t1 - outro.t0) * 0.72)
      camera = approach(outroOverview, i, outroStart, 1 - f)
    } else {
      camera = rideCam(i)
    }
    return {
      t,
      distanceM: dist[i]!,
      camera,
      cutBefore: i > 0 && positions[i]!.run !== positions[i - 1]!.run,
    }
  })

  // For a real relocation pull back and dip the map under the HUD. The two frames straddling
  // the break stay on their respective sides, including when scrubbing between export frames.
  const pullS = 1.2
  for (const { start, end } of cuts) {
    if (start === 0 && end === frameCount) continue
    for (let i = start; i < end; i++) {
      const since = start > 0 ? i - start : Infinity
      const until = end < frameCount ? end - 1 - i : Infinity
      const seconds = Math.min(since, until) / fps
      if (seconds >= pullS) continue
      const frame = frames[i]!
      const camera = frame.camera
      const pull = smoothstep(1 - seconds / pullS)
      camera.zoom -= Math.min(2, Math.max(0, camera.zoom - overview.zoom)) * pull
      camera.pitch += (overview.pitch - camera.pitch) * pull
      frame.mapFade = smoothstep(1 - seconds / 0.3)
    }
  }
  return frames
}

/**
 * The frame at film time `t`, blended between the two computed frames around it, so a preview on a
 * faster display moves every refresh instead of holding each frame.
 *
 * @param frames - Frames from {@link buildFilmFrames}, at least one.
 * @param t - Film time in seconds.
 * @param fps - Frame rate the frames were computed at.
 * @returns A new frame at exactly `t` (clamped to the film).
 */
export function frameAtTime(frames: readonly FilmFrame[], t: number, fps: number): FilmFrame {
  const last = frames.length - 1
  const x = Math.min(last, Math.max(0, t * fps))
  const i = Math.min(Math.max(0, last - 1), Math.floor(x))
  const a = frames[i]!
  const b = frames[Math.min(last, i + 1)]!
  const f = last > 0 ? x - i : 0
  if (f === 0) return a
  if (f === 1) return b
  if (b.cutBefore) return { ...a, t: a.t + (b.t - a.t) * f }
  return {
    t: a.t + (b.t - a.t) * f,
    distanceM: a.distanceM + (b.distanceM - a.distanceM) * f,
    camera: lerpCamera(a.camera, b.camera, f),
    mapFade: (a.mapFade ?? 0) * (1 - f) + (b.mapFade ?? 0) * f,
  }
}
