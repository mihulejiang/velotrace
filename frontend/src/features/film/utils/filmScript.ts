import { trackSegments, type AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import type { FilmEvent, FilmEventKind } from './filmEvents'
import { FILM_TEMPLATES, FILM_TIME_EPSILON_S, HOLD_RANGE_S, type FilmStyle } from './filmStyle'
import { routeLength } from './filmTrack'

/**
 * The edit decision list of a ride film. The film is cut into segments on one timeline:
 * an intro over the whole route, the ride itself (with its pace remapped), holds that pause
 * the ride on a photo or the summit, and an outro. Cards are overlays shown over a time range.
 */
export type FilmSegment =
  | { kind: 'intro'; t0: number; t1: number }
  | { kind: 'ride'; t0: number; t1: number; c0: number; c1: number }
  | { kind: 'hold'; t0: number; t1: number; distanceM: number; eventId: string }
  /** A video clip: the ride moves on in real time from `d0` to `d1` while the clip plays. */
  | { kind: 'clip'; t0: number; t1: number; d0: number; d1: number; eventId: string }
  | { kind: 'outro'; t0: number; t1: number }

export type FilmCardKind = FilmEventKind | 'intro' | 'outro' | 'place'

export interface FilmCard {
  /** The event shown, `intro` / `outro`, or `place-<n>`. */
  id: string
  kind: FilmCardKind
  t0: number
  t1: number
  /** Text of a place card. */
  label?: string
}

export interface FilmScript {
  durationS: number
  fps: number
  frameCount: number
  totalM: number
  segments: FilmSegment[]
  cards: FilmCard[]
  /** Ids of the requested events that made it into the film (the rest did not fit). */
  usedEventIds: string[]
  /** Longest editable duration per pause, reserving time for the other selected moments. */
  holdLimits: Record<string, number>
  /** Track distances and the cumulative pacing cost at each, for remapping time to distance. */
  distances: Float64Array
  cost: Float64Array
}

/** A place the route enters, shown as a lower-third card. */
export interface FilmPlace {
  distanceM: number
  label: string
}

export interface FilmScriptOptions {
  durationS: number
  fps: number
  highlight?: boolean
  style?: FilmStyle
  /** Per-event hold length in seconds, replacing the style's. */
  holdOverrides?: Readonly<Record<string, number>>
  /** Per-event shift of a highlight card's start, in seconds. */
  cardShifts?: Readonly<Record<string, number>>
  /** Music beat times on the film's clock; cuts and card starts move onto them. */
  beats?: readonly number[]
  places?: readonly FilmPlace[]
  /** Distance along the route at a ride time, for how far the ride moves during a clip. */
  rideDistanceAt?: (rideTimeS: number) => number
}

/** Which moments keep their hold when the film is too short for all: lower goes first. */
const HOLD_PRIORITY: Partial<Record<FilmEventKind, number>> = {
  summit: 0,
  clip: 1,
  photo: 2,
}

/** A highlight card cut short by a hold still needs this long to be read. */
const MIN_CARD_S = 1.4
/** Gap between consecutive cards. */
const CARD_GAP_S = 0.15
/**
 * A highlight card shown later than this after its moment is dropped: by then the ride has moved
 * on (a climb card would show on the descent).
 */
const MAX_CARD_DELAY_S = 1.5
const CLIMB_GRADE_PCT = 4
/** Shortest a segment may become when its cuts move onto beats. */
const MIN_SEGMENT_S: Record<FilmSegment['kind'], number> = {
  intro: 1,
  ride: 0.4,
  hold: 0.8,
  clip: 0.8,
  outro: 1.5,
}

function introOutro(durationS: number): { intro: number; outro: number } {
  return durationS <= 15 ? { intro: 2, outro: 2.5 } : { intro: 2.6, outro: 3.6 }
}

/** Time available for all pauses and footage after reserving the opening, ride and ending. */
export function filmHoldBudget(durationS: number, style: FilmStyle): number {
  const { intro, outro } = introOutro(durationS)
  return Math.max(0, durationS * (1 - style.minRideShare) - intro - outro)
}

/** Round down to the editor's tenth-second step, tolerating floating-point sums. */
export function holdLimit(seconds: number): number {
  return Math.min(HOLD_RANGE_S[1], Math.floor((seconds + FILM_TIME_EPSILON_S) * 10) / 10)
}

function holdLength(
  e: FilmEvent,
  style: FilmStyle,
  overrides?: Readonly<Record<string, number>>,
): number | null {
  if (e.kind !== 'photo' && e.kind !== 'summit' && e.kind !== 'clip') return null
  return overrides?.[e.id] ?? style.holdS[e.kind]
}

/** The beat nearest to `t` within `tolerance`, or `null`. */
export function nearestBeat(
  beats: readonly number[] | undefined,
  t: number,
  tolerance: number,
): number | null {
  if (!beats || beats.length === 0 || tolerance <= 0) return null
  let best: number | null = null
  for (const b of beats) {
    if (Math.abs(b - t) <= tolerance && (best === null || Math.abs(b - t) < Math.abs(best - t)))
      best = b
  }
  return best
}

/**
 * Moves each cut between segments onto the nearest beat within `tolerance`, lengthening one
 * neighbour and shortening the other, so the film's length is unchanged. A cut stays put when
 * moving it would make either neighbour too short or exhaust the extra ride time.
 */
export function snapCutsToBeats(
  segments: FilmSegment[],
  beats: readonly number[] | undefined,
  tolerance: number,
  limits: {
    overrides?: Readonly<Record<string, number>>
    holdLimits?: Readonly<Record<string, number>>
    spareRideS?: number
  } = {},
): void {
  const { overrides, holdLimits } = limits
  let spareRideS = limits.spareRideS ?? Infinity
  for (let i = 0; i < segments.length - 1; i += 1) {
    const a = segments[i]!
    const b = segments[i + 1]!
    // Moving a video boundary independently changes its real-time speed or crosses a cut point.
    if (a.kind === 'clip' || b.kind === 'clip') continue
    // A manual pause has an exact length, even when the rest of the film follows the beat.
    if (
      (a.kind === 'hold' && overrides?.[a.eventId] !== undefined) ||
      (b.kind === 'hold' && overrides?.[b.eventId] !== undefined)
    )
      continue
    const beat = nearestBeat(beats, a.t1, tolerance)
    if (beat === null) continue
    if (beat - a.t0 < MIN_SEGMENT_S[a.kind] || b.t1 - beat < MIN_SEGMENT_S[b.kind]) continue
    // A shorter intro must not let either edge push a pause past its editable maximum.
    if (
      a.kind === 'hold' &&
      beat - a.t0 > (holdLimits?.[a.eventId] ?? Infinity) + FILM_TIME_EPSILON_S
    )
      continue
    if (
      b.kind === 'hold' &&
      b.t1 - beat > (holdLimits?.[b.eventId] ?? Infinity) + FILM_TIME_EPSILON_S
    )
      continue
    const rideDelta = (beat - a.t1) * (Number(a.kind === 'ride') - Number(b.kind === 'ride'))
    if (spareRideS + rideDelta < -FILM_TIME_EPSILON_S) continue
    spareRideS += rideDelta
    a.t1 = beat
    b.t0 = beat
  }
}

/**
 * Cumulative pacing cost along the track. A metre costs 1 by default, more on climbs and near
 * events, so when cost is spread evenly over film time those stretches play slower. Distance
 * (not ride time) drives the film, so stops take no film time at all.
 *
 * @param points - Prepared track.
 * @param events - Events the film slows down for.
 * @param style - Pace weights.
 * @returns Cost at each track point, starting at 0.
 */
export function pacingCost(
  points: readonly AlignedTrackPoint[],
  events: readonly FilmEvent[],
  style: FilmStyle = FILM_TEMPLATES.documentary,
): Float64Array {
  const total = routeLength(points)
  const window = Math.min(600, Math.max(150, total * 0.02))
  const weights = points.map((p) => {
    let w = (p.gradePct ?? 0) >= CLIMB_GRADE_PCT ? style.climbWeight : 1
    for (const e of events) {
      const near = 1 - Math.abs(p.distanceM - e.distanceM) / window
      if (near > 0) w = Math.max(w, 1 + style.eventWeight * near)
    }
    return w
  })
  // Smooth the weights so the pace never changes abruptly between neighbouring samples.
  const smoothed = new Float64Array(points.length)
  for (const { start, end } of trackSegments(points.length, (i) => !!points[i]!.breakBefore)) {
    for (let i = start; i < end; i++) {
      let sum = 0
      let n = 0
      for (let j = Math.max(start, i - 5); j <= Math.min(end - 1, i + 5); j += 1) {
        sum += weights[j]!
        n += 1
      }
      smoothed[i] = sum / n
    }
  }
  const cost = new Float64Array(points.length)
  for (let i = 1; i < points.length; i += 1) {
    const len = points[i]!.distanceM - points[i - 1]!.distanceM
    cost[i] = cost[i - 1]! + len * ((smoothed[i]! + smoothed[i - 1]!) / 2)
  }
  return cost
}

function searchSorted(values: Float64Array, x: number): number {
  let lo = 0
  let hi = values.length - 1
  if (hi <= 0 || x <= values[0]!) return 0
  if (x >= values[hi]!) return hi
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (values[mid]! <= x) lo = mid
    else hi = mid
  }
  return lo
}

