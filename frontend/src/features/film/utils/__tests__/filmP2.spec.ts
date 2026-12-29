import { describe, expect, it } from 'vitest'

import type { RoutePlace } from '@/features/activities/utils/routePlaces'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { detectBeats, filmBeats } from '../filmAudio'
import { dayPart, hookSuggestions, season, titleSuggestions, type CopyFacts } from '../filmCopy'
import { DEFAULT_FILM_EDITS, parseFilmEdits } from '../filmEdits'
import { detectFilmEvents, type FilmEvent } from '../filmEvents'
import { buildFilmPlaces, distinctPlaces, placeAtDistance } from '../filmPlaces'
import {
  buildFilmScript,
  nearestBeat,
  snapCutsToBeats,
  timeAtDistance,
  type FilmSegment,
} from '../filmScript'
import { FILM_TEMPLATE_IDS, FILM_TEMPLATES } from '../filmStyle'
import { prepareFilmTrack } from '../filmTrack'

/** 10 km north, flat to 3 km, 10 % climb to 6 km, descent to 8 km, flat. */
function ride(): AlignedTrackPoint[] {
  const pts: AlignedTrackPoint[] = []
  for (let i = 0; i <= 500; i += 1) {
    const d = i * 20
    const ele =
      d <= 3000
        ? 100
        : d <= 6000
          ? 100 + (d - 3000) * 0.1
          : d <= 8000
            ? 400 - (d - 6000) * 0.1
            : 200
    pts.push({
      index: i,
      lat: 40 + d / 111_320,
      lng: 116,
      distanceM: d,
      elevationM: ele,
      gradePct: d > 3000 && d <= 6000 ? 10 : d > 6000 && d <= 8000 ? -10 : 0,
      speedKmh: d === 7000 ? 62 : 25,
      hr: null,
      power: null,
      cadence: null,
      bearing: 0,
      timeS: i * 3,
    })
  }
  return prepareFilmTrack(pts, 0)
}
const RIDE = ride()
const photo = (id: string, d: number) => ({
  id,
  lat: 40 + d / 111_320,
  lng: 116,
  url: '',
  thumbUrl: '',
  takenAt: null,
})
const EVENTS = detectFilmEvents(RIDE, [photo('a', 2000)], null)
const holdLengths = (segs: FilmSegment[]) =>
  segs.filter((s) => s.kind === 'hold').map((s) => +(s.t1 - s.t0).toFixed(3))

describe('beat detection', () => {
  /** A click every `period` seconds over quiet noise, at 22.05 kHz. */
  function clicks(bpm: number, seconds: number, firstAt = 0.3): Float32Array {
    const rate = 22_050
    const out = new Float32Array(rate * seconds)
    let seed = 1
    for (let i = 0; i < out.length; i += 1) {
      seed = (seed * 16807) % 2147483647
      out[i] = ((seed / 2147483647) * 2 - 1) * 0.01
    }
    for (let t = firstAt; t < seconds; t += 60 / bpm) {
      const start = Math.round(t * rate)
      for (let k = 0; k < 400 && start + k < out.length; k += 1)
        out[start + k]! += Math.exp(-k / 80)
    }
    return out
  }

  it.each([90, 120, 150])('finds %s BPM and lands on the clicks', (bpm) => {
    const grid = detectBeats(clicks(bpm, 20), 22_050)
    expect(grid.bpm).toBeGreaterThan(bpm * 0.97)
    expect(grid.bpm).toBeLessThan(bpm * 1.03)
    // Phase: every detected beat is within 40 ms of a click.
    const period = 60 / bpm
    for (const b of grid.beats.slice(0, 20)) {
      const off = (((b - 0.3) % period) + period) % period
      expect(Math.min(off, period - off)).toBeLessThan(0.04)
    }
  })

  it('finds nothing in silence or a very short clip', () => {
    expect(detectBeats(new Float32Array(22_050 * 10), 22_050).beats).toEqual([])
    expect(detectBeats(clicks(120, 1), 22_050).beats).toEqual([])
  })

  it('moves the grid onto the film clock from the start offset', () => {
    const beats = filmBeats({ bpm: 120, beats: [0.25, 0.75, 1.25] }, 1, 3)
    expect(beats[0]).toBeCloseTo(0.25)
    expect(beats.length).toBe(6)
    expect(beats.every((b) => b >= 0 && b <= 3)).toBe(true)
    expect(filmBeats({ bpm: 0, beats: [] }, 0, 3)).toEqual([])
  })
})

