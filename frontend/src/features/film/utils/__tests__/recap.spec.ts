import { describe, expect, it, vi } from 'vitest'
import * as recap from '../recapScript'
import * as renderer from '../filmRenderer'

import { flyBetween, gapLinks, recapCameraAt, RecapMap } from '../recapRenderer'
import {
  buildRecapScript,
  homeRides,
  recapHighlights,
  recapStateAt,
  robustBounds,
  type RecapRide,
} from '../recapScript'

const DAY = 86_400_000
function ride(i: number, dayOfYear: number, distance = 30_000, gain = 200): RecapRide {
  const startMs = Date.UTC(2026, 0, 1) + dayOfYear * DAY
  const d = new Date(startMs)
  return {
    id: `r${i}`,
    name: `Ride ${i}`,
    startMs,
    chapter: d.getUTCMonth(),
    day: d.toISOString().slice(0, 10),
    distance,
    gain,
    timerS: 3600,
    points: [
      [116 + i * 0.01, 40],
      [116 + i * 0.01, 40.1],
    ],
  }
}

// Three rides in January, one each in May and November.
const RIDES = [ride(0, 2), ride(1, 5), ride(2, 9, 120_000, 1500), ride(3, 130), ride(4, 310)]

it('computes the home cluster just once when fitting a large recap', async () => {
  const home = vi.spyOn(recap, 'homeRides').mockReturnValue(new Set([0]))
  const base = vi
    .spyOn(renderer, 'createFilmBaseMap')
    .mockRejectedValueOnce(new Error('stop before tiles'))
  try {
    const map = new RecapMap(document.createElement('div'), {
      width: 800,
      height: 400,
      basemap: 'satellite',
      accent: 'red',
    })
    await expect(map.init(Array.from({ length: 501 }, (_, i) => ride(i, 1)))).rejects.toThrow(
      'stop before tiles',
    )
    expect(home).toHaveBeenCalledTimes(1)
  } finally {
    base.mockRestore()
    home.mockRestore()
  }
})

it('reveals one segment at a time and projects the active head at the same distance', async () => {
  const setData = vi.fn<(data: GeoJSON.FeatureCollection<GeoJSON.LineString>) => void>()
  const setPaintProperty = vi.fn<(id: string, property: string, value: unknown) => void>()
  const map = {
    addSource: vi.fn<() => void>(),
    addLayer: vi.fn<() => void>(),
    jumpTo: vi.fn<() => void>(),
    getSource: () => ({ setData }),
    setPaintProperty,
    project: ({ lng, lat }: { lng: number; lat: number }) => ({ x: lng, y: lat }),
  }
  const base = vi
    .spyOn(renderer, 'createFilmBaseMap')
    .mockResolvedValue({ map } as unknown as Awaited<ReturnType<typeof renderer.createFilmBaseMap>>)
  const tiles = vi.spyOn(renderer, 'waitForMapTiles').mockResolvedValue(true)
  try {
    const layer = new RecapMap(document.createElement('div'), {
      width: 800,
      height: 400,
      basemap: 'satellite',
      accent: 'red',
    })
    const trip: RecapRide = {
      ...ride(0, 1),
      points: [
        [0, 10],
        [45, 10],
        [90, 10],
        [135, 10],
      ],
      breaks: [2],
    }
    await layer.init([trip])
    const state = recapStateAt(buildRecapScript([trip], 30, 30), 0)
    const camera = { center: [0, 10] as [number, number], zoom: 4, pitch: 0, bearing: 0 }
    for (const progress of [0.25, 0.75, 0.25]) {
      const head = layer.setFrame(camera, { ...state, active: { index: 0, progress } })
      const features = setData.mock.calls.at(-1)![0].features
      expect(features.map((f) => f.geometry.coordinates)).toEqual([
        progress < 0.5 ? trip.points.slice(0, 2) : trip.points.slice(2),
      ])
      const gradient = setPaintProperty.mock.calls
        .slice()
        .reverse()
        .find(([id]) => id === 'recap-active-line')![2]
      expect(gradient).toContain(0.5)
      expect(head).toEqual({
        x: expect.closeTo((progress < 0.5 ? 22.5 : 112.5) * renderer.FILM_PIXEL_RATIO),
        y: expect.closeTo(10 * renderer.FILM_PIXEL_RATIO),
      })
    }
  } finally {
    base.mockRestore()
    tiles.mockRestore()
  }
})