/** Linear lookup of `ys` at `x` on the increasing `xs`. */
function interp(xs: Float64Array, ys: Float64Array, x: number): number {
  const i = searchSorted(xs, x)
  const j = Math.min(xs.length - 1, i + 1)
  const span = xs[j]! - xs[i]!
  const f = span > 0 ? Math.min(1, Math.max(0, (x - xs[i]!) / span)) : 0
  return ys[i]! + (ys[j]! - ys[i]!) * f
}

/**
 * Builds the film's script from the route and the moments to feature.
 *
 * Holds are kept in priority order (summit, footage, then photos) while the ride keeps at
 * least the style's minimum share of the film. With music, the cuts between segments move onto
 * nearby beats. Highlight cards start where the ride reaches their moment (shifted by the user,
 * and onto a beat) and stay clear of each other and of the holds, finishing before a hold when they
 * would run into it; one that would show more than 1.5 s after its moment, or not fit before the
 * outro, is dropped. Place cards appear where the route enters a new place.
 *
 * @param points - Prepared track with non-decreasing distance, at least two points.
 * @param events - Events to feature, in any order.
 * @param options - Film length, frame rate, style and the user's edits.
 * @returns The script.
 */
export function buildFilmScript(
  points: readonly AlignedTrackPoint[],
  events: readonly FilmEvent[],
  options: FilmScriptOptions,
): FilmScript {
  const { durationS, fps, holdOverrides, cardShifts, beats, rideDistanceAt } = options
  const style = options.style ?? FILM_TEMPLATES.documentary
  const totalM = routeLength(points)
  const { intro, outro } = introOutro(durationS)
  const distances = Float64Array.from(points.map((p) => p.distanceM))

  // Holds, by priority, within the budget the ride leaves.
  const holdBudget = filmHoldBudget(durationS, style)
  const holdCandidates = events
    .filter((e) => holdLength(e, style, holdOverrides) !== null)
    .sort((a, b) =>
      a.kind === b.kind
        ? a.distanceM - b.distanceM
        : (HOLD_PRIORITY[a.kind] ?? 9) - (HOLD_PRIORITY[b.kind] ?? 9),
    )
  const holds: { event: FilmEvent; len: number; d1: number }[] = []
  let holdTotal = 0
  for (const e of holdCandidates) {
    let len = holdLength(e, style, holdOverrides)!
    // An edit made before shortening a film must not make the selected pause disappear.
    if (e.kind !== 'clip' && holdOverrides?.[e.id] !== undefined) {
      const limit = holdLimit(holdBudget - holdTotal)
      if (limit < HOLD_RANGE_S[0]) continue
      len = Math.min(limit, Math.max(HOLD_RANGE_S[0], len))
    }
    if (holdTotal + len > holdBudget + FILM_TIME_EPSILON_S) continue
    const d1 =
      e.kind === 'clip' && e.clip && rideDistanceAt
        ? Math.max(e.distanceM, Math.min(totalM, rideDistanceAt(e.clip.rideTimeS + len)))
        : e.distanceM
    // Reject conflicts before charging the budget. A clip cannot cross an earlier choice,
    // nor can we replay the same seconds from a second camera during a stop.
    if (
      holds.some(({ event, len: otherLength, d1: end }) => {
        if (
          event.clip &&
          e.clip &&
          e.clip.rideTimeS < event.clip.rideTimeS + otherLength - FILM_TIME_EPSILON_S &&
          event.clip.rideTimeS < e.clip.rideTimeS + len - FILM_TIME_EPSILON_S
        )
          return true
        if (event.distanceM <= e.distanceM) return e.distanceM < end - 1e-6
        return event.distanceM < d1 - 1e-6
      })
    )
      continue
    holds.push({ event: e, len, d1 })
    holdTotal += len
  }
  holds.sort((a, b) => a.event.distanceM - b.event.distanceM)

  // A rejected camera excerpt must not slow the route around its unused cut.
  const kept = new Set(holds.map(({ event }) => event))
  const cost = pacingCost(
    points,
    events.filter((e) => e.kind !== 'clip' || kept.has(e)),
    style,
  )
  const totalCost = cost[cost.length - 1]!
  // Real-time footage already advances the route from c0 to c1. Only the gaps
  // between accepted excerpts share the remapped riding time.
  let coveredUntil = 0
  let movingCost = 0
  const placed = holds.map(({ event, len, d1 }) => {
    const c0 = Math.max(coveredUntil, interp(distances, cost, event.distanceM))
    const c1 = d1 === event.distanceM ? c0 : Math.max(c0, interp(distances, cost, d1))
    movingCost += c0 - coveredUntil
    coveredUntil = c1
    return { event, len, d1, c0, c1 }
  })
  movingCost += totalCost - coveredUntil
  const rideS = durationS - intro - outro - holdTotal
  const secondsPerCost = movingCost > 0 ? rideS / movingCost : 0

  const segments: FilmSegment[] = [{ kind: 'intro', t0: 0, t1: intro }]
  let t = intro
  let c = 0
  for (const { event: h, len, d1, c0, c1 } of placed) {
    if (c0 > c) {
      const t1 = t + (c0 - c) * secondsPerCost
      segments.push({ kind: 'ride', t0: t, t1, c0: c, c1: c0 })
      t = t1
    }
    if (h.kind === 'clip') {
      segments.push({ kind: 'clip', t0: t, t1: t + len, d0: h.distanceM, d1, eventId: h.id })
    } else {
      segments.push({ kind: 'hold', t0: t, t1: t + len, distanceM: h.distanceM, eventId: h.id })
    }
    t += len
    c = c1
  }
  // If footage covers every metre, keep the finish in view instead of slowing the video.
  if (totalCost > c || movingCost === 0) {
    segments.push({ kind: 'ride', t0: t, t1: durationS - outro, c0: c, c1: totalCost })
    t = durationS - outro
  }
  segments.push({ kind: 'outro', t0: t, t1: durationS })
  const spareRideS = holdBudget - holdTotal
  const holdLimits = Object.fromEntries(
    holds.map(({ event, len }) => [event.id, holdLimit(spareRideS + len)]),
  )
  snapCutsToBeats(segments, beats, style.beatSnapS, {
    overrides: holdOverrides,
    holdLimits,
    spareRideS,
  })
  const introEnd = segments[0]!.t1
  const outroStart = segments[segments.length - 1]!.t0

  const script: FilmScript = {
    durationS,
    fps,
    frameCount: Math.round(durationS * fps),
    totalM,
    segments,
    cards: [],
    usedEventIds: placed.map(({ event }) => event.id),
    holdLimits,
    distances,
    cost,
  }

  const cards: FilmCard[] = [
    { id: 'intro', kind: 'intro', t0: options.highlight ? 0 : 0.2, t1: introEnd + 0.6 },
  ]
  for (const seg of segments) {
    if (seg.kind === 'hold' || seg.kind === 'clip') {
      const e = placed.find(({ event }) => event.id === seg.eventId)!.event
      cards.push({ id: e.id, kind: e.kind, t0: seg.t0, t1: seg.t1 })
    }
  }
  // Highlight cards stay clear of each other and of the holds' cards: one starting inside a hold
  // waits for it to end, and one running into a hold is cut short there (or waits when that would
  // leave it too short to read).
  const blocked = segments
    .filter((s) => s.kind === 'hold' || s.kind === 'clip')
    .map((s) => ({ t0: s.t0 - CARD_GAP_S, t1: s.t1 + CARD_GAP_S }))
  let lastHighlightEnd = introEnd
  const highlights = events
    .filter((e) => holdLength(e, style, holdOverrides) === null)
    .map((e) => {
      const wanted = timeAtDistance(script, e.distanceM) - 0.4 + (cardShifts?.[e.id] ?? 0)
      return { e, wanted: nearestBeat(beats, wanted, style.beatSnapS) ?? wanted }
    })
    .sort((a, b) => a.wanted - b.wanted)
  for (const { e, wanted } of highlights) {
    const earliest = lastHighlightEnd + CARD_GAP_S
    let start = Math.max(wanted, earliest)
    let end = start + style.cardS
    for (const b of blocked) {
      if (b.t1 <= start || b.t0 >= end) continue
      const before = b.t0 - style.cardS
      if (b.t0 - start >= MIN_CARD_S) {
        end = b.t0
      } else if (before >= earliest && before >= introEnd) {
        // Finish just before the hold rather than after it, while the moment is still on screen.
        start = before
        end = b.t0
      } else {
        start = b.t1
        end = start + style.cardS
      }
    }
    if (start - wanted > MAX_CARD_DELAY_S) continue
    if (end > outroStart || blocked.some((b) => b.t0 < end && b.t1 > start)) continue
    cards.push({ id: e.id, kind: e.kind, t0: start, t1: end })
    lastHighlightEnd = end
    script.usedEventIds.push(e.id)
  }

  // Place cards sit in their own corner, so they keep clear of each other and of the photos and
  // summit shown during holds, not of highlight cards.
  let lastPlaceEnd = introEnd
  ;(options.places ?? []).forEach((place, i) => {
    const at = timeAtDistance(script, place.distanceM)
    let start = Math.max(nearestBeat(beats, at, style.beatSnapS) ?? at, lastPlaceEnd + CARD_GAP_S)
    for (const b of blocked) if (b.t0 < start + style.placeS && b.t1 > start) start = b.t1
    const end = start + style.placeS
    if (end > outroStart || blocked.some((b) => b.t0 < end && b.t1 > start)) return
    cards.push({ id: `place-${i}`, kind: 'place', t0: start, t1: end, label: place.label })
    lastPlaceEnd = end
  })

  cards.push({ id: 'outro', kind: 'outro', t0: outroStart + 0.7, t1: durationS })
  script.cards = cards.sort((a, b) => a.t0 - b.t0)
  return script
}

