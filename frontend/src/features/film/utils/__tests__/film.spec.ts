import { describe, expect, it, vi } from 'vitest'
import type { Map as MapLibreMap } from 'maplibre-gl'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import {
  bearingDelta,
  buildFilmFrames,
  frameAtTime,
  gaussianSmooth,
  lerpCamera,
  unwrapBearings,
  type FilmCamera,
} from '../filmCamera'
import {
  buildFilmSummary,
  buildIntroLine,
  downsampleMiniRoute,
  downsampleProfile,
  filmChannels,
} from '../filmContent'
import { detectClimbs, detectFilmEvents, type FilmPhoto } from '../filmEvents'
import { rideLocalDay, rideStartMs } from '@/utils/datetime'
import { addFilmRoute, progressGradient, routeColorStops } from '../filmLayers'
import { buildFilmMapStyle, recommendedExaggeration } from '../filmRenderer'
import { activeCards, buildFilmScript, distanceAt, segmentAt, timeAtDistance } from '../filmScript'
import { indexAtDistance, prepareFilmTrack, sampleAtDistance } from '../filmTrack'

/**
 * A synthetic 10 km ride heading north, one sample every 20 m: flat to 3 km at 100 m, a 10 %
 * climb to 400 m at 6 km, a descent to 200 m at 8 km with a speed spike, then flat.
 */
function syntheticRide(): AlignedTrackPoint[] {
  const points: AlignedTrackPoint[] = []
  let timeS = 0
  for (let i = 0; i <= 500; i += 1) {
    const d = i * 20
    let ele = 100
    let speed = 25
    if (d > 3000 && d <= 6000) {
      ele = 100 + (d - 3000) * 0.1
      speed = 12
    } else if (d > 6000 && d <= 8000) {
      ele = 400 - (d - 6000) * 0.1
      speed = d === 7000 ? 62 : 48
    } else if (d > 8000) {
      ele = 200
    }
    if (i > 0) timeS += 20 / (speed / 3.6)
    const grade = d > 3000 && d <= 6000 ? 10 : d > 6000 && d <= 8000 ? -10 : 0
    points.push({
      index: i,
      lat: 40 + d / 111_320,
      lng: 116,
      distanceM: d,
      elevationM: ele,
      gradePct: grade,
      speedKmh: speed,
      hr: 120 + (d > 3000 && d <= 6000 ? 40 : 0),
      power: null,
      cadence: 85,
      bearing: 0,
      timeS,
    })
  }
  return points
}

const RIDE = prepareFilmTrack(syntheticRide(), 0)
const SPLIT = [
  ...RIDE.slice(0, 51),
  ...RIDE.slice(0, 51).map((p, i) => ({
    ...p,
    breakBefore: i === 0,
    distanceM: 1000 + p.distanceM,
    timeS: 900 + p.timeS!,
    lng: 116.04,
    elevationM: 900 + p.distanceM * 0.02,
    gradePct: 2,
    speedKmh: 50,
  })),
]
const START_MS = Date.UTC(2026, 10, 28, 1, 0, 0)

function photoAt(id: string, d: number): FilmPhoto {
  return {
    id,
    lat: 40 + d / 111_320,
    lng: 116.0001,
    url: `/p/${id}`,
    thumbUrl: `/t/${id}`,
    takenAt: null,
  }
}