describe('recap script', () => {
  const s = buildRecapScript([...RIDES].reverse(), 30, 30)

  it('lays rides out in date order between the intro and the outro', () => {
    expect(s.slots.map((x) => x.ride.id)).toEqual(['r0', 'r1', 'r2', 'r3', 'r4'])
    expect(s.slots[0]!.t0).toBe(s.introS)
    for (let i = 1; i < s.slots.length; i += 1) {
      expect(s.slots[i]!.t0).toBeGreaterThan(s.slots[i - 1]!.t1 - 1e-9)
    }
    expect(s.slots[s.slots.length - 1]!.t1).toBeLessThanOrEqual(s.durationS - s.outroS + 1e-9)
    expect(s.frameCount).toBe(900)
  })

  it('keeps months apart but does not crush a busy month', () => {
    const gapJan = s.slots[1]!.t0 - s.slots[0]!.t0
    const gapToMay = s.slots[3]!.t0 - s.slots[2]!.t0
    expect(gapToMay).toBeGreaterThan(gapJan)
    expect(gapJan).toBeGreaterThan(0.5)
    expect(s.chapters.map((m) => m.chapter)).toEqual([0, 4, 10])
    expect(s.chapterCount).toBe(12)
  })

  it('counts up to the totals, with the ride being drawn partly counted', () => {
    const before = recapStateAt(s, 0)
    expect(before.totals.rides).toBe(0)
    expect(before.chapter).toBeNull()
    const slot = s.slots[2]!
    const mid = recapStateAt(s, (slot.t0 + slot.t1) / 2)
    expect(mid.done).toBe(2)
    expect(mid.active?.index).toBe(2)
    expect(mid.active?.progress).toBeCloseTo(0.5)
    expect(mid.totals.distance).toBeCloseTo(60_000 + 60_000)
    expect(mid.chapterDistance[0]).toBeCloseTo(120_000)
    const end = recapStateAt(s, s.durationS)
    expect(end.totals).toEqual({ rides: 5, distance: 240_000, gain: 2300, timerS: 18_000 })
    expect(end.active).toBeNull()
    expect(end.chapter).toBe(10)
  })

  it('handles a single ride and none', () => {
    const one = buildRecapScript([ride(0, 40)], 30, 30)
    expect(one.slots[0]!.t0).toBe(one.introS)
    expect(one.slots[0]!.t1).toBeGreaterThan(one.slots[0]!.t0)
    const none = buildRecapScript([], 30, 30)
    expect(none.slots).toEqual([])
    expect(recapStateAt(none, 10).totals.rides).toBe(0)
  })
})

describe('recap highlights and framing', () => {
  it('finds the longest ride, the biggest climb, riding days and the top month', () => {
    const h = recapHighlights([...RIDES, { ...ride(5, 9), id: 'same-day' }])
    expect(h.longest?.id).toBe('r2')
    expect(h.biggestClimb?.id).toBe('r2')
    expect(h.activeDays).toBe(5)
    expect(h.topChapter).toBe(0)
    expect(recapHighlights([]).topChapter).toBeNull()
  })

  it('frames where rides mostly are, ignoring a far-away trip', () => {
    const home = Array.from({ length: 60 }, (_, i) => ride(i, i))
    const far: RecapRide = {
      ...ride(99, 200),
      points: [
        [2.35, 48.85],
        [2.36, 48.86],
      ],
    }
    const b = robustBounds([...home, far])!
    expect(b[0][0]).toBeGreaterThan(100)
    expect(robustBounds([])).toBeNull()
  })
})

