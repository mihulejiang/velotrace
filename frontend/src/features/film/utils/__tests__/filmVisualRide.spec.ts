import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'

import { filmTopBias } from '../filmCamera'
import { parseFilmEdits, visibleFilmChannels } from '../filmEdits'
import { detectFilmEvents } from '../filmEvents'
import { buildFilmScript } from '../filmScript'
import { FILM_TEMPLATES } from '../filmStyle'
import { projectedTrackHeading } from '../filmTrack'

function point(distanceM: number, lng: number, lat: number): AlignedTrackPoint {
  return {
    index: 0,
    lng,
    lat,
    distanceM,
    elevationM: null,
    gradePct: null,
    speedKmh: null,
    hr: null,
    power: null,
    cadence: null,
    bearing: 0,
    timeS: null,
  }
}

const project = (lng: number, lat: number) => ({ x: lng, y: -lat })

describe('ride film framing', () => {
  it.each([
    [1080, false, 108],
    [1920, true, 153.6],
  ] as const)(
    'eases the %ip camera into the inset only as the clip appears',
    (height, portrait, bias) => {
      expect(filmTopBias(height, portrait, 1, 0)).toBeCloseTo(bias)
      expect(filmTopBias(height, portrait, 1, 0.01)).toBeCloseTo(bias, 2)
      expect(filmTopBias(height, portrait, 1, 0.5)).toBeCloseTo(bias / 2)
      expect(filmTopBias(height, portrait, 1, 1)).toBe(0)
      expect(filmTopBias(height, portrait, 0, 0)).toBe(0)
    },
  )

  it('tracks the current leg through a tight switchback on a long ride', () => {
    const points = [
      point(0, 0, 0),
      point(40, 40, 0),
      point(50, 40, 10),
      point(200, -110, 10),
      point(100000, -110, 99810),
    ]
    expect(projectedTrackHeading(points, 39, project)).toBeCloseTo(0)
    expect(projectedTrackHeading(points, 40, project)).toBeCloseTo(-Math.PI / 2)
    expect(Math.abs(projectedTrackHeading(points, 51, project)!)).toBeCloseTo(Math.PI)
    expect(projectedTrackHeading(points, 100000, project)).toBeCloseTo(-Math.PI / 2)
  })

  it('does not point across a gap, even for a single isolated point', () => {
    const points = [
      point(0, 0, 0),
      point(10, 10, 0),
      { ...point(10, 100, 50), breakBefore: true },
      point(20, 100, 60),
      { ...point(20, 200, 80), breakBefore: true },
    ]
    expect(projectedTrackHeading(points, 9.9, project)).toBeCloseTo(0)
    expect(projectedTrackHeading(points, 10, project)).toBeCloseTo(-Math.PI / 2)
    expect(projectedTrackHeading(points, 20, project)).toBeNull()
    expect(projectedTrackHeading(points, 5, () => null)).toBeNull()
  })
})

describe('ride film compatibility', () => {
  it.each([49, 50, 60, 79, 80])('retains the summit hold rule for %im relief', (gain) => {
    const points = Array.from({ length: 201 }, (_, i) => ({
      ...point(i * 10, 116, 40 + i / 10000),
      index: i,
      elevationM: gain * (1 - Math.abs(100 - i) / 100),
    }))
    const script = buildFilmScript(points, detectFilmEvents(points, [], null), {
      style: FILM_TEMPLATES.climb,
      fps: 30,
      durationS: 30,
      holdOverrides: { 'summit-100': 5 },
    })
    const hold = script.segments.find((s) => s.kind === 'hold' && s.eventId === 'summit-100')
    expect(Boolean(hold)).toBe(gain >= 50)
    expect(hold ? hold.t1 - hold.t0 : 0).toBeCloseTo(gain >= 50 ? 5 : 0)
  })

  it('keeps the 3D map for saved edits without an inset preference and defaults new films to route', () => {
    expect(parseFilmEdits(null).clipInset).toBe('route')
    expect(parseFilmEdits(JSON.stringify({ showDashboard: false }))).toMatchObject({
      clipInset: 'map',
      hudStyle: 'off',
    })
    expect(parseFilmEdits(JSON.stringify({ clipInset: 'off' })).clipInset).toBe('off')
    expect(parseFilmEdits(JSON.stringify({ clipInset: 'invalid' })).clipInset).toBe('route')
  })

  it('only filters explicitly customised telemetry and permits hiding all optional channels', () => {
    const edits = parseFilmEdits(
      JSON.stringify({
        hudStyle: 'telemetry',
        hiddenChannels: ['hr', 'hr', 'speed', null, 'power', 'other'],
      }),
    )
    expect(edits.hiddenChannels).toEqual(['hr', 'power'])
    expect(visibleFilmChannels(['distance', 'hr'], edits)).toEqual(['distance'])
    expect(visibleFilmChannels(['hr', 'power'], edits)).toEqual([])
    expect(visibleFilmChannels(['hr'], { ...edits, hudStyle: null })).toEqual(['hr'])
    expect(visibleFilmChannels(['hr'], { ...edits, hudStyle: 'minimal' })).toEqual(['hr'])
    expect(parseFilmEdits(null).hiddenChannels).toEqual([])
    expect(parseFilmEdits(JSON.stringify({ hiddenChannels: 'power' })).hiddenChannels).toEqual([])
  })
})