describe('filmTrack', () => {
  it('keeps both ends of a recording gap without smoothing or interpolating across it', () => {
    const prepared = prepareFilmTrack(prepareFilmTrack(SPLIT, 0))
    expect(prepared).toHaveLength(SPLIT.length)
    expect(prepared[50]!.speedKmh).toBe(25)
    expect(prepared[51]).toMatchObject({ breakBefore: true, speedKmh: 50 })
    expect(sampleAtDistance(prepared, 999)).toMatchObject({ lng: 116, gradePct: 0, speedKmh: 25 })
    expect(sampleAtDistance(prepared, 1000)).toMatchObject({ lng: 116.04, timeS: 900 })
    expect(sampleAtDistance(prepared, 1001)).toMatchObject({
      lng: 116.04,
      gradePct: 2,
      speedKmh: 50,
    })
    expect(indexAtDistance(prepared.slice(50), 1000)).toBe(1)
  })

  it('does not turn a gap into a climb or a continuous elevation profile', () => {
    expect(detectClimbs(SPLIT)).toEqual([])
    const profile = downsampleProfile(SPLIT, 6)!
    expect(profile.d.filter((distance) => distance === 1000)).toHaveLength(2)
    expect(profile.breaks).toEqual([profile.d.lastIndexOf(1000)])
  })

  it('drops samples that do not move forward and smooths the HUD channels', () => {
    const base = syntheticRide().slice(0, 5)
    const withDup = [...base.slice(0, 3), { ...base[2]!, speedKmh: 99 }, ...base.slice(3)]
    const prepared = prepareFilmTrack(withDup, 1)
    expect(prepared.map((p) => p.distanceM)).toEqual([0, 20, 40, 60, 80])
    const spiky = prepareFilmTrack(
      base.map((p, i) => ({ ...p, speedKmh: i === 2 ? 55 : 25 })),
      1,
    )
    expect(spiky[2]!.speedKmh).toBeCloseTo(35)
    expect(base[2]!.speedKmh).toBe(25)
  })

  it('interpolates position and telemetry between samples', () => {
    const s = sampleAtDistance(RIDE, 3010)
    expect(s.distanceM).toBeCloseTo(3010)
    expect(s.elevationM).toBeCloseTo(101)
    expect(indexAtDistance(RIDE, 3010)).toBe(150)
    expect(sampleAtDistance(RIDE, -5).distanceM).toBe(0)
    expect(sampleAtDistance(RIDE, 1e9).distanceM).toBe(10_000)
  })

  it('keeps missing sensor values blank instead of borrowing the next reading', () => {
    const track = [{ ...RIDE[0]!, speedKmh: null, hr: null }, RIDE[1]!]
    expect(sampleAtDistance(track, 0)).toMatchObject({ speedKmh: null, hr: null })
    expect(sampleAtDistance(track, 10)).toMatchObject({ speedKmh: null, hr: null })
    expect(sampleAtDistance(track, 20)).toMatchObject({ speedKmh: 25, hr: 120 })
  })
})

describe('filmEvents', () => {
  it('keeps peak cards off endpoints on a two-point selection', () => {
    expect(detectFilmEvents(RIDE.slice(0, 2), [], START_MS)).toEqual([])
  })

  it('never relocates a recorded edge spike to an unrelated interior point', () => {
    const points = RIDE.map((p, i) => (i === 0 ? { ...p, speedKmh: 90 } : p))
    const events = detectFilmEvents(points, [], START_MS, { maxSpeedKmh: 90 })
    expect(events.some((e) => e.kind === 'maxSpeed')).toBe(false)
  })

  it('places a photo at the capture instant between GPS fixes', () => {
    const points = [RIDE[0]!, { ...RIDE[10]!, timeS: 10 }]
    const photo = { ...photoAt('a', 80), takenAt: new Date(START_MS + 4000).toISOString() }
    expect(
      detectFilmEvents(points, [photo], START_MS).find((e) => e.kind === 'photo')?.distanceM,
    ).toBeCloseTo(80)
  })

  it('detects a summit even with more samples than a function argument list can hold', () => {
    const points = [...Array<AlignedTrackPoint>(160000).fill(RIDE[0]!), ...RIDE]
    expect(detectFilmEvents(points, [], START_MS).find((e) => e.kind === 'summit')?.value).toBe(400)
  })

  it('finds the climb from its foot to its top', () => {
    const climbs = detectClimbs(RIDE)
    expect(climbs).toHaveLength(1)
    const c = climbs[0]!
    expect(RIDE[c.startIdx]!.distanceM).toBe(3000)
    expect(RIDE[c.topIdx]!.distanceM).toBe(6000)
    expect(c.gainM).toBeCloseTo(300)
    expect(c.avgGradePct).toBeCloseTo(10)
  })

  it('ignores small bumps', () => {
    const bumpy = RIDE.map((p) => ({
      ...p,
      elevationM: 100 + (p.index % 50 < 25 ? p.index % 25 : 25 - (p.index % 25)),
    }))
    expect(detectClimbs(bumpy)).toHaveLength(0)
  })

  it('detects photos, the climb, the summit and the top speed', () => {
    const events = detectFilmEvents(RIDE, [photoAt('a', 2000)], START_MS)
    const kinds = events.map((e) => e.kind)
    expect(kinds).toEqual(['photo', 'maxHr', 'climb', 'summit', 'maxSpeed'])
    expect(events.find((e) => e.kind === 'photo')!.distanceM).toBe(2000)
    expect(events.find((e) => e.kind === 'summit')!.value).toBe(400)
    expect(events.find((e) => e.kind === 'maxSpeed')).toMatchObject({ distanceM: 7000, value: 62 })
    expect(events.some((e) => e.kind === 'maxPower')).toBe(false)
  })

  it('shows the recorded maxima on peak cards, placed where the track peaks', () => {
    const events = detectFilmEvents(RIDE, [], START_MS, { maxSpeedKmh: 58.3, maxHr: null })
    expect(events.find((e) => e.kind === 'maxSpeed')).toMatchObject({
      distanceM: 7000,
      value: 58.3,
    })
    expect(events.find((e) => e.kind === 'maxHr')!.value).toBe(160)
  })

  it('places a photo by capture time when the timed position is near it', () => {
    // An out-and-back ride passes the same spot twice; the capture time picks the return leg.
    const out = RIDE.slice(0, 101)
    const back = out
      .slice(0, -1)
      .reverse()
      .map((p, i) => ({
        ...p,
        distanceM: 2000 + (i + 1) * 20,
        timeS: out[100]!.timeS! + (i + 1) * 3,
      }))
    const loop = [...out, ...back]
    const atReturn = loop.find((p) => p.distanceM === 3000)!
    const photo: FilmPhoto = {
      ...photoAt('b', 1000),
      takenAt: new Date(START_MS + atReturn.timeS! * 1000).toISOString(),
    }
    const placed = (p: FilmPhoto) =>
      detectFilmEvents(loop, [p], START_MS).find((e) => e.kind === 'photo')!.distanceM
    expect(placed(photo)).toBe(3000)
    expect(placed({ ...photo, takenAt: null })).toBe(1000)
  })
})