/** The segment playing at film time `t` (clamped to the film). */
export function segmentAt(script: FilmScript, t: number): FilmSegment {
  const clamped = Math.min(script.durationS, Math.max(0, t))
  return (
    script.segments.find((s) => clamped >= s.t0 && clamped < s.t1) ??
    script.segments[script.segments.length - 1]!
  )
}

/**
 * Distance along the route shown at film time `t`: 0 through the intro, the remapped ride
 * position during ride segments, frozen during holds, and the finish through the outro.
 */
export function distanceAt(script: FilmScript, t: number): number {
  const seg = segmentAt(script, t)
  switch (seg.kind) {
    case 'intro':
      return 0
    case 'outro':
      return script.totalM
    case 'hold':
      return seg.distanceM
    case 'clip': {
      const f = seg.t1 > seg.t0 ? (t - seg.t0) / (seg.t1 - seg.t0) : 0
      return seg.d0 + (seg.d1 - seg.d0) * Math.min(1, Math.max(0, f))
    }
    case 'ride': {
      const f = seg.t1 > seg.t0 ? (t - seg.t0) / (seg.t1 - seg.t0) : 1
      const c = seg.c0 + (seg.c1 - seg.c0) * Math.min(1, Math.max(0, f))
      return interp(script.cost, script.distances, c)
    }
  }
}