describe('snapping cuts to beats', () => {
  it('moves cuts within the tolerance and keeps the length', () => {
    const segs: FilmSegment[] = [
      { kind: 'intro', t0: 0, t1: 2.6 },
      { kind: 'ride', t0: 2.6, t1: 10.2, c0: 0, c1: 1 },
      { kind: 'hold', t0: 10.2, t1: 13.4, distanceM: 1, eventId: 'x' },
      { kind: 'ride', t0: 13.4, t1: 26.4, c0: 1, c1: 2 },
      { kind: 'outro', t0: 26.4, t1: 30 },
    ]
    snapCutsToBeats(segs, [2.5, 10, 13.5, 26.8], 0.25)
    expect(segs.map((s) => [s.t0, s.t1])).toEqual([
      [0, 2.5],
      [2.5, 10],
      [10, 13.5],
      [13.5, 26.4],
      [26.4, 30],
    ])
    expect(nearestBeat([1, 2, 3], 2.2, 0.25)).toBe(2)
    expect(nearestBeat([1, 2, 3], 2.4, 0.25)).toBeNull()
    expect(nearestBeat(undefined, 2, 1)).toBeNull()
  })

  it('keeps every segment above its minimum', () => {
    const segs: FilmSegment[] = [
      { kind: 'intro', t0: 0, t1: 1.1 },
      { kind: 'ride', t0: 1.1, t1: 1.6, c0: 0, c1: 1 },
      { kind: 'outro', t0: 1.6, t1: 3.2 },
    ]
    snapCutsToBeats(segs, [0.8, 1.9], 0.4)
    expect(segs[0]!.t1).toBe(1.1)
    expect(segs[1]!.t1).toBe(1.6)
  })

  it('lands holds on beats in the built script', () => {
    const beats = Array.from({ length: 61 }, (_, i) => i * 0.5)
    const s = buildFilmScript(RIDE, EVENTS, {
      durationS: 30,
      fps: 30,
      beats,
      style: FILM_TEMPLATES.beat,
    })
    for (const seg of s.segments.slice(1)) {
      expect(Math.abs(seg.t0 * 2 - Math.round(seg.t0 * 2))).toBeLessThan(1e-9)
    }
    expect(s.segments[s.segments.length - 1]!.t1).toBe(30)
  })
})