describe('filmScript', () => {
  const events = detectFilmEvents(RIDE, [photoAt('a', 2000)], START_MS)
  const script = buildFilmScript(RIDE, events, { durationS: 30, fps: 30 })

  it('cuts the whole film into back-to-back segments', () => {
    expect(script.segments[0]!.kind).toBe('intro')
    expect(script.segments[script.segments.length - 1]!.kind).toBe('outro')
    expect(script.segments[0]!.t0).toBe(0)
    expect(script.segments[script.segments.length - 1]!.t1).toBe(30)
    for (let i = 1; i < script.segments.length; i += 1) {
      expect(script.segments[i]!.t0).toBeCloseTo(script.segments[i - 1]!.t1, 6)
    }
    expect(script.frameCount).toBe(900)
  })

  it('holds on the photo and the summit where they happen', () => {
    const holds = script.segments.filter((s) => s.kind === 'hold')
    expect(holds.map((h) => (h.kind === 'hold' ? h.distanceM : 0))).toEqual([2000, 6000])
    expect(holds[0]!.t1 - holds[0]!.t0).toBeCloseTo(3.2)
    const hold = holds[0]!
    expect(distanceAt(script, (hold.t0 + hold.t1) / 2)).toBeCloseTo(2000)
  })

  it('moves forward only, from the start to the finish', () => {
    let prev = -1
    for (let t = 0; t <= 30; t += 0.05) {
      const d = distanceAt(script, t)
      expect(d).toBeGreaterThanOrEqual(prev - 1e-6)
      prev = d
    }
    expect(distanceAt(script, 0)).toBe(0)
    expect(distanceAt(script, 29.9)).toBe(10_000)
  })

  it('plays climbs slower than the flat', () => {
    const flat = timeAtDistance(script, 1200) - timeAtDistance(script, 200)
    const climb = timeAtDistance(script, 5000) - timeAtDistance(script, 4000)
    expect(climb).toBeGreaterThan(flat * 1.3)
  })

  it('maps distance back to the time it is reached', () => {
    for (const d of [500, 4321, 7000, 9500]) {
      expect(distanceAt(script, timeAtDistance(script, d))).toBeCloseTo(d, 3)
    }
  })

  it('keeps highlight cards apart and inside the ride', () => {
    const highlights = script.cards.filter(
      (c) => !['intro', 'outro', 'photo', 'summit'].includes(c.kind),
    )
    expect(highlights.map((c) => c.kind)).toEqual(['maxHr', 'climb', 'maxSpeed'])
    for (let i = 1; i < highlights.length; i += 1) {
      expect(highlights[i]!.t0).toBeGreaterThanOrEqual(highlights[i - 1]!.t1)
    }
    const outro = script.segments[script.segments.length - 1]!
    expect(highlights.every((c) => c.t1 <= outro.t0)).toBe(true)
    const holds = script.segments.filter((x) => x.kind === 'hold')
    for (const c of highlights) {
      expect(holds.some((h) => h.t0 < c.t1 && h.t1 > c.t0)).toBe(false)
      expect(c.t1 - c.t0).toBeGreaterThanOrEqual(1.4)
    }
    expect(new Set(script.usedEventIds)).toEqual(new Set(events.map((e) => e.id)))
  })

  it('leaves out holds that would squeeze the ride', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `photo-${i}`,
      kind: 'photo' as const,
      distanceM: 500 + i * 700,
      value: null,
    }))
    const s = buildFilmScript(RIDE, many, { durationS: 15, fps: 30 })
    const rideS = s.segments.filter((x) => x.kind === 'ride').reduce((a, x) => a + x.t1 - x.t0, 0)
    expect(rideS).toBeGreaterThanOrEqual(15 * 0.45 - 1e-6)
    expect(s.usedEventIds.length).toBeLessThan(12)
    expect(segmentAt(s, 100).kind).toBe('outro')
  })

  it('fades cards in and out', () => {
    const intro = activeCards(script, 0.2 + 0.35 / 2).find((c) => c.card.kind === 'intro')!
    expect(intro.alpha).toBeCloseTo(0.5)
    expect(activeCards(script, 30).find((c) => c.card.kind === 'outro')!.alpha).toBe(1)
  })
})

