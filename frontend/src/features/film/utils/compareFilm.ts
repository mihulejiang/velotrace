import { computeBearing, haversineMeters } from '@/features/activities/utils/map3d'

import {
  easeInOutCubic,
  gaussianSmooth,
  lerpCamera,
  unwrapBearings,
  type FilmCamera,
} from './filmCamera'
import { sampleAtDistance } from './filmTrack'
import { leadChanges, riderAt, type RaceRider } from './compareRace'

export interface CompareScript {
  durationS: number
  fps: number
  frameCount: number
  introS: number
  outroS: number
  /** Race seconds the film covers: until the slower rider finishes. */
  raceS: number
  /** Lead-change cards on the film clock. */
  cards: { t0: number; t1: number; leader: 0 | 1 }[]
}

export interface CompareFrame {
  t: number
  /** Race seconds shown, clamped to the race. */
  raceT: number
  camera: FilmCamera
}

const CARD_S = 2.2

export function compareIntroOutro(durationS: number): { introS: number; outroS: number } {
  return durationS <= 15 ? { introS: 2.2, outroS: 3 } : { introS: 3, outroS: 4.5 }
}

/** The race clock at film time `t`: 0 through the intro, linear through the body, the end after. */
export function raceTimeAt(script: CompareScript, t: number): number {
  const body = script.durationS - script.introS - script.outroS
  const f = body > 0 ? (t - script.introS) / body : 1
  return Math.min(1, Math.max(0, f)) * script.raceS
}

/**
 * Lays the race out on the film: the race clock runs evenly from the end of the intro until both
 * riders have finished; each change of leader gets a card, at least 2.5 s after the previous one.
 */
export function buildCompareScript(
  riders: readonly [RaceRider, RaceRider],
  durationS: number,
  fps: number,
): CompareScript {
  const { introS, outroS } = compareIntroOutro(durationS)
  const raceS = Math.max(riders[0].finishS, riders[1].finishS)
  const body = durationS - introS - outroS
  const cards: CompareScript['cards'] = []
  for (const change of leadChanges(riders, Math.max(1, raceS / 600))) {
    const t0 = introS + (raceS > 0 ? change.t / raceS : 0) * body
    if (cards.length > 0 && t0 - cards[cards.length - 1]!.t0 < 2.5) continue
    if (t0 + CARD_S > durationS - outroS) continue
    cards.push({ t0, t1: t0 + CARD_S, leader: change.leader })
  }
  return { durationS, fps, frameCount: Math.round(durationS * fps), introS, outroS, raceS, cards }
}

/**
 * Every frame's camera. During the race the camera looks at the midpoint of the riders, zoomed so
 * both stay in view (closer when they are together), heading along the route ahead of the leader;
 * bearing and zoom are smoothed. The intro eases down from the overview and the outro back out.
 */
export function buildCompareFrames(
  script: CompareScript,
  riders: readonly [RaceRider, RaceRider],
  overview: FilmCamera,
  portrait: boolean,
): CompareFrame[] {
  const { fps, frameCount, introS, durationS, outroS } = script
  const base = riders[0].points
  const totalM = base[base.length - 1]?.distanceM ?? 0
  const times = Array.from({ length: frameCount }, (_, i) => i / fps)
  const raceTs = times.map((t) => raceTimeAt(script, t))
  const centers: [number, number][] = []
  const rawZoom: number[] = []
  const rawBearing: number[] = []
  for (const rt of raceTs) {
    const a = riderAt(riders[0], rt)
    const b = riderAt(riders[1], rt)
    centers.push([(a.sample.lng + b.sample.lng) / 2, (a.sample.lat + b.sample.lat) / 2])
    const span = haversineMeters(a.sample.lat, a.sample.lng, b.sample.lat, b.sample.lng)
    rawZoom.push(
      Math.min(15.2, Math.max(10.5, 15.2 - Math.log2(Math.max(1, span / 120)))) -
        (portrait ? 0.3 : 0),
    )
    const lead = Math.max(a.along, b.along)
    const here = sampleAtDistance(base, lead)
    const ahead = sampleAtDistance(base, Math.min(totalM, lead + 400))
    const behind = sampleAtDistance(base, Math.max(0, lead - 400))
    const [from, to] = ahead.distanceM - here.distanceM > 20 ? [here, ahead] : [behind, here]
    rawBearing.push(computeBearing(from.lng, from.lat, to.lng, to.lat))
  }
  const sigma = 0.6 * fps
  const zooms = gaussianSmooth(rawZoom, sigma)
  const bearings = gaussianSmooth(unwrapBearings(rawBearing), sigma)
  const lngs = gaussianSmooth(
    centers.map((c) => c[0]),
    0.15 * fps,
  )
  const lats = gaussianSmooth(
    centers.map((c) => c[1]),
    0.15 * fps,
  )
  const raceCam = (i: number): FilmCamera => ({
    center: [lngs[i]!, lats[i]!],
    zoom: zooms[i]!,
    bearing: ((bearings[i]! % 360) + 360) % 360,
    pitch: 55,
  })
  const introEnd = Math.min(frameCount - 1, Math.round(introS * fps))
  const outroStart = Math.min(frameCount - 1, Math.round((durationS - outroS) * fps))
  return times.map((t, i) => {
    let camera: FilmCamera
    if (t < introS) camera = lerpCamera(overview, raceCam(introEnd), easeInOutCubic(t / introS))
    else if (t >= durationS - outroS) {
      camera = lerpCamera(
        raceCam(outroStart),
        overview,
        easeInOutCubic((t - (durationS - outroS)) / (outroS * 0.7)),
      )
    } else camera = raceCam(i)
    return { t, raceT: raceTs[i]!, camera }
  })
}