/** The first film time at which the ride reaches `distanceM`. */
export function timeAtDistance(script: FilmScript, distanceM: number): number {
  const c = interp(script.distances, script.cost, distanceM)
  for (const seg of script.segments) {
    if (seg.kind === 'ride' && c >= seg.c0 && c <= seg.c1) {
      return seg.c1 > seg.c0
        ? seg.t0 + ((c - seg.c0) / (seg.c1 - seg.c0)) * (seg.t1 - seg.t0)
        : seg.t0
    }
    if (seg.kind === 'hold' && Math.abs(seg.distanceM - distanceM) < 1e-6) return seg.t0
    if (seg.kind === 'clip' && distanceM >= seg.d0 && distanceM <= seg.d1) {
      return seg.d1 > seg.d0
        ? seg.t0 + ((distanceM - seg.d0) / (seg.d1 - seg.d0)) * (seg.t1 - seg.t0)
        : seg.t0
    }
  }
  return c <= 0 ? (script.segments[0]?.t1 ?? 0) : script.durationS
}

/** Cards visible at film time `t`, each with a 0–1 fade and its own elapsed time. */
export function activeCards(
  script: FilmScript,
  t: number,
  fadeS = 0.35,
): { card: FilmCard; alpha: number; localT: number }[] {
  return script.cards
    .filter((card) => t >= card.t0 && t <= card.t1)
    .map((card) => {
      // An immediate intro doubles as the first-frame cover of a highlight.
      const localT = t - card.t0 + (card.kind === 'intro' && card.t0 === 0 ? 0.85 : 0)
      const fadeIn = Math.min(1, localT / fadeS)
      // The outro card stays to the last frame.
      const fadeOut = card.kind === 'outro' ? 1 : Math.min(1, (card.t1 - t) / fadeS)
      return { card, alpha: Math.max(0, Math.min(fadeIn, fadeOut)), localT }
    })
}