describe('filmCamera', () => {
  it.each([30, 60])(
    'glides through a nearby restart without moving the recorded fixes at %i fps',
    (fps) => {
      // An hour off the bike, then resume 110 m east at the same recorded distance.
      const paused = SPLIT.map((p, i) =>
        i < 51
          ? p
          : {
              ...p,
              lng: 116.0013,
              lat: RIDE[50]!.lat + (p.distanceM - 1000) / 111_320,
              elevationM: 100,
              timeS: p.timeS! + 3600,
            },
      )
      const script = buildFilmScript(paused, [], { durationS: 15, fps })
      const overview: FilmCamera = { center: [116, 40.01], zoom: 11, bearing: 0, pitch: 45 }
      const frames = buildFilmFrames(script, paused, [], { overview, portrait: fps === 60 })
      expect(frames.some((f) => f.cutBefore || f.mapFade)).toBe(false)
      const resume = frames.findIndex((f) => f.distanceM >= 1000)
      const before = frames[resume - 1]!
      const after = frames[resume]!
      expect(sampleAtDistance(paused, before.distanceM).lng).toBe(116)
      expect(sampleAtDistance(paused, after.distanceM).lng).toBe(116.0013)
      expect(paused[51]!.breakBefore).toBe(true)
      for (let i = resume - fps; i <= resume + fps; i++) {
        const a = frames[i - 1]!.camera
        const b = frames[i]!.camera
        expect(Math.abs(b.center[0] - a.center[0]) * 85_000 * fps).toBeLessThan(220)
        expect(Math.abs(bearingDelta(a.bearing, b.bearing)) * fps).toBeLessThan(60)
      }
    },
  )

  it('leaves the summit facing along the road without reversing the orbit', () => {
    const events = detectFilmEvents(RIDE, [], START_MS)
    const script = buildFilmScript(RIDE, events, { durationS: 30, fps: 30 })
    const overview: FilmCamera = { center: [116, 40.045], zoom: 11, bearing: -15, pitch: 45 }
    const frames = buildFilmFrames(script, RIDE, events, { overview, portrait: false })
    const summit = script.segments.find(
      (s) => s.kind === 'hold' && s.eventId.startsWith('summit-'),
    )!
    const exit = frames.filter((f) => f.t >= (summit.t0 + summit.t1) / 2 && f.t <= summit.t1 + 0.5)
    const turns = exit
      .slice(1)
      .map((f, i) => bearingDelta(exit[i]!.camera.bearing, f.camera.bearing))
    expect(Math.max(...turns)).toBeLessThanOrEqual(0)
    expect(Math.abs(bearingDelta(0, exit.at(-1)!.camera.bearing))).toBeLessThan(5)
  })

  it('blends into the moving follow shot without a sudden change in speed', () => {
    const script = buildFilmScript(RIDE, [], { durationS: 30, fps: 30 })
    const overview: FilmCamera = { center: [116, 40.045], zoom: 11, bearing: -15, pitch: 45 }
    const frames = buildFilmFrames(script, RIDE, [], { overview, portrait: false })
    const i = Math.round(script.segments[0]!.t1 * script.fps)
    const lat = (n: number) => frames[n]!.camera.center[1]
    expect(Math.abs(lat(i - 1) - 2 * lat(i) + lat(i + 1)) * 111_320).toBeLessThan(3)
  })

  it('cuts the follow camera between segments even on interpolated preview frames', () => {
    const script = buildFilmScript(SPLIT, [], { durationS: 15, fps: 30 })
    const overview: FilmCamera = { center: [116.02, 40], zoom: 11, bearing: 0, pitch: 45 }
    const frames = buildFilmFrames(script, SPLIT, [], { overview, portrait: false })
    const cut = frames.findIndex((f) => f.distanceM >= 1000)
    const before = frames[cut - 1]!
    const after = frames[cut]!
    expect(before.camera.center[0]).toBeCloseTo(116, 6)
    expect(after.camera.center[0]).toBeCloseTo(116.04, 6)
    const mid = frameAtTime(frames, (before.t + after.t) / 2, script.fps)
    expect(mid.camera.center[0]).toBeCloseTo(mid.distanceM < 1000 ? 116 : 116.04, 6)
    expect(after.cutBefore).toBe(true)
    expect(mid.mapFade).toBe(1)
    expect(before.camera.zoom).toBeLessThan(frames[cut - 36]!.camera.zoom)
    expect(after.camera.zoom).toBeLessThan(frames[cut + 36]!.camera.zoom)
    const fading = frameAtTime(frames, (cut - 3.5) / script.fps, script.fps)
    expect(fading.mapFade).toBeGreaterThan(0)
    expect(fading.mapFade).toBeLessThan(1)
  })

  it('works on the shorter arc', () => {
    expect(bearingDelta(350, 10)).toBe(20)
    expect(bearingDelta(10, 350)).toBe(-20)
    expect(unwrapBearings([350, 10, 30])).toEqual([350, 370, 390])
    const a: FilmCamera = { center: [0, 0], zoom: 10, bearing: 350, pitch: 0 }
    const b: FilmCamera = { center: [2, 2], zoom: 14, bearing: 10, pitch: 60 }
    expect(lerpCamera(a, b, 0.5)).toEqual({ center: [1, 1], zoom: 12, bearing: 0, pitch: 30 })
  })

  it('smooths without shifting a constant', () => {
    for (const v of gaussianSmooth([5, 5, 5, 5], 2)) expect(v).toBeCloseTo(5, 9)
    const step = gaussianSmooth([0, 0, 0, 10, 10, 10], 1)
    expect(step[2]!).toBeGreaterThan(0)
    expect(step[3]!).toBeLessThan(10)
  })

  it('starts on the overview, ends on it, and follows the rider in between', () => {
    const events = detectFilmEvents(RIDE, [], START_MS)
    const script = buildFilmScript(RIDE, events, { durationS: 15, fps: 30 })
    const overview: FilmCamera = { center: [116, 40.045], zoom: 11, bearing: -15, pitch: 45 }
    const frames = buildFilmFrames(script, RIDE, events, { overview, portrait: false })
    expect(frames).toHaveLength(450)
    // The overview hovers at the route's mean ground height (the ride is 100–400 m high).
    const { groundM: overviewGround, ...first } = frames[0]!.camera
    expect(first).toEqual({ ...overview, bearing: 345 })
    expect(overviewGround).toBeGreaterThan(100)
    expect(overviewGround).toBeLessThan(400)
    const mid = frames[200]!
    const rider = sampleAtDistance(RIDE, mid.distanceM)
    expect(mid.camera.center[0]).toBeCloseTo(rider.lng, 6)
    expect(mid.camera.center[1]).toBeCloseTo(rider.lat, 6)
    // Heading north: the camera looks roughly north (bearing near 0 or 360), climbs swing it aside.
    const flatFrame = frames.find((f) => f.distanceM > 1000 && f.distanceM < 2000)!
    expect(Math.abs(bearingDelta(0, flatFrame.camera.bearing))).toBeLessThan(5)
    const last = frames[frames.length - 1]!.camera
    expect(last.zoom).toBeCloseTo(11)
    expect(buildFilmFrames(script, RIDE, events, { overview, portrait: false })).toEqual(frames)
  })

  it('blends the frames around a time for the preview', () => {
    const events = detectFilmEvents(RIDE, [], START_MS)
    const script = buildFilmScript(RIDE, events, { durationS: 15, fps: 30 })
    const overview: FilmCamera = { center: [116, 40.045], zoom: 11, bearing: -15, pitch: 45 }
    const frames = buildFilmFrames(script, RIDE, events, { overview, portrait: false })
    expect(frameAtTime(frames, 200 / 30, 30)).toEqual(frames[200])
    const mid = frameAtTime(frames, 200.5 / 30, 30)
    expect(mid.t).toBeCloseTo(200.5 / 30, 9)
    expect(mid.distanceM).toBeCloseTo((frames[200]!.distanceM + frames[201]!.distanceM) / 2, 6)
    expect(mid.camera.center[1]).toBeCloseTo(
      (frames[200]!.camera.center[1] + frames[201]!.camera.center[1]) / 2,
      9,
    )
    expect(frameAtTime(frames, 99, 30)).toEqual(frames[frames.length - 1])
  })

  it('holds a steady heading and a smooth centre on a road that wobbles from side to side', () => {
    // The same ride, flat, with every sample pushed 8 m east or west in turn (GPS noise and small
    // bends): the road still runs north.
    const wobbly = prepareFilmTrack(
      syntheticRide().map((p, i) => ({
        ...p,
        lng: p.lng + (i % 2 === 0 ? 8 : -8) / 111_320 / Math.cos((40 * Math.PI) / 180),
        elevationM: 100,
        gradePct: 0,
      })),
      0,
    )
    const script = buildFilmScript(wobbly, [], { durationS: 15, fps: 30 })
    const overview: FilmCamera = { center: [116, 40.045], zoom: 11, bearing: -15, pitch: 45 }
    const frames = buildFilmFrames(script, wobbly, [], { overview, portrait: false })
    const ride = frames.filter((f) => f.distanceM > 500 && f.distanceM < 9500)
    expect(ride.length).toBeGreaterThan(100)
    for (const f of ride) expect(Math.abs(bearingDelta(0, f.camera.bearing))).toBeLessThan(0.5)
    // Sideways, the camera moves less than 10 cm from one frame to the next.
    for (let i = 1; i < ride.length; i += 1) {
      const dx = (ride[i]!.camera.center[0] - ride[i - 1]!.camera.center[0]) * 111_320 * 0.766
      expect(Math.abs(dx)).toBeLessThan(0.1)
    }
  })
})

