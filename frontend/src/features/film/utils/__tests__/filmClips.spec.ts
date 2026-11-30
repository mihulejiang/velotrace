import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import {
  alignClips,
  clipInPoint,
  distanceAtRideTime,
  pickClips,
  startFromFileName,
  type FilmClipSource,
} from '../filmClips'
import type { FilmEvent } from '../filmEvents'
import { buildFilmScript, distanceAt, timeAtDistance } from '../filmScript'
import { prepareFilmTrack } from '../filmTrack'

/** 10 km at a steady 10 m/s, one sample every 20 m (2 s). */
const RIDE: AlignedTrackPoint[] = prepareFilmTrack(
  Array.from({ length: 501 }, (_, i) => ({
    index: i,
    lat: 40 + (i * 20) / 111_320,
    lng: 116,
    distanceM: i * 20,
    elevationM: 100,
    gradePct: 0,
    speedKmh: 36,
    hr: null,
    power: null,
    cadence: null,
    bearing: 0,
    timeS: i * 2,
  })),
  0,
)
const RIDE_START = Date.UTC(2026, 10, 28, 3, 15, 38)

function source(
  id: string,
  startMs: number | null,
  durationS = 20,
  decodable = true,
): FilmClipSource {
  return { id, name: id, startMs, durationS, width: 2688, height: 1520, hasAudio: true, decodable }
}

describe('clip timing', () => {
  it('reads the recording time from a camera file name in the ride time zone', () => {
    expect(startFromFileName('VID_20261128_111830_242.mp4', 'Asia/Shanghai')).toBe(
      Date.UTC(2026, 10, 28, 3, 18, 30),
    )
    expect(startFromFileName('VID_20261128_111830_242.mp4', null)).toBe(
      Date.UTC(2026, 10, 28, 11, 18, 30),
    )
    expect(startFromFileName('holiday.mp4', 'Asia/Shanghai')).toBeNull()
  })

  it('places clips on the ride and says why one is left out', () => {
    const clips = alignClips(
      [
        source('late', RIDE_START + 600_000),
        source('early', RIDE_START + 60_000),
        source('before', RIDE_START - 3_600_000),
        source('none', null),
        source('hevc', RIDE_START + 120_000, 20, false),
      ],
      RIDE_START,
      1000,
      0,
    )
    expect(clips.map((c) => [c.source.id, c.status])).toEqual([
      ['before', 'outside'],
      ['none', 'noTime'],
      ['early', 'ok'],
      ['hevc', 'undecodable'],
      ['late', 'ok'],
    ])
    expect(clips.find((c) => c.source.id === 'early')!.rideStartS).toBe(60)
    // A camera clock 30 s behind: the correction moves every clip later.
    const fixed = alignClips([source('early', RIDE_START + 60_000)], RIDE_START, 1000, 30)
    expect(fixed[0]!.rideStartS).toBe(90)
  })

  it('maps ride time to distance', () => {
    expect(distanceAtRideTime(RIDE, 0)).toBe(0)
    expect(distanceAtRideTime(RIDE, 101)).toBeCloseTo(1010)
    expect(distanceAtRideTime(RIDE, 1e6)).toBe(10_000)
  })

  it('keeps the excerpt inside the clip and the ride', () => {
    const [clip] = alignClips([source('a', RIDE_START + 100_000, 20)], RIDE_START, 1000, 0)
    expect(clipInPoint(clip!, 4, 1000)).toBe(8)
    expect(clipInPoint(clip!, 4, 1000, 30)).toBe(16)
    expect(clipInPoint(clip!, 4, 1000, -3)).toBe(0)
    const [edge] = alignClips([source('b', RIDE_START + 990_000, 20)], RIDE_START, 1000, 0)
    expect(clipInPoint(edge!, 4, 1000)).toBe(6) // the ride ends 10 s into the clip
    const [early] = alignClips([source('c', RIDE_START - 5000, 20)], RIDE_START, 1000, 0)
    expect(clipInPoint(early!, 4, 1000, 1)).toBe(5) // the ride starts 5 s into the clip
  })

  it('spreads the default picks over the ride', () => {
    const clips = alignClips(
      Array.from({ length: 10 }, (_, i) => source(`c${i}`, RIDE_START + i * 60_000)),
      RIDE_START,
      1000,
      0,
    )
    expect(pickClips(clips, 3).map((c) => c.source.id)).toEqual(['c0', 'c5', 'c9'])
    expect(pickClips(clips, 20)).toHaveLength(10)
    expect(pickClips(clips, 0)).toEqual([])
  })
})

describe('clips in the script', () => {
  const clipEvent = (id: string, rideTimeS: number): FilmEvent => ({
    id: `clip-${id}`,
    kind: 'clip',
    distanceM: distanceAtRideTime(RIDE, rideTimeS),
    value: null,
    clip: { clipId: id, inS: 0, rideTimeS },
  })
  const rideDistanceAt = (t: number) => distanceAtRideTime(RIDE, t)

  it('moves the ride on in real time while a clip plays, then resumes from there', () => {
    const s = buildFilmScript(RIDE, [clipEvent('a', 300)], {
      durationS: 30,
      fps: 30,
      rideDistanceAt,
    })
    const seg = s.segments.find((x) => x.kind === 'clip')!
    expect(seg.kind === 'clip' && [seg.d0, seg.d1]).toEqual([3000, 3035])
    expect(seg.t1 - seg.t0).toBeCloseTo(3.5)
    expect(distanceAt(s, (seg.t0 + seg.t1) / 2)).toBeCloseTo(3017.5)
    const next = s.segments[s.segments.indexOf(seg) + 1]!
    expect(next.kind).toBe('ride')
    expect(distanceAt(s, next.t0 + 0.001)).toBeGreaterThanOrEqual(3035)
    expect(timeAtDistance(s, 3017.5)).toBeCloseTo((seg.t0 + seg.t1) / 2)
    expect(s.cards.find((c) => c.kind === 'clip')).toMatchObject({ t0: seg.t0, t1: seg.t1 })
  })

  it('gives clips priority over photos and drops a moment the clip already passed', () => {
    const photoInside: FilmEvent = { id: 'photo-x', kind: 'photo', distanceM: 3010, value: null }
    const s = buildFilmScript(RIDE, [clipEvent('a', 300), photoInside], {
      durationS: 30,
      fps: 30,
      rideDistanceAt,
    })
    expect(s.usedEventIds).toContain('clip-a')
    expect(s.usedEventIds).not.toContain('photo-x')
    const many = Array.from({ length: 8 }, (_, i) => clipEvent(`c${i}`, 50 + i * 100))
    const photos: FilmEvent[] = [{ id: 'photo-y', kind: 'photo', distanceM: 9900, value: null }]
    const tight = buildFilmScript(RIDE, [...photos, ...many], {
      durationS: 15,
      fps: 30,
      rideDistanceAt,
    })
    expect(tight.usedEventIds.some((id) => id.startsWith('clip-'))).toBe(true)
    expect(tight.usedEventIds).not.toContain('photo-y')
  })
})
