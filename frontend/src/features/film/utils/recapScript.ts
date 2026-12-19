/**
 * The recap film: rides of a period (a year, any date range, or the days of a trip) drawn onto the
 * map in date order, with running totals, a chart by chapter (month or day) and a closing summary.
 */

export interface RecapRide {
  id: string
  name: string
  /** Start, epoch ms. */
  startMs: number
  /** Chapter the ride belongs to (index into the film's chapter names): its month, or its trip day. */
  chapter: number
  /** Local date of the start, `YYYY-MM-DD`. */
  day: string
  distance: number
  gain: number | null
  timerS: number | null
  points: [number, number][]
  breaks?: number[]
}

export interface RecapSlot {
  ride: RecapRide
  /** Film time the ride starts drawing and is fully drawn. */
  t0: number
  t1: number
}

export interface RecapScript {
  durationS: number
  fps: number
  frameCount: number
  introS: number
  outroS: number
  slots: RecapSlot[]
  /** Film time each chapter with rides starts (its first ride). */
  chapters: { chapter: number; t: number }[]
  chapterCount: number
}

export interface RecapScriptOptions {
  /**
   * `calendar`: a ride's place is half by date, half by order (a year or a date range).
   * `distance`: each ride gets film time in proportion to its distance (the days of a trip).
   */
  pacing?: 'calendar' | 'distance'
  /** How many chapters the chart has (12 months, or the trip's days). */
  chapterCount?: number
}

export interface RecapTotals {
  rides: number
  distance: number
  gain: number
  timerS: number
}

export interface RecapState {
  /** Rides fully drawn. */
  done: number
  /** The ride being drawn and how far (0–1), or `null`. */
  active: { index: number; progress: number } | null
  totals: RecapTotals
  /** Distance per chapter so far. */
  chapterDistance: number[]
  /** Chapter of the latest ride started, or `null` before the first. */
  chapter: number | null
}

/** Share of a ride's slot spent drawing it, and the longest a ride takes to draw. */
const DRAW_SHARE = 0.85
const MAX_DRAW_S = 1.5

export function recapIntroOutro(durationS: number): { introS: number; outroS: number } {
  return durationS <= 30 ? { introS: 3, outroS: 5 } : { introS: 4, outroS: 7 }
}

/**
 * Lays the rides out on the film's timeline. With calendar pacing each ride's place is half by date
 * (so months keep their spacing) and half by order (so a busy month does not crush its rides into a
 * blur), and a ride draws in at most 1.5 s. With distance pacing each ride gets time in proportion to
 * its distance and draws over nearly all of it, as a trip's days should.
 *
 * @param rides - Rides in any order; those without points are skipped.
 * @param durationS - Film length.
 * @param fps - Frame rate.
 * @param options - Pacing and chapter count.
 * @returns The script, rides in date order.
 */
export function buildRecapScript(
  rides: readonly RecapRide[],
  durationS: number,
  fps: number,
  options: RecapScriptOptions = {},
): RecapScript {
  const pacing = options.pacing ?? 'calendar'
  const { introS, outroS } = recapIntroOutro(durationS)
  const sorted = rides.filter((r) => r.points.length >= 2).sort((a, b) => a.startMs - b.startMs)
  const body = Math.max(0, durationS - introS - outroS)
  const n = sorted.length
  let starts: number[]
  if (pacing === 'distance') {
    const total = sorted.reduce((sum, r) => sum + Math.max(1, r.distance), 0)
    let acc = 0
    starts = sorted.map((r) => {
      const t = introS + (acc / total) * body
      acc += Math.max(1, r.distance)
      return t
    })
  } else {
    const first = sorted[0]?.startMs ?? 0
    const last = sorted[n - 1]?.startMs ?? first
    const span = Math.max(1, last - first)
    starts = sorted.map((r, i) => {
      const byDate = n > 1 ? (r.startMs - first) / span : 0
      const byOrder = n > 1 ? i / (n - 1) : 0
      // Leave room after the last ride so it draws before the outro.
      return introS + (0.5 * byDate + 0.5 * byOrder) * body * (n > 1 ? (n - 1) / n : 0)
    })
  }
  const share = pacing === 'distance' ? 0.92 : DRAW_SHARE
  const cap = pacing === 'distance' ? Infinity : MAX_DRAW_S
  const slots = sorted.map((ride, i) => {
    const next = starts[i + 1] ?? introS + body
    const t0 = starts[i]!
    return { ride, t0, t1: t0 + Math.min(cap, Math.max(0.05, (next - t0) * share)) }
  })
  const chapters: { chapter: number; t: number }[] = []
  for (const slot of slots) {
    if (chapters[chapters.length - 1]?.chapter !== slot.ride.chapter) {
      chapters.push({ chapter: slot.ride.chapter, t: slot.t0 })
    }
  }
  const chapterCount = options.chapterCount ?? Math.max(12, ...sorted.map((r) => r.chapter + 1))
  return {
    durationS,
    fps,
    frameCount: Math.round(durationS * fps),
    introS,
    outroS,
    slots,
    chapters,
    chapterCount,
  }
}