describe('filmLayers', () => {
  it('gives each line its own progress so later segments stay clear until reached', () => {
    const map = {
      addSource:
        vi.fn<
          (id: string, source: { data: GeoJSON.FeatureCollection<GeoJSON.LineString> }) => void
        >(),
      addLayer: vi.fn<MapLibreMap['addLayer']>(),
      setPaintProperty: vi.fn<MapLibreMap['setPaintProperty']>(),
    }
    const stops = [
      { p: 0, color: '#00ff00' },
      { p: 0.5, color: '#ff0000' },
    ]
    const paint = addFilmRoute(map as unknown as MapLibreMap, 'route', SPLIT, stops, {
      width: 5,
      ghost: true,
    })
    const features = map.addSource.mock.calls[0]![1].data.features
    expect(
      features.map((f: GeoJSON.Feature<GeoJSON.LineString>) => f.geometry.coordinates.length),
    ).toEqual([51, 51])
    paint(0.25)
    // Non-compare routes paint casing, core line (with leading tip) and glow.
    expect(map.setPaintProperty).toHaveBeenCalledTimes(3)
    expect(map.setPaintProperty.mock.calls.map((c) => c[0])).toEqual([
      'route-0-casing',
      'route-0-line',
      'route-0-glow',
    ])
    expect(map.setPaintProperty.mock.calls[2]![2]).toEqual(progressGradient([stops[0]!], 0.5))
    paint(0.75)
    expect(map.setPaintProperty.mock.calls.at(-1)![2]).toEqual(
      progressGradient([{ p: 0, color: '#ff0000' }], 0.5),
    )
  })

  it('colours runs from the start with increasing positions', () => {
    const stops = routeColorStops(RIDE, 'grade', '#1d9e75')
    expect(stops[0]!.p).toBe(0)
    for (let i = 1; i < stops.length; i += 1) {
      expect(stops[i]!.p).toBeGreaterThan(stops[i - 1]!.p)
      expect(stops[i]!.color).not.toBe(stops[i - 1]!.color)
    }
    expect(stops.length).toBeGreaterThanOrEqual(3)
  })

  const CLEAR = 'rgba(0,0,0,0)'
  const split = (progress: number) => {
    const expr = progressGradient(routeColorStops(RIDE, 'grade', '#1d9e75'), progress) as unknown[]
    return {
      positions: expr.slice(3).filter((_, i) => i % 2 === 0) as number[],
      colors: expr.slice(3).filter((_, i) => i % 2 === 1) as string[],
    }
  }

  it.each([0, 0.31, 0.6, 1])('keeps gradient stops strictly increasing at %s', (progress) => {
    const { positions } = split(progress)
    for (let i = 1; i < positions.length; i += 1) {
      expect(positions[i]!).toBeGreaterThan(positions[i - 1]!)
    }
    expect(positions[positions.length - 1]).toBeLessThanOrEqual(1)
  })

  it('paints only the ridden share', () => {
    expect(new Set(split(0).colors)).toEqual(new Set([CLEAR]))
    expect(split(1).colors).not.toContain(CLEAR)
    const mid = split(0.31)
    expect(mid.positions[mid.colors.indexOf(CLEAR)]).toBeCloseTo(0.31, 4)
  })
})