describe('templates and edits', () => {
  it.each([
    ['beat', 2.2],
    ['documentary', 3.7],
    ['climb', 3.7],
  ] as const)(
    'keeps an oversized summit in a 15s %s draft without taking ride time',
    (template, limit) => {
      const summit = EVENTS.find((e) => e.kind === 'summit')!
      const style = FILM_TEMPLATES[template]
      for (const requested of [0.8, limit, limit + 0.1, 6]) {
        const script = buildFilmScript(RIDE, EVENTS, {
          durationS: 15,
          fps: 30,
          style,
          holdOverrides: { [summit.id]: requested },
        })
        expect(script.usedEventIds).toContain(summit.id)
        expect(holdLengths(script.segments)).toContain(Math.min(limit, requested))
        const rideTime = script.segments.reduce(
          (sum, seg) => sum + (seg.kind === 'ride' ? seg.t1 - seg.t0 : 0),
          0,
        )
        expect(rideTime).toBeGreaterThanOrEqual(15 * style.minRideShare)
      }
    },
  )

  it('preserves a manually chosen pause with the music grid on', () => {
    const summit = EVENTS.find((e) => e.kind === 'summit')!
    const script = buildFilmScript(RIDE, [summit], {
      durationS: 15,
      fps: 30,
      style: FILM_TEMPLATES.beat,
      holdOverrides: { [summit.id]: 2.2 },
      beats: Array.from({ length: 61 }, (_, i) => i * 0.25),
    })
    expect(holdLengths(script.segments)).toEqual([2.2])
  })

  it('keeps both snapped summit edges inside the inspector limit even if the opening shrinks', () => {
    const level = RIDE.map((p) => ({ ...p, gradePct: 0 }))
    const summit: FilmEvent = { id: 'top', kind: 'summit', distanceM: 5000, value: 100 }
    const script = buildFilmScript(level, [summit], {
      durationS: 15,
      fps: 30,
      style: FILM_TEMPLATES.climb,
      beats: [1.8, 5.35, 9.15],
    })
    expect(script.holdLimits.top).toBe(3.7)
    expect(holdLengths(script.segments)[0]).toBeLessThanOrEqual(script.holdLimits.top!)
    expect(script.segments[0]!.t1).toBe(1.8)
  })

  it('reserves the other accepted pause before offering the maximum length', () => {
    const summit = EVENTS.find((e) => e.kind === 'summit')!
    const options = { durationS: 30, fps: 30, style: FILM_TEMPLATES.beat }
    const first = buildFilmScript(RIDE, EVENTS, options)
    expect(first.holdLimits[summit.id]).toBe(5.7)
    const resized = buildFilmScript(RIDE, EVENTS, {
      ...options,
      holdOverrides: { [summit.id]: 5.7 },
    })
    expect(holdLengths(resized.segments)).toEqual([1.6, 5.7])
    expect(resized.holdLimits['photo-a']).toBe(1.6)
  })

  it('cannot borrow ride time for the intro or outro when the summit fills the budget', () => {
    const summit = EVENTS.find((e) => e.kind === 'summit')!
    const style = FILM_TEMPLATES.beat
    const { segments } = buildFilmScript(RIDE, [summit], {
      durationS: 15,
      fps: 30,
      style,
      holdOverrides: { [summit.id]: 2.2 },
      beats: [2.25, 12.25],
    })
    const moving = segments.reduce(
      (sum, seg) => sum + (seg.kind === 'ride' ? seg.t1 - seg.t0 : 0),
      0,
    )
    expect(moving).toBeGreaterThanOrEqual(15 * style.minRideShare)
  })

  it('uses the template hold lengths, and the user override over them', () => {
    const doc = buildFilmScript(RIDE, EVENTS, { durationS: 30, fps: 30 })
    const beat = buildFilmScript(RIDE, EVENTS, {
      durationS: 30,
      fps: 30,
      style: FILM_TEMPLATES.beat,
    })
    expect(holdLengths(doc.segments)).toEqual([3.2, 2.4])
    expect(holdLengths(beat.segments)).toEqual([1.6, 1.3])
    const edited = buildFilmScript(RIDE, EVENTS, {
      durationS: 30,
      fps: 30,
      holdOverrides: { 'photo-a': 5 },
    })
    expect(holdLengths(edited.segments)).toEqual([5, 2.4])
  })

  it('the climb template spends longer on the climb', () => {
    const climbTime = (style = FILM_TEMPLATES.documentary) => {
      const s = buildFilmScript(RIDE, [], { durationS: 30, fps: 30, style })
      const ride = s.segments.filter((x) => x.kind === 'ride')
      const total = ride.reduce((a, x) => a + x.t1 - x.t0, 0)
      return total
    }
    const share = (style = FILM_TEMPLATES.documentary) => {
      const s = buildFilmScript(RIDE, [], { durationS: 30, fps: 30, style })
      const seg = s.segments.find((x) => x.kind === 'ride')!
      if (seg.kind !== 'ride') return 0
      const cAt = (d: number) => s.cost[Math.round(d / 20)]!
      return (cAt(6000) - cAt(3000)) / (seg.c1 - seg.c0)
    }
    expect(climbTime()).toBeGreaterThan(0)
    expect(share(FILM_TEMPLATES.climb)).toBeGreaterThan(share(FILM_TEMPLATES.documentary) + 0.1)
  })

  it.each(FILM_TEMPLATE_IDS.flatMap((id) => [15, 30, 60].map((d) => [id, d] as const)))(
    'never shows a highlight card well after its moment (%s, %i s)',
    (id, durationS) => {
      const beats = Array.from({ length: durationS * 2 + 1 }, (_, i) => i * 0.5)
      const s = buildFilmScript(RIDE, EVENTS, {
        durationS,
        fps: 30,
        style: FILM_TEMPLATES[id],
        beats,
      })
      for (const card of s.cards) {
        const e = EVENTS.find((x) => x.id === card.id)
        if (!e || e.kind === 'photo' || e.kind === 'summit') continue
        expect(card.t0 - (timeAtDistance(s, e.distanceM) - 0.4)).toBeLessThanOrEqual(
          1.5 + FILM_TEMPLATES[id].beatSnapS,
        )
      }
    },
  )

  it('shifts a highlight card by the user edit', () => {
    const base = buildFilmScript(RIDE, EVENTS, { durationS: 30, fps: 30 })
    const id = EVENTS.find((e) => e.kind === 'maxSpeed')!.id
    const moved = buildFilmScript(RIDE, EVENTS, {
      durationS: 30,
      fps: 30,
      cardShifts: { [id]: -1 },
    })
    const at = (s: typeof base) => s.cards.find((c) => c.id === id)!.t0
    expect(at(moved)).toBeCloseTo(at(base) - 1, 5)
  })

  it('places cards keep clear of each other and of holds', () => {
    const places = [
      { distanceM: 1900, label: 'A' },
      { distanceM: 2100, label: 'B' },
      { distanceM: 8000, label: 'C' },
    ]
    const s = buildFilmScript(RIDE, EVENTS, { durationS: 30, fps: 30, places })
    const cards = s.cards.filter((c) => c.kind === 'place')
    expect(cards.map((c) => c.label)).toEqual(['A', 'B', 'C'])
    const holds = s.segments.filter((x) => x.kind === 'hold')
    for (const c of cards) expect(holds.some((h) => h.t0 < c.t1 && h.t1 > c.t0)).toBe(false)
    for (let i = 1; i < cards.length; i += 1) expect(cards[i]!.t0).toBeGreaterThan(cards[i - 1]!.t1)
  })
})

