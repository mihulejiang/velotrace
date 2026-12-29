import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import {
  alignClips,
  cameraOffset,
  clipWindow,
  clipInPoint,
  defaultClipLength,
  distanceAtRideTime,
  HIGHLIGHT_MAX_S,
  parseHighlightManifest,
  pickClips,
  startFromFileName,
  withHighlight,
  type AlignedClip,
  type FilmClipSource,
} from '../filmClips'
import type { FilmEvent } from '../filmEvents'
import {
  buildFilmScript,
  distanceAt,
  segmentAt,
  timeAtDistance,
  type FilmScript,
} from '../filmScript'
import { FILM_TEMPLATES } from '../filmStyle'
import { prepareFilmTrack, sampleAtRideTime } from '../filmTrack'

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
  it('aligns an observed video frame to the same track instant without doubling a previous offset', () => {
    const camera = source('camera', RIDE_START + 60_000)
    expect(cameraOffset(camera, RIDE_START, 2.5, 61)).toBe(-1.5)
    expect(cameraOffset(camera, RIDE_START, 2, 69.6)).toBe(7.6)
    expect(cameraOffset(camera, RIDE_START, 0, 7200)).toBeNull()
    expect(cameraOffset(source('no time', null), RIDE_START, 0, 20)).toBeNull()
  })

  it('bounds both ends of a video excerpt by the selected segment', () => {
    const start = alignClips([source('early', RIDE_START - 17_000)], RIDE_START, 10, 0)[0]!
    expect(clipWindow(start, 10)).toEqual({ first: 17, last: 20 })
    const end = alignClips([source('late', RIDE_START + 9000)], RIDE_START, 10, 0)[0]!
    expect(clipWindow(end, 10)).toEqual({ first: 0, last: 1 })
  })

  it('shows the stopped rider’s recorded power and speed even at the same distance', () => {
    const stopped = [
      RIDE[0]!,
      { ...RIDE[1]!, speedKmh: 0, power: 30 },
      { ...RIDE[1]!, index: 2, timeS: 4, speedKmh: 0, power: 0 },
      RIDE[3]!,
    ]
    expect(sampleAtRideTime(stopped, 3)).toMatchObject({
      speedKmh: 0,
      timeS: 3,
      power: 15,
      distanceM: 20,
    })
    expect(sampleAtRideTime(stopped, 5)).toMatchObject({ speedKmh: 18, timeS: 5, distanceM: 40 })
  })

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
    // A VeloCut highlight is already on the ride's clock: the correction leaves it alone.
    const synced = withHighlight(source('hl', RIDE_START + 60_000), {
      shotId: 'S01',
      filename: 'hl.mp4',
      durationS: 3,
      recordedAtMs: RIDE_START + 60_000,
    })
    expect(alignClips([synced], RIDE_START, 1000, 30)[0]!.rideStartS).toBe(60)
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

  it('fits the actual ordinary lengths up to the count cap with the same rounding as the script', () => {
    const clips = alignClips(
      [source('a', RIDE_START), source('b', RIDE_START + 60_000)],
      RIDE_START,
      1000,
      0,
    )
    const lengthOf = (c: AlignedClip) => (c.source.id === 'a' ? 2 : 0.8)
    const ids = (seconds: number, count = 2) =>
      pickClips(clips, count, { seconds, lengthOf }).map((c) => c.source.id)
    expect(ids(2.8 - 1e-12)).toEqual(['a', 'b'])
    expect(ids(2.79)).toEqual(['a'])
    expect(ids(1.3)).toEqual(['b'])
    expect(ids(5, 1)).toEqual(['a'])
    expect(ids(5, 0)).toEqual([])
  })

  it('keeps an edited automatic excerpt without reshuffling the rest when the original picks still fit', () => {
    const clips = alignClips(
      Array.from({ length: 10 }, (_, i) => source(`c${i}`, RIDE_START + i * 60_000)),
      RIDE_START,
      1000,
      0,
    )
    const ids = (editedId: string) =>
      pickClips(clips, 3, {
        seconds: 5,
        lengthOf: (c) => (c.source.id === editedId ? 1 : 2),
        edited: (c) => c.source.id === editedId,
      }).map((c) => c.source.id)
    expect(ids('c0')).toEqual(['c0', 'c5', 'c9'])
    expect(ids('c4')).toEqual(['c0', 'c4', 'c9'])
  })
})