describe('filmContent', () => {
  const fmt = {
    units: 'metric' as const,
    unit: (k: string) => k,
    label: (k: string) => k,
  }
  const activity = {
    distance: 45_600,
    totalTimerTime: 5400,
    elevationGain: 820,
    averageSpeed: 7,
    maxSpeed: 15,
    averagePower: null,
    averageHr: 142,
  }
  const all = { pace: true, speed: true, hr: true, power: true, cadence: true, elevation: true }

  it('preserves short segment distances in the title and outro in both unit systems', () => {
    const short = { ...activity, distance: 20 }
    for (const [units, value, unit] of [
      ['metric', '0.02', 'km'],
      ['imperial', '0.01', 'mi'],
    ] as const) {
      const format = { ...fmt, units }
      expect(buildFilmSummary(short, all, format)[0]).toMatchObject({ value, unit })
      expect(buildIntroLine(short, all, format)).toContain(value + ' ' + unit)
    }
    expect(buildFilmSummary({ ...short, distance: 3 }, all, fmt)[0]?.value).toBe('0.003')
  })

  it.each([0, -1, Number.NaN])('uses elapsed time when the timer is %s', (totalTimerTime) => {
    const stopped = { ...activity, totalTimerTime, totalElapsedTime: 3690 }
    expect(buildFilmSummary(stopped, all, fmt)[1]).toMatchObject({
      label: 'summary.elapsedTime',
      value: '1:01:30',
    })
    expect(buildIntroLine(stopped, all, fmt)).toContain('summary.elapsedTime 1:01:30')
  })

  it('labels elapsed time separately on segments with no moving time', () => {
    const segment = { ...activity, totalTimerTime: null, totalElapsedTime: 3690 }
    expect(buildFilmSummary(segment, all, fmt)[1]).toMatchObject({
      label: 'summary.elapsedTime',
      value: '1:01:30',
    })
    expect(buildIntroLine(segment, all, fmt)).toContain('summary.elapsedTime 1:01:30')
  })

  it('lists the summary the viewer may see', () => {
    expect(buildFilmSummary(activity, all, fmt).map((i) => i.label)).toEqual([
      'summary.distance',
      'summary.movingTime',
      'summary.elevationGain',
      'summary.avgSpeed',
      'summary.maxSpeed',
      'summary.avgHr',
    ])
    const hidden = buildFilmSummary(
      activity,
      { ...all, speed: false, hr: false, elevation: false },
      fmt,
    )
    expect(hidden.map((i) => i.label)).toEqual(['summary.distance', 'summary.movingTime'])
    expect(buildIntroLine(activity, all, fmt)).toBe('45.6 km · ↑ 820 m · 1:30:00')
  })

  it('reads the start time as UTC without a zone and detects channels', () => {
    expect(rideStartMs('2026-11-28T01:00:00')).toBe(START_MS)
    expect(rideStartMs('2026-11-28T09:00:00+08:00')).toBe(START_MS)
    expect(rideStartMs(null)).toBeNull()
    // File names use the ride's own date: 07:07 in Beijing is the previous day in UTC.
    expect(rideLocalDay('2026-11-22T23:07:00', 'Asia/Shanghai')).toBe('2026-11-23')
    expect(rideLocalDay('2026-11-22T23:07:00', 'Bad/Zone')).toBe('2026-11-22')
    expect(rideLocalDay(null, 'Asia/Shanghai')).toBe('ride')
    expect(filmChannels(RIDE)).toEqual(['distance', 'elevation', 'grade', 'hr', 'cadence'])
    expect(downsampleProfile(RIDE, 100)!.d.length).toBeLessThanOrEqual(101)
    const mini = downsampleMiniRoute(SPLIT, 40)!
    expect(mini.x.every((v) => v >= 0 && v <= 1)).toBe(true)
    expect(mini.y.every((v) => v >= 0 && v <= 1)).toBe(true)
    expect(mini.breaks).toHaveLength(1)
  })
})