describe('places', () => {
  const pts: RoutePlace[] = [
    {
      distanceM: 0,
      latitude: 0,
      longitude: 0,
      locality: '北京市',
      sublocality: '海淀区',
      region: null,
    },
    {
      distanceM: 1000,
      latitude: 0,
      longitude: 0,
      locality: '北京市',
      sublocality: '海淀区',
      region: null,
    },
    {
      distanceM: 2000,
      latitude: 0,
      longitude: 0,
      locality: '北京市',
      sublocality: null,
      region: null,
    },
    {
      distanceM: 3000,
      latitude: 0,
      longitude: 0,
      locality: '北京市',
      sublocality: '石景山区',
      region: null,
    },
    { distanceM: 4000, latitude: 0, longitude: 0, locality: null, sublocality: null, region: null },
    {
      distanceM: 5000,
      latitude: 0,
      longitude: 0,
      locality: '北京市',
      sublocality: '海淀区',
      region: null,
    },
  ]

  it('makes a card where the route enters a new place, not at the start', () => {
    expect(buildFilmPlaces(pts)).toEqual([
      { distanceM: 2000, label: '北京市' },
      { distanceM: 3000, label: '北京市 · 石景山区' },
      { distanceM: 5000, label: '北京市 · 海淀区' },
    ])
  })

  it('names the place at a distance and lists distinct places', () => {
    expect(placeAtDistance(pts, 0)).toBe('海淀区')
    expect(placeAtDistance(pts, 4500)).toBe('石景山区')
    expect(placeAtDistance([], 10)).toBeNull()
    expect(distinctPlaces(pts)).toEqual(['海淀区', '北京市', '石景山区'])
  })
})