describe('VeloCut highlights', () => {
  const manifest = {
    format: 'velocut.highlight-clips',
    format_version: 1,
    episode_name: 'Ride to the lake',
    velotrace_activity_id: 'abc',
    timezone: 'Asia/Shanghai',
    clips: [
      {
        shot_id: 's1',
        filename: 'VID_20261128_111830_s1.mp4',
        duration_sec: 4.2,
        recorded_at: '2026-11-28T03:18:30.640Z',
      },
      { shot_id: 's2', filename: 'VID_20261128_112000_s2.mp4', recorded_at: 'not a time' },
      { shot_id: 's3' },
    ],
  }
  const highlight = (id: string, startMs: number, durationS: number): FilmClipSource =>
    withHighlight(source(id, startMs, durationS), {
      shotId: id,
      filename: id,
      durationS,
      recordedAtMs: startMs,
    })

  it('reads a version-1 manifest and skips entries without a file', () => {
    const m = parseHighlightManifest(manifest)!
    expect(m.episodeName).toBe('Ride to the lake')
    expect(m.activityId).toBe('abc')
    expect(m.clips).toEqual([
      {
        shotId: 's1',
        filename: 'VID_20261128_111830_s1.mp4',
        durationS: 4.2,
        recordedAtMs: Date.UTC(2026, 10, 28, 3, 18, 30, 640),
      },
      { shotId: 's2', filename: 'VID_20261128_112000_s2.mp4', durationS: null, recordedAtMs: null },
    ])
    expect(parseHighlightManifest({ ...manifest, format_version: 2 })).toBeNull()
    expect(parseHighlightManifest({ ...manifest, format: 'other' })).toBeNull()
    expect(parseHighlightManifest(null)).toBeNull()
  })

  it("starts a highlight at the manifest's recording time, else as read from the file", () => {
    const [precise, missing] = parseHighlightManifest(manifest)!.clips
    const read = source('VID_20261128_111830_s1.mp4', Date.UTC(2026, 10, 28, 3, 18, 30))
    expect(withHighlight(read, precise!).startMs).toBe(Date.UTC(2026, 10, 28, 3, 18, 30, 640))
    expect(withHighlight(read, missing!).startMs).toBe(read.startMs)
    expect(withHighlight(read, missing!).highlight).toBe(missing)
  })

  it('plays a highlight whole, up to the cap and the clip budget', () => {
    expect(defaultClipLength(source('plain', 0, 20), 3.5, 10)).toBe(3.5)
    expect(defaultClipLength(highlight('short', 0, 4.24), 3.5, 10)).toBe(4.2)
    expect(defaultClipLength(highlight('long', 0, 9), 3.5, 10)).toBe(HIGHLIGHT_MAX_S)
    // A 15 s film has little room: the shot is trimmed to the budget, never below the style's.
    expect(defaultClipLength(highlight('tight', 0, 9), 2, 2.25)).toBe(2.2)
    expect(defaultClipLength(highlight('tight', 0, 9), 2, 1)).toBe(2)
    expect(defaultClipLength(highlight('tiny', 0, 0.3), 2, 10)).toBe(0.8)
  })

  it('keeps every highlight that fits, in recording order, then fills with other clips', () => {
    const clips = alignClips(
      [
        source('raw0', RIDE_START + 10_000),
        highlight('h1', RIDE_START + 200_000, 5),
        source('raw1', RIDE_START + 300_000),
        highlight('h0', RIDE_START + 100_000, 4),
        source('raw2', RIDE_START + 900_000),
      ],
      RIDE_START,
      1000,
      0,
    )
    const lengthOf = (c: AlignedClip) => defaultClipLength(c.source, 3.5, 20)
    const ids = (budget: number) =>
      pickClips(clips, 9, { seconds: budget, lengthOf }).map((c) => c.source.id)
    expect(ids(9)).toEqual(['h0', 'h1'])
    expect(ids(16)).toEqual(['raw0', 'h0', 'h1', 'raw2'])
    expect(ids(4.5)).toEqual(['h0'])
    expect(ids(0)).toEqual([])
    // Without highlights, the budget changes nothing: the ordinary count rules.
    const plain = clips.filter((c) => !c.source.highlight)
    expect(pickClips(plain, 2, { seconds: 100, lengthOf }).map((c) => c.source.id)).toEqual([
      'raw0',
      'raw2',
    ])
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

  const flat = (seconds: number) =>
    [0, seconds / 2, seconds].map((timeS, index) => ({
      ...RIDE[index]!,
      index,
      distanceM: timeS * 10,
      timeS,
    }))
  function expectContinuous(script: FilmScript) {
    let end = 0
    for (const segment of script.segments) {
      expect(segment.t0).toBe(end)
      expect(segment.t1).toBeGreaterThan(segment.t0)
      expect(distanceAt(script, segment.t0)).toBeCloseTo(distanceAt(script, segment.t0 - 1e-7), 4)
      end = segment.t1
    }
    expect(end).toBe(script.durationS)
  }
  const edgeOptions = {
    durationS: 15,
    fps: 30,
    style: FILM_TEMPLATES.beat,
    rideDistanceAt,
    holdOverrides: { 'clip-first': 1, 'clip-middle': 1, 'clip-last': 1 },
  }

  it('uses the full moving time for the uncovered route between two edge clips', () => {
    const script = buildFilmScript(
      flat(10),
      [clipEvent('first', 0), clipEvent('last', 9)],
      edgeOptions,
    )
    expectContinuous(script)
    expect(script.segments.map((s) => s.kind)).toEqual(['intro', 'clip', 'ride', 'clip', 'outro'])
    expect(script.segments[2]).toMatchObject({ t0: 3, t1: 11.5 })
    expect(segmentAt(script, 12)).toMatchObject({ kind: 'clip', eventId: 'clip-last' })
    expect(distanceAt(script, 12)).toBeCloseTo(95)
    expect(timeAtDistance(script, 95)).toBeCloseTo(12)
  })

  it('does not spend the budget of a later clip on an overlapping excerpt', () => {
    const script = buildFilmScript(
      flat(10),
      [clipEvent('first', 0), clipEvent('middle', 0.5), clipEvent('last', 9)],
      edgeOptions,
    )
    expect(script.usedEventIds).toEqual(['clip-first', 'clip-last'])
    expect(Object.keys(script.holdLimits)).toEqual(['clip-first', 'clip-last'])
    expectContinuous(script)
  })

  it('keeps the pacing cost unchanged when the second camera repeats the same footage', () => {
    const first = clipEvent('first', 300)
    const other = clipEvent('middle', 300.9)
    const one = buildFilmScript(RIDE, [first], edgeOptions)
    const both = buildFilmScript(RIDE, [first, other], edgeOptions)
    expect(both.usedEventIds).toEqual(one.usedEventIds)
    expect(both.cost.at(-1)).toBeCloseTo(one.cost.at(-1)!, 8)
  })

  it('keeps the original riding window and endpoints without any footage', () => {
    const script = buildFilmScript(flat(10), [], edgeOptions)
    expectContinuous(script)
    expect(script.segments.map((s) => s.kind)).toEqual(['intro', 'ride', 'outro'])
    expect(script.segments[1]).toMatchObject({ t0: 2, t1: 12.5 })
    expect(distanceAt(script, 7.25)).toBeCloseTo(50)
  })

  it('splits moving time in proportion to the uncovered route before and after real-time clips', () => {
    const script = buildFilmScript(
      flat(10),
      [clipEvent('a', 2), clipEvent('b', 3), clipEvent('c', 8)],
      {
        durationS: 30,
        fps: 30,
        style: FILM_TEMPLATES.beat,
        rideDistanceAt,
      },
    )
    expect(script.usedEventIds).toEqual(['clip-a', 'clip-c'])
    const rides = script.segments.filter((s) => s.kind === 'ride')
    expect(rides).toHaveLength(2)
    expect(rides[0]!.t1 - rides[0]!.t0).toBeCloseTo(6.6)
    expect(rides[1]!.t1 - rides[1]!.t0).toBeCloseTo(13.2)
    expectContinuous(script)
  })

  it('waits at the finish when adjacent footage covers the full route, without slowing it', () => {
    const script = buildFilmScript(
      flat(2),
      [clipEvent('first', 0), clipEvent('last', 1)],
      edgeOptions,
    )
    expectContinuous(script)
    expect(script.segments.filter((s) => s.kind === 'clip').map((s) => s.t1 - s.t0)).toEqual([1, 1])
    expect(distanceAt(script, 3.5)).toBeCloseTo(15)
    expect(distanceAt(script, 8)).toBeCloseTo(20)
    expect(segmentAt(script, 8).kind).toBe('ride')
    expect(segmentAt(script, 12.5).kind).toBe('outro')
  })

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