describe('film map atmosphere and terrain', () => {
  it('adds distant horizon sky, natural satellite shading and caps Esri Topo maxzoom', () => {
    const style = buildFilmMapStyle('satellite', 1.8, undefined, 'cinema')
    expect(style.sky?.['fog-ground-blend']).toBeGreaterThanOrEqual(0.85)
    const hillshade = style.layers.find((l) => l.id === 'hillshade-layer')
    expect(hillshade?.type === 'hillshade' && hillshade.paint?.['hillshade-method']).toBe(
      'standard',
    )
    const basemap = style.layers.find((l) => l.id === 'basemap-layer')
    expect(basemap?.type === 'raster' && basemap.paint?.['raster-fade-duration']).toBe(0)
    expect(basemap?.type === 'raster' && basemap.paint?.['raster-saturation']).toBe(0)

    const topo = buildFilmMapStyle('osm', 1.5)
    const topoSource = topo.sources['film-osm-vector']
    expect(topoSource?.type === 'vector' && topoSource.tiles?.[0]).toContain(
      'vector.openstreetmap.org/shortbread_v1',
    )
    expect(topoSource?.type === 'vector' && topoSource.maxzoom).toBe(13)
  })

  it('scales terrain exaggeration down for big mountains and up for flat rides', () => {
    const flat = RIDE.map((p) => ({ ...p, elevationM: 20 }))
    const alpine = RIDE.map((p) => ({ ...p, elevationM: (p.elevationM ?? 100) * 5 }))
    expect(recommendedExaggeration(flat)).toBeGreaterThan(recommendedExaggeration(RIDE))
    expect(recommendedExaggeration(RIDE)).toBeGreaterThan(recommendedExaggeration(alpine))
  })
})

describe('film frame rate', () => {
  it('lays out a 60 fps film with twice the frames and the same camera at the same moment', () => {
    const events = detectFilmEvents(RIDE, [], START_MS)
    const overview: FilmCamera = { center: [116, 40.045], zoom: 11, bearing: -15, pitch: 45 }
    const at = (fps: number) => {
      const script = buildFilmScript(RIDE, events, { durationS: 15, fps })
      return {
        script,
        frames: buildFilmFrames(script, RIDE, events, { overview, portrait: false }),
      }
    }
    const f30 = at(30)
    const f60 = at(60)
    expect(f60.script.frameCount).toBe(900)
    expect(f60.frames).toHaveLength(900)
    const a = f30.frames[200]!
    const b = f60.frames[400]!
    expect(b.t).toBeCloseTo(a.t, 9)
    expect(b.distanceM).toBeCloseTo(a.distanceM, 0)
    expect(Math.abs(bearingDelta(a.camera.bearing, b.camera.bearing))).toBeLessThan(1)
  })
})