/** Where the recap stands at film time `t`: what is drawn, running totals and the chapter chart. */
export function recapStateAt(script: RecapScript, t: number): RecapState {
  const totals: RecapTotals = { rides: 0, distance: 0, gain: 0, timerS: 0 }
  const chapterDistance = Array.from({ length: script.chapterCount }, () => 0)
  let done = 0
  let active: RecapState['active'] = null
  let chapter: number | null = null
  script.slots.forEach((slot, index) => {
    if (t < slot.t0) return
    const f = t >= slot.t1 ? 1 : (t - slot.t0) / Math.max(1e-6, slot.t1 - slot.t0)
    const r = slot.ride
    totals.distance += r.distance * f
    totals.gain += (r.gain ?? 0) * f
    totals.timerS += (r.timerS ?? 0) * f
    if (r.chapter < chapterDistance.length) chapterDistance[r.chapter]! += r.distance * f
    chapter = r.chapter
    if (f >= 1) {
      totals.rides += 1
      done = index + 1
    } else {
      active = { index, progress: f }
    }
  })
  return { done, active, totals, chapterDistance, chapter }
}

export interface RecapHighlights {
  longest: RecapRide | null
  biggestClimb: RecapRide | null
  activeDays: number
  /** Chapter with the most distance, or `null`. */
  topChapter: number | null
}

export function recapHighlights(rides: readonly RecapRide[]): RecapHighlights {
  let longest: RecapRide | null = null
  let biggestClimb: RecapRide | null = null
  const perChapter = new Map<number, number>()
  for (const r of rides) {
    if (!longest || r.distance > longest.distance) longest = r
    if ((r.gain ?? 0) > (biggestClimb?.gain ?? 0)) biggestClimb = r
    perChapter.set(r.chapter, (perChapter.get(r.chapter) ?? 0) + r.distance)
  }
  let top: number | null = null
  for (const [chapter, d] of perChapter) if (top === null || d > perChapter.get(top)!) top = chapter
  return {
    longest,
    biggestClimb,
    activeDays: new Set(rides.map((r) => r.day)).size,
    topChapter: top,
  }
}

/**
 * Bounds that frame where the rides mostly are: the 2nd to 98th percentile of all points, so one
 * far-away trip does not shrink the home area to a dot.
 */
export function robustBounds(
  rides: readonly RecapRide[],
): [[number, number], [number, number]] | null {
  const lngs: number[] = []
  const lats: number[] = []
  for (const r of rides) {
    for (const [lng, lat] of r.points) {
      lngs.push(lng)
      lats.push(lat)
    }
  }
  if (lngs.length === 0) return null
  lngs.sort((a, b) => a - b)
  lats.sort((a, b) => a - b)
  const q = (xs: number[], p: number) =>
    xs[Math.min(xs.length - 1, Math.max(0, Math.round(p * (xs.length - 1))))]!
  return [
    [q(lngs, 0.02), q(lats, 0.02)],
    [q(lngs, 0.98), q(lats, 0.98)],
  ]
}

function centroid(r: RecapRide): [number, number] {
  let lng = 0
  let lat = 0
  for (const [x, y] of r.points) {
    lng += x
    lat += y
  }
  return [lng / r.points.length, lat / r.points.length]
}

function kmBetween(a: [number, number], b: [number, number]): number {
  const toRad = Math.PI / 180
  const dLat = (b[1] - a[1]) * toRad
  const dLng = (b[0] - a[0]) * toRad
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h))
}

/**
 * The rides' home area: the centre whose surroundings (within `radiusKm`) hold the most rides,
 * counting each ride once by its centroid. Rides outside it are "away" and get their own shot.
 *
 * @returns Indices (into `rides`) of the home rides; all of them when there is one area.
 */
export function homeRides(rides: readonly RecapRide[], radiusKm = 80): Set<number> {
  const centres = rides.map(centroid)
  let best = -1
  let bestCount = -1
  centres.forEach((c, i) => {
    const count = centres.filter((o) => kmBetween(c, o) <= radiusKm).length
    if (count > bestCount) {
      bestCount = count
      best = i
    }
  })
  const home = new Set<number>()
  if (best < 0) return home
  centres.forEach((c, i) => {
    if (kmBetween(centres[best]!, c) <= radiusKm) home.add(i)
  })
  return home
}