describe('recap camera', () => {
  const far = (i: number, day: number): RecapRide => ({
    ...ride(i, day),
    points: [
      [113.3, 23.1],
      [113.3, 23.2],
    ],
  })

  it('finds the home area by rides, not by points', () => {
    const rides = [
      ride(0, 1),
      ride(1, 2),
      ride(2, 3),
      {
        ...far(3, 4),
        points: Array.from({ length: 500 }, (_, k) => [113.3, 23 + k / 5000] as [number, number]),
      },
    ]
    expect([...homeRides(rides)].sort()).toEqual([0, 1, 2])
    expect(homeRides([])).toEqual(new Set())
  })

  it('flies between far shots by rising out and landing', () => {
    const a = { center: [116.3, 40] as [number, number], zoom: 11, bearing: 0, pitch: 40 }
    const b = { center: [113.3, 23.1] as [number, number], zoom: 12, bearing: 0, pitch: 40 }
    expect(flyBetween(a, b, 0)).toEqual(a)
    expect(flyBetween(a, b, 1).zoom).toBeCloseTo(12)
    expect(flyBetween(a, b, 0.5).zoom).toBeLessThan(6)
    const near = { ...a, center: [116.31, 40.01] as [number, number] }
    expect(flyBetween(a, near, 0.5).zoom).toBeGreaterThan(10)
  })

  it('goes to an away ride while it draws and comes home after', () => {
    const rides = [ride(0, 10), ride(1, 100), far(2, 200), ride(3, 300)]
    const s = buildRecapScript(rides, 30, 30)
    const home = { center: [116.3, 40] as [number, number], zoom: 11, bearing: 0, pitch: 40 }
    const awayCam = { center: [113.3, 23.15] as [number, number], zoom: 12, bearing: 0, pitch: 40 }
    const plan = { home, away: new Map([[2, awayCam]]) }
    const awaySlot = s.slots[2]!
    const during = recapCameraAt(plan, s, (awaySlot.t0 + awaySlot.t1) / 2)
    expect(during.center).toEqual(awayCam.center)
    const homeSlot = s.slots[3]!
    expect(recapCameraAt(plan, s, homeSlot.t1).center).toEqual(home.center)
    expect(recapCameraAt(plan, s, s.slots[0]!.t1).center).toEqual(home.center)
  })
})

describe('trips', () => {
  /** Three days heading south: 50, 150 and 100 km, each day starting where the last ended but one. */
  const day = (i: number, km: number, startLat: number, chapter: number): RecapRide => ({
    ...ride(i, 300 + chapter),
    chapter,
    distance: km * 1000,
    points: [
      [116, startLat],
      [116, startLat - km / 111],
    ],
  })
  const trip = [day(0, 50, 40, 0), day(1, 150, 40 - 50 / 111, 1), day(2, 100, 37, 2)]

  it('shares the film by distance, each day drawing over nearly all of its time', () => {
    const s = buildRecapScript(trip, 30, 30, { pacing: 'distance', chapterCount: 3 })
    const body = 30 - s.introS - s.outroS
    const lengths = s.slots.map((x, i) => (s.slots[i + 1]?.t0 ?? s.introS + body) - x.t0)
    expect(lengths[1]! / lengths[0]!).toBeCloseTo(3)
    expect(lengths[2]! / lengths[0]!).toBeCloseTo(2)
    for (const x of s.slots) expect(x.t1 - x.t0).toBeGreaterThan(1.5)
    expect(s.chapters.map((c) => c.chapter)).toEqual([0, 1, 2])
    expect(recapStateAt(s, 30).chapterDistance).toEqual([50_000, 150_000, 100_000])
    expect(recapHighlights(trip).topChapter).toBe(1)
  })

  it('links days that do not start where the last one ended', () => {
    const links = gapLinks(trip)
    expect(links.map((l) => l.properties.order)).toEqual([2])
    expect(links[0]!.geometry.coordinates[1]).toEqual([116, 37])
  })
})