describe('copy suggestions', () => {
  const facts: CopyFacts = {
    distance: '21.4 km',
    gain: '290 m',
    gainM: 290,
    maxGradePct: 9.6,
    maxSpeed: '69.0 km/h',
    duration: '1:01:46',
    place: '海淀区',
    summitPlace: '香山',
    placeCount: 3,
    photoCount: 2,
    startHour: 7,
    month: 11,
    southern: false,
  }

  it('offers only titles whose values are known, the plain one last', () => {
    expect(titleSuggestions(facts).map((s) => s.key.split('.').pop())).toEqual([
      'summit',
      'season',
      'dayPart',
      'place',
      'distance',
    ])
    const bare = {
      ...facts,
      place: null,
      summitPlace: null,
      startHour: null,
      month: null,
      gain: null,
      gainM: null,
    }
    expect(titleSuggestions(bare).map((s) => s.key.split('.').pop())).toEqual(['distance'])
  })

  it('offers opening lines from what stands out', () => {
    expect(hookSuggestions(facts).map((s) => s.key.split('.').pop())).toEqual([
      'steep',
      'photos',
      'places',
      'speed',
      'time',
    ])
    expect(hookSuggestions(facts)[0]!.params).toEqual({ grade: 10, gain: '290 m' })
  })

  it('knows the time of day and the season', () => {
    expect([4, 6, 9, 12, 15, 18, 22].map(dayPart)).toEqual([
      'night',
      'dawn',
      'morning',
      'noon',
      'afternoon',
      'evening',
      'night',
    ])
    expect(season(11, false)).toBe('autumn')
    expect(season(11, true)).toBe('spring')
    expect(season(1, false)).toBe('winter')
  })
})

describe('stored edits', () => {
  it('keeps valid fields and defaults the rest', () => {
    const raw = JSON.stringify({
      template: 'beat',
      aspect: 'sideways',
      durationS: 60,
      title: 7,
      excluded: ['a', 3],
      holds: { a: 99, b: 'x', c: 2 },
      shifts: { a: -9 },
      musicVolume: 2,
    })
    const e = parseFilmEdits(raw)
    expect(e.template).toBe('beat')
    expect(e.aspect).toBe('landscape')
    expect(e.durationS).toBe(60)
    expect(e.title).toBe('')
    expect(e.excluded).toEqual(['a'])
    expect(e.holds).toEqual({ a: 6, c: 2 })
    expect(e.shifts).toEqual({ a: -4 })
    expect(e.musicVolume).toBe(DEFAULT_FILM_EDITS.musicVolume)
    expect(parseFilmEdits('not json')).toEqual(DEFAULT_FILM_EDITS)
    expect(parseFilmEdits(null)).toEqual(DEFAULT_FILM_EDITS)
  })

  it('keeps a 30 or 60 fps frame rate and defaults to 30', () => {
    expect(DEFAULT_FILM_EDITS.fps).toBe(30)
    expect(parseFilmEdits(JSON.stringify({ fps: 60 })).fps).toBe(60)
    expect(parseFilmEdits(JSON.stringify({ fps: 24 })).fps).toBe(30)
    expect(parseFilmEdits(JSON.stringify({})).fps).toBe(30)
  })

  it('parses HUD style and clip inset while preserving legacy showDashboard=false', () => {
    expect(parseFilmEdits(JSON.stringify({ showDashboard: false })).hudStyle).toBe('off')
    expect(
      parseFilmEdits(JSON.stringify({ hudStyle: 'telemetry', clipInset: 'map' })),
    ).toMatchObject({ hudStyle: 'telemetry', clipInset: 'map' })
    expect(parseFilmEdits(JSON.stringify({ hudStyle: 'neon', clipInset: 'globe' }))).toMatchObject({
      hudStyle: null,
      clipInset: 'route',
    })
  })
})

// Keep the type import used.
export type { FilmEvent }
