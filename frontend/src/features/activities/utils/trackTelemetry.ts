import { isValidGpsPoint } from '@/utils/validation'
import type { Activity, ActivityStream } from '../types'
import { STREAM_TYPE } from '../types'
import { computeBearing, haversineMeters } from './map3d'

/** Metric colour-mapping modes supported on the 3D activity map. */
export type TrackColorMode = 'solid' | 'elevation' | 'grade' | 'speed' | 'hr' | 'power'

/** One aligned telemetry sample along a GPS activity track. */
export interface AlignedTrackPoint {
  index: number
  /** Identity within the selected track before an endpoint mask reindexes its samples. */
  originalIndex?: number
  lat: number
  lng: number
  /** Cumulative distance in metres. */
  distanceM: number
  /** Elevation in metres, or `null` when unavailable. */
  elevationM: number | null
  /** Smoothed road gradient percentage (e.g. `6.4` for +6.4%), or `null`. */
  gradePct: number | null
  /** Speed in km/h, or `null`. */
  speedKmh: number | null
  /** Heart rate in bpm, or `null`. */
  hr: number | null
  /** Power in watts, or `null`. */
  power: number | null
  /** Cadence in rpm, or `null`. */
  cadence: number | null
  /** Compass heading in degrees for camera follow mode. */
  bearing: number
  /** Seconds since the first GPS sample, or `null` when the track has no timestamps. */
  timeS: number | null
  /** Wall-clock time used to select the corresponding interval in independent sensor streams. */
  timestampMs?: number | null
  /** A new GPS segment or a pause starts before this sample. */
  breakBefore?: boolean
}

/** Climb / flat / descent breakdown derived from smoothed track gradients. */
export interface GradeSummary {
  maxGradePct: number
  minGradePct: number
  avgClimbGradePct: number
  climbDistanceM: number
  flatDistanceM: number
  descentDistanceM: number
  climbSharePct: number
  flatSharePct: number
  descentSharePct: number
}

/** A single Coggan 7-zone power bucket. */
export interface PowerZoneBucket {
  zone: number
  nameKey: string
  rangeWatts: string
  percent: number
  sampleCount: number
  /** Seconds spent in the zone (gaps between samples count up to {@link MAX_SAMPLE_GAP_S}). */
  seconds: number
  color: string
}

/** Legend metadata rendered beside the map for the active colour mode. */
export interface ColorLegend {
  mode: TrackColorMode
  stops: readonly ({ color: string; label: string } | { color: string; value: number })[]
}

const POWER_ZONE_SPEC: ReadonlyArray<{
  zone: number
  nameKey: string
  minPct: number
  color: string
}> = [
  { zone: 1, nameKey: 'activities.powerZones.z1', minPct: 0, color: '#94a3b8' },
  { zone: 2, nameKey: 'activities.powerZones.z2', minPct: 55, color: '#3b82f6' },
  { zone: 3, nameKey: 'activities.powerZones.z3', minPct: 75, color: '#22c55e' },
  { zone: 4, nameKey: 'activities.powerZones.z4', minPct: 90, color: '#eab308' },
  { zone: 5, nameKey: 'activities.powerZones.z5', minPct: 105, color: '#f97316' },
  { zone: 6, nameKey: 'activities.powerZones.z6', minPct: 120, color: '#ef4444' },
  { zone: 7, nameKey: 'activities.powerZones.z7', minPct: 150, color: '#a855f7' },
]

function validNumber(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null
}

/** Extracts a numeric array for a given stream type and field name. */
function extractSeries(
  streams: readonly ActivityStream[],
  streamType: string,
  field: 'ele' | 'vel' | 'hr' | 'power' | 'cad',
): Array<number | null> {
  const match = streams.find((s) => s.streamType === streamType)
  if (!match || match.waypoints.length === 0) {
    return []
  }
  return match.waypoints.map((wp) => validNumber(wp[field]))
}

/** Longest gap between samples that still counts as continuous recording (longer gaps are pauses). */
export const MAX_SAMPLE_GAP_S = 10

/** Parses a stream timestamp (UTC text, usually without a zone suffix, or epoch seconds/ms) to epoch ms. */
export function parseStreamTime(value: string | number | null | undefined): number | null {
  if (typeof value === 'number')
    return Number.isFinite(value) ? (value < 1e12 ? value * 1000 : value) : null
  if (!value) return null
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`)
  return Number.isFinite(ms) ? ms : null
}

/** A stream's samples that carry both a timestamp and a value, in time order. */
interface TimedSeries {
  times: number[]
  values: number[]
}

function extractTimedSeries(
  streams: readonly ActivityStream[],
  streamType: string,
  field: 'ele' | 'vel' | 'hr' | 'power' | 'cad',
): TimedSeries | null {
  const match = streams.find((s) => s.streamType === streamType)
  if (!match) return null
  const samples = match.waypoints
    .flatMap((wp) => {
      const time = parseStreamTime(wp.time)
      const value = validNumber(wp[field])
      return time !== null && value !== null ? [{ time, value }] : []
    })
    .sort((a, b) => a.time - b.time)
  const times: number[] = []
  const values: number[] = []
  for (const { time, value } of samples) {
    if (time === times[times.length - 1]) {
      if (field !== 'vel') values[values.length - 1] = value
    } else {
      times.push(time)
      values.push(value)
    }
  }
  return times.length ? { times, values } : null
}

interface SegmentRange {
  start: number
  end: number // exclusive
}

/** Continuous runs in the original order; a lone fix is a segment too. */
export function trackSegments(
  count: number,
  startsSegment: (index: number) => boolean,
): SegmentRange[] {
  const ranges: SegmentRange[] = []
  let start = 0
  for (let i = 1; i < count; i++) {
    if (startsSegment(i)) {
      ranges.push({ start, end: i })
      start = i
    }
  }
  if (start < count) ranges.push({ start, end: count })
  return ranges
}

/** Compact routes carry segment start indices separately from the coordinate array. */
export function splitTrackLines<T>(points: readonly T[], breaks?: readonly number[] | null): T[][] {
  const starts = new Set(breaks)
  return trackSegments(points.length, (i) => starts.has(i))
    .filter(({ start, end }) => end - start >= 2)
    .map(({ start, end }) => points.slice(start, end))
}

/** One line per continuous run, with the original range for distance-based playback. */
export function trackGeoJson(
  points: readonly Pick<AlignedTrackPoint, 'lng' | 'lat' | 'breakBefore'>[],
): GeoJSON.FeatureCollection<GeoJSON.LineString, SegmentRange> {
  return {
    type: 'FeatureCollection',
    features: trackSegments(points.length, (i) => !!points[i]!.breakBefore)
      .filter(({ start, end }) => end - start >= 2)
      .map(({ start, end }) => ({
        type: 'Feature',
        properties: { start, end },
        geometry: {
          type: 'LineString',
          coordinates: points.slice(start, end).map((p) => [p.lng, p.lat]),
        },
      })),
  }
}

function timeIndex(times: readonly number[], time: number, after: boolean): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (after ? times[mid]! <= time : times[mid]! < time) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Retain an empty timed series when a segment contains no readings, so legacy fallback stays off. */
function segmentSeries(series: TimedSeries | null, start: number, end: number): TimedSeries | null {
  if (!series) return null
  const a = timeIndex(series.times, start, false)
  const b = timeIndex(series.times, end, true)
  if (a === 0 && b === series.times.length) return series
  return { times: series.times.slice(a, b), values: series.values.slice(a, b) }
}

/**
 * Reads a timed series at a moment: linear between the samples around it when both are within
 * {@link MAX_SAMPLE_GAP_S}, the nearest sample when only that one is, otherwise `null` (a dropout).
 *
 * @param series - Time-ordered samples.
 * @param t - Moment in epoch milliseconds.
 * @returns The value at `t`, or `null`.
 */
export function sampleAtTime(series: TimedSeries, t: number): number | null {
  const { times, values } = series
  let lo = 0
  let hi = times.length - 1
  if (hi < 0) return null
  if (t <= times[0]!) return times[0]! - t <= MAX_SAMPLE_GAP_S * 1000 ? values[0]! : null
  if (t >= times[hi]!) return t - times[hi]! <= MAX_SAMPLE_GAP_S * 1000 ? values[hi]! : null
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid]! <= t) lo = mid
    else hi = mid
  }
  const t0 = times[lo]!
  const t1 = times[hi]!
  const gap = MAX_SAMPLE_GAP_S * 1000
  if (t1 - t0 <= gap) {
    const f = t1 === t0 ? 0 : (t - t0) / (t1 - t0)
    return values[lo]! + (values[hi]! - values[lo]!) * f
  }
  if (t - t0 <= gap) return values[lo]!
  if (t1 - t <= gap) return values[hi]!
  return null
}

/** Samples an auxiliary series onto a target index along the GPS track by normalized fraction. */
function sampleAtFraction(series: readonly (number | null)[], fraction: number): number | null {
  if (series.length === 0) {
    return null
  }
  const idx = Math.min(series.length - 1, Math.max(0, Math.round(fraction * (series.length - 1))))
  return series[idx] ?? null
}

/**
 * Aligns GPS coordinates with elevation, speed, heart rate, power, cadence,
 * cumulative distance, smoothed gradient (%) and heading.
 *
 * @param streams - All streams returned for one activity.
 * @param activity - Parent activity record (supplies fallback total distance).
 * @returns Ordered aligned telemetry points.
 */
export function buildAlignedTrack(
  streams: readonly ActivityStream[],
  activity?: Pick<Activity, 'distance'> | null,
): AlignedTrackPoint[] {
  const gpsStream =
    streams.find((s) => s.streamType === 'map') ??
    streams.find((s) => s.waypoints.some((wp) => validNumber(wp.lat) !== null))

  if (!gpsStream) {
    return []
  }

  const rawCoords: Array<{ lat: number; lng: number; time: number | null; segmentStart: boolean }> =
    []
  let segmentStart = false
  for (const wp of gpsStream.waypoints) {
    segmentStart ||= wp.segment_start === true
    const lat = validNumber(wp.lat)
    const lng = validNumber(wp.lon)
    if (lat === null || lng === null || !isValidGpsPoint(lat, lng)) continue
    rawCoords.push({ lat, lng, time: parseStreamTime(wp.time), segmentStart })
    segmentStart = false
  }
  if (rawCoords.length === 0) {
    return []
  }

  const eleSeries = extractSeries(streams, STREAM_TYPE.elevation, 'ele')
  const velSeries = extractSeries(streams, STREAM_TYPE.velocity, 'vel')
  const hrSeries = extractSeries(streams, STREAM_TYPE.hr, 'hr')
  const powerSeries = extractSeries(streams, STREAM_TYPE.power, 'power')
  const cadSeries = extractSeries(streams, STREAM_TYPE.cadence, 'cad')

  // With timestamps on every GPS sample, each metric is read at the GPS sample's moment, so streams
  // recorded at different rates, or with dropouts, stay in step with the position. Without them the
  // metric is read at the same share of its own samples.
  const timed = rawCoords.every((c) => c.time !== null)
  const startTime = timed ? rawCoords[0]!.time! : null
  const sources = {
    ele: timed ? extractTimedSeries(streams, STREAM_TYPE.elevation, 'ele') : null,
    vel: timed ? extractTimedSeries(streams, STREAM_TYPE.velocity, 'vel') : null,
    hr: timed ? extractTimedSeries(streams, STREAM_TYPE.hr, 'hr') : null,
    power: timed ? extractTimedSeries(streams, STREAM_TYPE.power, 'power') : null,
    cad: timed ? extractTimedSeries(streams, STREAM_TYPE.cadence, 'cad') : null,
  }
  let timedSeries = sources
  const read = (
    key: 'ele' | 'vel' | 'hr' | 'power' | 'cad',
    fallback: readonly (number | null)[],
    time: number | null,
    frac: number,
  ): number | null => {
    const series = timedSeries?.[key]
    if (series && time !== null) return sampleAtTime(series, time)
    return sampleAtFraction(fallback, frac)
  }

  const count = rawCoords.length
  const gaps = rawCoords
    .slice(1)
    .map((coord, i) => (timed ? (coord.time! - rawCoords[i]!.time!) / 1000 : 0))
  const pauseThreshold = pauseThresholdSeconds(gaps.filter((dt) => dt > 0))
  const breaks = rawCoords.map((c, i) => i > 0 && (c.segmentStart || gaps[i - 1]! > pauseThreshold))
  const cumDistances: number[] = [0]
  for (let i = 1; i < count; i += 1) {
    const prev = rawCoords[i - 1]!
    const curr = rawCoords[i]!
    const step = breaks[i] ? 0 : haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng)
    cumDistances.push(cumDistances[i - 1]! + step)
  }

  // If haversine sum is 0 (e.g. stationary), fall back to activity distance.
  const totalGeoDist = cumDistances[count - 1] ?? 0
  const fallbackTotal = activity?.distance ?? 0
  const scaleFactor = totalGeoDist > 10 && fallbackTotal > 10 ? fallbackTotal / totalGeoDist : 1

  const segments = trackSegments(count, (i) => breaks[i]!)
  let segmentIndex = 0
  const points: AlignedTrackPoint[] = rawCoords.map((coord, i) => {
    if (breaks[i]) segmentIndex++
    const { start, end } = segments[segmentIndex]!
    if (timed && i === start) {
      timedSeries = { ...sources }
      for (const key of Object.keys(sources) as (keyof typeof sources)[]) {
        timedSeries[key] = segmentSeries(sources[key], coord.time!, rawCoords[end - 1]!.time!)
      }
    }
    const frac = count === 1 ? 0 : i / (count - 1)
    const velMs = read('vel', velSeries, coord.time, frac)
    const nextCoord = rawCoords[Math.min(end - 1, i + 2)] ?? coord
    const prevCoord = rawCoords[Math.max(start, i - 2)] ?? coord
    const bearing =
      nextCoord.lat !== prevCoord.lat || nextCoord.lng !== prevCoord.lng
        ? computeBearing(prevCoord.lng, prevCoord.lat, nextCoord.lng, nextCoord.lat)
        : 0

    return {
      index: i,
      lat: coord.lat,
      lng: coord.lng,
      distanceM: (cumDistances[i] ?? 0) * scaleFactor,
      elevationM: read('ele', eleSeries, coord.time, frac),
      gradePct: null,
      speedKmh: velMs !== null ? velMs * 3.6 : null,
      hr: read('hr', hrSeries, coord.time, frac),
      power: read('power', powerSeries, coord.time, frac),
      cadence: read('cad', cadSeries, coord.time, frac),
      bearing,
      timestampMs: coord.time,
      breakBefore: breaks[i]!,
      timeS: startTime !== null && coord.time !== null ? (coord.time - startTime) / 1000 : null,
    }
  })

  // Compute smoothed gradient (%) over a +/- window covering at least ~35m to suppress GPS jitter.
  const hasElevation = points.some((p) => p.elevationM !== null)
  if (hasElevation && count >= 3) {
    const halfWin = Math.max(2, Math.min(8, Math.round(count / 120)))
    let segmentStart = 0
    let segmentEnd = -1
    for (let i = 0; i < count; i += 1) {
      if (i > segmentEnd) {
        segmentStart = segmentEnd = i
        while (segmentEnd + 1 < count && !breaks[segmentEnd + 1]) segmentEnd++
      }
      let lo = Math.max(segmentStart, i - halfWin)
      let hi = Math.min(segmentEnd, i + halfWin)
      while (hi < segmentEnd && points[hi]!.distanceM - points[lo]!.distanceM < 35) {
        hi += 1
      }
      while (lo > segmentStart && points[hi]!.distanceM - points[lo]!.distanceM < 35) {
        lo -= 1
      }
      const pLo = points[lo]!
      const pHi = points[hi]!
      const dDist = pHi.distanceM - pLo.distanceM
      if (dDist >= 12 && pLo.elevationM !== null && pHi.elevationM !== null) {
        const rawGrade = ((pHi.elevationM - pLo.elevationM) / dDist) * 100
        points[i]!.gradePct = Math.max(-28, Math.min(28, Number(rawGrade.toFixed(1))))
      } else {
        points[i]!.gradePct = 0
      }
    }
  }

  return points
}

/**
 * Place original sensor samples on the distance axis between GPS fixes. The chart and elevation
 * profile share this timeline; each row retains the nearest map index and each fix its chart index.
 * @param gps - The viewer's aligned GPS track.
 * @param streams - Only the streams the viewer may see.
 * @returns Chart rows and the corresponding row index for each GPS fix.
 */
export function buildChartTrack(gps: AlignedTrackPoint[], streams: readonly ActivityStream[]) {
  // No shared clock means the existing fraction-aligned GPS samples are the available axis.
  if (!gps.every((point) => point.timeS !== null)) {
    return {
      points: gps.map((p) => (p.hr === 0 ? { ...p, hr: null } : p)),
      gpsIndices: gps.map((p) => p.index),
    }
  }
  const points: AlignedTrackPoint[] = []
  const gpsIndices: number[] = []
  const speed = extractTimedSeries(streams, STREAM_TYPE.velocity, 'vel')
  const hr = extractTimedSeries(streams, STREAM_TYPE.hr, 'hr')
  const power = extractTimedSeries(streams, STREAM_TYPE.power, 'power')
  const cadence = extractTimedSeries(streams, STREAM_TYPE.cadence, 'cad')
  const segments = trackSegments(gps.length, (i) => !!gps[i]!.breakBefore)
  let segmentIndex = 0
  let localSpeed = speed,
    localHr = hr,
    localPower = power,
    localCadence = cadence
  const times = new Set<number>()
  for (const series of [speed, hr, power, cadence]) {
    if (!series) continue
    for (let i = 0; i < series.times.length; i++) {
      const time = series.times[i]!
      times.add(time)
      // Draw a gap even when the GPS recorder also missed the entire sensor dropout.
      const next = series.times[i + 1]
      if (next !== undefined && next - time > MAX_SAMPLE_GAP_S * 2000) {
        times.add((time + next) / 2)
      }
    }
  }
  const timeline = [...times].sort((a, b) => a - b)
  let j = 0
  const lerp = (a: number | null, b: number | null, f: number) =>
    a === null || b === null ? null : a + (b - a) * f
  for (let i = 0; i < gps.length; i++) {
    const curr = gps[i]!
    const prev = gps[i - 1]
    if (curr.breakBefore && i > 0) segmentIndex++
    const segment = segments[segmentIndex]!
    if (
      i === segment.start &&
      curr.timestampMs != null &&
      gps[segment.end - 1]!.timestampMs != null
    ) {
      const from = curr.timestampMs!
      const to = gps[segment.end - 1]!.timestampMs!
      localSpeed = segmentSeries(speed, from, to)
      localHr = segmentSeries(hr, from, to)
      localPower = segmentSeries(power, from, to)
      localCadence = segmentSeries(cadence, from, to)
    }
    const end = curr.timestampMs
    const start = prev?.timestampMs
    if (prev && start != null && end != null && start < end && !curr.breakBefore) {
      while (j < timeline.length && timeline[j]! < end) {
        const t = timeline[j++]!
        if (t <= start) continue
        const f = (t - start) / (end - start)
        const closest = f <= 0.5 ? prev : curr
        const velocity = localSpeed && sampleAtTime(localSpeed, t)
        const heartRate = localHr ? sampleAtTime(localHr, t) : closest.hr
        points.push({
          ...closest,
          lat: prev.lat + (curr.lat - prev.lat) * f,
          lng: prev.lng + (((curr.lng - prev.lng + 540) % 360) - 180) * f,
          distanceM: prev.distanceM + (curr.distanceM - prev.distanceM) * f,
          timeS: lerp(prev.timeS, curr.timeS, f),
          timestampMs: t,
          breakBefore: false,
          elevationM: lerp(prev.elevationM, curr.elevationM, f),
          gradePct: lerp(prev.gradePct, curr.gradePct, f),
          speedKmh: speed ? (velocity === null ? null : velocity * 3.6) : closest.speedKmh,
          hr: heartRate === 0 ? null : heartRate,
          power: localPower ? sampleAtTime(localPower, t) : closest.power,
          cadence: localCadence ? sampleAtTime(localCadence, t) : closest.cadence,
        })
      }
    }
    gpsIndices.push(points.length)
    points.push(curr.hr === 0 ? { ...curr, hr: null } : curr)
  }
  return { points, gpsIndices }
}

/** Shortest gap that counts as a pause, whatever the sampling rate (GPX import's `PAUSE_DETECTION_THRESHOLD_SECONDS`). */
const PAUSE_MIN_S = 15
/** A gap this many times the usual gap is a pause (GPX import's `PAUSE_DETECTION_SAMPLING_FACTOR`). */
const PAUSE_SAMPLING_FACTOR = 3
/** Fewer positive gaps than this give no usual gap (GPX import's `PAUSE_DETECTION_MIN_GAPS_FOR_MEDIAN`). */
const PAUSE_MIN_GAPS_FOR_MEDIAN = 3

/**
 * The gap above which the recording paused, by the rule GPX import uses for moving time: three
 * times the median gap, but at least {@link PAUSE_MIN_S}.
 *
 * @param gaps - Positive gaps between consecutive samples, in seconds.
 * @returns The pause threshold in seconds.
 */
function pauseThresholdSeconds(gaps: readonly number[]): number {
  if (gaps.length < PAUSE_MIN_GAPS_FOR_MEDIAN) return PAUSE_MIN_S
  const sorted = [...gaps].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  return Math.max(PAUSE_MIN_S, PAUSE_SAMPLING_FACTOR * median)
}

/**
 * Average speed over a range of the track as moving distance over moving time, the way the
 * activity's average speed is, rather than a mean of the speed samples (which overweights densely
 * sampled stretches and reads repeated timestamps' placeholder zeros). Pauses are told apart over
 * the whole track as GPX import tells them; a pause adds neither distance nor time.
 *
 * @param points - Aligned track points.
 * @param range - Inclusive point range, or `null` for the whole track.
 * @returns Speed in km/h, or `null` without timestamps or moving time.
 */
export function movingSpeedKmh(
  points: readonly AlignedTrackPoint[],
  range: readonly [number, number] | null,
): number | null {
  if (points.length < 2 || points.some((p) => p.timeS === null)) return null
  const gapBefore = (i: number) => points[i]!.timeS! - points[i - 1]!.timeS!
  const threshold = points.some((p) => p.breakBefore === undefined)
    ? pauseThresholdSeconds(
        points
          .slice(1)
          .map((_, k) => gapBefore(k + 1))
          .filter((dt) => dt > 0),
      )
    : Infinity
  const [from, to] = range ?? [0, points.length - 1]
  let distanceM = 0
  let seconds = 0
  for (let i = Math.max(1, from + 1); i <= to; i += 1) {
    const dt = gapBefore(i)
    if (points[i]!.breakBefore || dt > threshold) continue
    distanceM += points[i]!.distanceM - points[i - 1]!.distanceM
    seconds += Math.max(0, dt)
  }
  return seconds > 0 ? (distanceM / seconds) * 3.6 : null
}

/** A gap longer than this is a pause that counts for one second (the backend's `_SERIES_MAX_SAMPLE_GAP_SECONDS`). */
const SERIES_MAX_SAMPLE_GAP_S = 30

/** Round seconds from the first sensor reading to the nearest even integer on a half-second tie, as in the importer. */
function sampleSecond(milliseconds: number): number {
  const seconds = milliseconds / 1000
  const floor = Math.floor(seconds)
  return seconds - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(seconds)
}

/** Summarize the original readings whose measured intervals overlap the inclusive selection. */
function measuredStats(
  series: TimedSeries,
  key: SensorMetric | 'velocity',
  bounds: readonly [number, number] | null,
  origin = series.times[0]!,
  count = series.times.length,
) {
  const start = bounds ? sampleSecond(bounds[0] - origin) : -Infinity
  const end = bounds ? sampleSecond(bounds[1] - origin) + 1 : Infinity
  let sum = 0
  let duration = 0
  let max: number | null = null
  for (let i = 0; i < count; i++) {
    const at = sampleSecond(series.times[i]! - origin)
    const next = series.times[i + 1]
    const gap = next === undefined ? 1 : sampleSecond(next - origin) - at
    const value = series.values[i]!
    // A zero heart-rate sample terminates the preceding reading's interval.
    if (key === 'hr' && value <= 0) continue
    const t = series.times[i]!
    if (!bounds || (bounds[0] <= t && t <= bounds[1])) max = Math.max(max ?? value, value)
    if (gap <= 0) continue
    const length = gap <= SERIES_MAX_SAMPLE_GAP_S ? gap : 1
    const until = next !== undefined && gap <= SERIES_MAX_SAMPLE_GAP_S ? next : t + 1000
    // Test the original timestamps before rounding weights: a future subsecond spike
    // must not count in either statistic, even if it rounds into the last selected second.
    if (bounds && (t > bounds[1] || until <= bounds[0])) continue
    if (key !== 'velocity') max = Math.max(max ?? value, value)
    const overlap = Math.max(0, Math.min(end, at + length) - Math.max(start, at))
    sum += value * overlap
    duration += overlap
  }
  return { sum, duration, max }
}

type SensorMetric = 'hr' | 'power' | 'cadence'

/** Average and maximum measurements shared by the selection strip and the metric charts. */
export interface TrackMetricSummary {
  avgSpeedKmh: number | null
  avgHr: number | null
  avgPower: number | null
  avgCadence: number | null
  maxSpeedKmh: number | null
  /** True only for the visible speed maximum reported for the whole activity. */
  recordedSpeedPeak: boolean
  /** Raw peak, for explaining a difference from the session summary. */
  sampledSpeedPeakKmh: number | null
  maxHr: number | null
  maxPower: number | null
  maxCadence: number | null
}

/**
 * Summarize visible measurements over the selected GPS interval. Chart interpolation is for display only.
 * @param points - Privacy-filtered aligned GPS points.
 * @param streams - Recorded sensor streams.
 * @param range - Inclusive indices or null for the entire recording.
 * @param recorded - Whole-session averages and speed peak reported by the importer or device.
 * @returns Averages and peaks for speed, heart rate, power and cadence in metric units.
 */
export function summarizeTrackMetrics(
  points: readonly AlignedTrackPoint[],
  streams: readonly ActivityStream[],
  range: readonly [number, number] | null,
  recorded?:
    | (Pick<Activity, 'averageSpeed' | 'averageHr' | 'averagePower' | 'averageCadence'> &
        Partial<Pick<Activity, 'maxSpeed'>>)
    | null,
): TrackMetricSummary {
  const session = range ? null : recorded
  const selected = range ? points.slice(range[0], range[1] + 1) : points
  const start = selected[0]?.timestampMs
  const end = selected[selected.length - 1]?.timestampMs
  const bounds = range && start != null && end != null ? ([start, end] as const) : null
  const timedTrack = points.every((p) => p.timeS !== null)
  const segments = trackSegments(points.length, (i) => timedTrack && !!points[i]!.breakBefore)
  const sampleStats = (values: readonly (number | null)[], ignoreZero: boolean) => {
    let total = 0
    let count = 0
    let max: number | null = null
    for (const v of values) {
      if (v === null || (ignoreZero && v <= 0)) continue
      total += v
      count++
      max = Math.max(max ?? v, v)
    }
    return { avg: count ? total / count : null, max }
  }
  type MetricStats = { avg: number | null; max: number | null; unlocated?: boolean }
  const metric = (key: SensorMetric | 'velocity'): MetricStats => {
    const pointKey = key === 'velocity' ? 'speedKmh' : key
    // The full chart includes original visible measurements between GPS fixes. A selected
    // range can be entirely inside a held reading even when no new measurement falls in it.
    if (!points.some((p) => p[pointKey] !== null)) return { avg: null, max: null }
    const field = key === 'cadence' ? 'cad' : key === 'velocity' ? 'vel' : key
    const source = extractTimedSeries(streams, STREAM_TYPE[key], field)
    const asDisplayUnits = (v: number | null) => (key === 'velocity' && v !== null ? v * 3.6 : v)
    if (source && (!range || bounds)) {
      let sum = 0
      let duration = 0
      let locatedCount = 0
      let max: number | null = null
      for (const { start, end } of segments) {
        if (range && (end <= range[0] || start > range[1])) continue
        const from = points[start]!.timestampMs
        const to = points[end - 1]!.timestampMs
        const split = timedTrack && from != null && to != null
        if (split && bounds && (to < bounds[0] || from > bounds[1])) continue
        const local = split ? segmentSeries(source, from, to)! : source
        // A timestamp shared by two touching endpoints belongs to the next run if both are selected.
        const shared =
          to != null &&
          points[end]?.timestampMs === to &&
          (!range || end <= range[1]) &&
          local.times[local.times.length - 1] === to
        const count = local.times.length - (shared ? 1 : 0)
        locatedCount += count
        const measured = measuredStats(local, key, bounds, source.times[0]!, count)
        sum += measured.sum
        duration += measured.duration
        if (measured.max !== null) max = Math.max(max ?? measured.max, measured.max)
      }
      return {
        avg: asDisplayUnits(duration ? sum / duration : null),
        max: asDisplayUnits(max),
        unlocated: locatedCount < source.times.length,
      }
    }
    const raw = extractSeries(streams, STREAM_TYPE[key], field)
    if (raw.length) {
      // Legacy streams without usable timestamps are positioned by normalized track index.
      const last = points[points.length - 1]!.index || 1
      const firstRaw = range ? Math.ceil((selected[0]!.index / last) * (raw.length - 1)) : 0
      const lastRaw = range
        ? Math.floor((selected[selected.length - 1]!.index / last) * (raw.length - 1))
        : raw.length - 1
      const sampled = sampleStats(raw.slice(firstRaw, lastRaw + 1), key === 'hr')
      return { avg: asDisplayUnits(sampled.avg), max: asDisplayUnits(sampled.max) }
    }
    return sampleStats(
      selected.map((p) => p[pointKey]),
      key === 'hr',
    )
  }
  const hr = metric('hr')
  const power = metric('power')
  const cadence = metric('cadence')
  const speed = metric('velocity')
  // A recorded peak may differ from the raw samples. Never re-introduce a hidden
  // stream or carry a ride-level peak onto a selected stretch.
  const peak = validNumber(session?.maxSpeed)
  const recordedSpeedPeak = speed.max !== null && peak !== null && peak > 0
  let avgSpeedKmh = speed.avg
  if (points.some((p) => p.speedKmh !== null) && start != null && end != null) {
    avgSpeedKmh = movingSpeedKmh(points, range)
  }
  // A device average covers the whole recording, including readings inside a GPS break.
  // Use it only when the same measurements belong to the distance chart.
  const average = (
    metric: MetricStats,
    recordedValue: number | null | undefined,
    fallback = metric.avg,
  ) =>
    metric.avg !== null && !metric.unlocated && recordedValue != null ? recordedValue : fallback
  return {
    avgSpeedKmh: average(
      speed,
      session?.averageSpeed != null ? session.averageSpeed * 3.6 : null,
      avgSpeedKmh,
    ),
    avgPower: average(power, session?.averagePower),
    avgHr: average(hr, session?.averageHr && session.averageHr > 0 ? session.averageHr : null),
    avgCadence: average(cadence, session?.averageCadence),
    maxSpeedKmh: recordedSpeedPeak ? peak * 3.6 : speed.max,
    recordedSpeedPeak,
    sampledSpeedPeakKmh: speed.max,
    maxPower: power.max,
    maxHr: hr.max,
    maxCadence: cadence.max,
  }
}

/**
 * Computes climb/flat/descent statistics from aligned track points.
 *
 * @param points - Aligned track points with smoothed grade.
 * @returns Grade summary, or `null` when elevation/grade data is unavailable.
 */
export function computeGradeSummary(points: readonly AlignedTrackPoint[]): GradeSummary | null {
  const graded = points.filter((p) => p.gradePct !== null)
  if (graded.length < 3) {
    return null
  }

  let maxGradePct = -Infinity
  let minGradePct = Infinity
  let climbDistanceM = 0
  let flatDistanceM = 0
  let descentDistanceM = 0
  let climbWeightedSum = 0

  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!
    const curr = points[i]!
    const g = curr.gradePct
    if (g === null) {
      continue
    }
    if (g > maxGradePct) maxGradePct = g
    if (g < minGradePct) minGradePct = g
    const segDist = Math.max(0, curr.distanceM - prev.distanceM)
    if (g >= 1.5) {
      climbDistanceM += segDist
      climbWeightedSum += g * segDist
    } else if (g <= -1.5) {
      descentDistanceM += segDist
    } else {
      flatDistanceM += segDist
    }
  }

  const totalDist = climbDistanceM + flatDistanceM + descentDistanceM
  if (totalDist <= 0 || !Number.isFinite(maxGradePct)) {
    return null
  }

  return {
    maxGradePct: Number(maxGradePct.toFixed(1)),
    minGradePct: Number(minGradePct.toFixed(1)),
    avgClimbGradePct:
      climbDistanceM > 0 ? Number((climbWeightedSum / climbDistanceM).toFixed(1)) : 0,
    climbDistanceM,
    flatDistanceM,
    descentDistanceM,
    climbSharePct: Math.round((climbDistanceM / totalDist) * 100),
    flatSharePct: Math.round((flatDistanceM / totalDist) * 100),
    descentSharePct: Math.round((descentDistanceM / totalDist) * 100),
  }
}

/**
 * Buckets the ride's power into the Coggan 7-zone model by time spent in each zone. Zones are a
 * share of the rider's FTP when one is set; otherwise of an estimate from this ride (normalized
 * power, else average power, else 92 % of the 90th-percentile sample), which is flagged so the
 * view can say so, since an estimate makes every ride look alike.
 *
 * Each sample counts for the time until the next one, capped at {@link MAX_SAMPLE_GAP_S} so a
 * pause does not count as time in a zone; samples without timestamps count one second each.
 *
 * @param streams - Activity streams.
 * @param activity - Parent activity metrics, for the estimate.
 * @param ftp - The rider's FTP in watts, or `null` to estimate.
 * @returns The reference FTP, where it came from, and the zone buckets; `null` without power data.
 */
export function computePowerZones(
  streams: readonly ActivityStream[],
  activity?: Pick<Activity, 'normalizedPower' | 'averagePower'> | null,
  ftp: number | null = null,
): { referenceFtp: number; ftpSource: 'user' | 'estimated'; zones: PowerZoneBucket[] } | null {
  const stream = streams.find((s) => s.streamType === STREAM_TYPE.power)
  const samples: { w: number; t: number | null }[] = []
  for (const wp of stream?.waypoints ?? []) {
    const w = validNumber(wp.power)
    if (w !== null && w >= 0) samples.push({ w, t: parseStreamTime(wp.time) })
  }
  if (samples.length < 10) {
    return null
  }

  const nonZero = samples
    .map((s) => s.w)
    .filter((v) => v > 0)
    .sort((a, b) => a - b)
  if (nonZero.length < 5) {
    return null
  }
  const p90 = nonZero[Math.floor(nonZero.length * 0.9)] ?? 200
  const referenceFtp =
    ftp && ftp > 0
      ? ftp
      : Math.max(100, Math.round(activity?.normalizedPower ?? activity?.averagePower ?? p90 * 0.92))

  const thresholds = POWER_ZONE_SPEC.map((zone) => (zone.minPct * referenceFtp) / 100)
  const seconds = POWER_ZONE_SPEC.map(() => 0)
  const counts = POWER_ZONE_SPEC.map(() => 0)
  samples.forEach((sample, i) => {
    const next = samples[i + 1]
    const dt =
      sample.t !== null && next?.t != null
        ? Math.min(MAX_SAMPLE_GAP_S, Math.max(0, (next.t - sample.t) / 1000))
        : 1
    let idx = 0
    while (idx + 1 < thresholds.length && sample.w >= thresholds[idx + 1]!) idx++
    seconds[idx] = (seconds[idx] ?? 0) + dt
    counts[idx] = (counts[idx] ?? 0) + 1
  })

  const total = seconds.reduce((a, b) => a + b, 0) || 1
  const zones: PowerZoneBucket[] = POWER_ZONE_SPEC.map((spec, idx) => {
    // Show the whole watts belonging to this half-open interval.
    const minW = Math.ceil(thresholds[idx]!)
    const next = thresholds[idx + 1]
    const rangeWatts = next !== undefined ? `${minW}–${Math.ceil(next) - 1} W` : `≥${minW} W`
    const zoneSeconds = seconds[idx] ?? 0
    return {
      zone: spec.zone,
      nameKey: spec.nameKey,
      rangeWatts,
      percent: Number(((zoneSeconds / total) * 100).toFixed(1)),
      sampleCount: counts[idx] ?? 0,
      seconds: Math.round(zoneSeconds),
      color: spec.color,
    }
  })

  return { referenceFtp, ftpSource: ftp && ftp > 0 ? 'user' : 'estimated', zones }
}

/** Upper boundaries of the grade colours shared by the profile and the map. */
export const GRADE_BANDS = [
  { to: -4, color: '#0ea5e9' },
  { to: 1.5, color: '#22c55e' },
  { to: 4, color: '#84cc16' },
  { to: 6.5, color: '#eab308' },
  { to: 9.5, color: '#f97316' },
  { to: 13, color: '#ef4444' },
  { to: null, color: '#a855f7' },
] as const

/** Maps a cycling grade percentage to a classic climb-profile colour. */
export function gradeColor(gradePct: number): string {
  if (gradePct <= GRADE_BANDS[0].to) return GRADE_BANDS[0].color
  return GRADE_BANDS.find((band) => band.to === null || gradePct < band.to)!.color
}

/** Interpolates a 0–1 ratio across a perceptual teal → yellow → orange → red ramp. */
function rampColor(ratio: number): string {
  const t = Math.max(0, Math.min(1, ratio))
  if (t < 0.25) return '#06b6d4'
  if (t < 0.5) return '#22c55e'
  if (t < 0.75) return '#f59e0b'
  if (t < 0.9) return '#f97316'
  return '#ef4444'
}

/** Returns which colour modes have usable data on the given aligned track. */
export function availableColorModes(points: readonly AlignedTrackPoint[]): TrackColorMode[] {
  const modes: TrackColorMode[] = ['solid']
  if (points.some((p) => p.elevationM !== null)) {
    modes.push('elevation')
  }
  if (points.some((p) => p.gradePct !== null)) {
    modes.push('grade')
  }
  if (points.some((p) => p.speedKmh !== null)) {
    modes.push('speed')
  }
  if (points.some((p) => p.hr !== null)) {
    modes.push('hr')
  }
  if (points.some((p) => p.power !== null)) {
    modes.push('power')
  }
  return modes
}

/**
 * Builds a GeoJSON FeatureCollection of coloured line segments for MapLibre
 * rendering, plus a human-readable legend for the chosen metric mode.
 *
 * @param points - Aligned track points.
 * @param mode - Active colouring metric.
 * @param solidColor - Brand colour used when `mode === 'solid'`.
 * @returns GeoJSON FeatureCollection and colour legend.
 */
export function buildColoredTrackGeoJson(
  points: readonly AlignedTrackPoint[],
  mode: TrackColorMode,
  solidColor = '#1d9e75',
): {
  geojson: GeoJSON.FeatureCollection<GeoJSON.LineString, { color: string }>
  legend: ColorLegend
} {
  if (points.length < 2) {
    return {
      geojson: { type: 'FeatureCollection', features: [] },
      legend: { mode, stops: [] },
    }
  }

  const segments = trackSegments(points.length, (i) => !!points[i]!.breakBefore)
  if (mode === 'solid') {
    const features: GeoJSON.Feature<GeoJSON.LineString, { color: string }>[] = segments
      .filter(({ start, end }) => end - start >= 2)
      .map(({ start, end }) => ({
        type: 'Feature',
        properties: { color: solidColor },
        geometry: {
          type: 'LineString',
          coordinates: points.slice(start, end).map((p) => [p.lng, p.lat]),
        },
      }))
    return { geojson: { type: 'FeatureCollection', features }, legend: { mode, stops: [] } }
  }

  const pickValue = (p: AlignedTrackPoint): number | null => {
    switch (mode) {
      case 'elevation':
        return p.elevationM
      case 'grade':
        return p.gradePct
      case 'speed':
        return p.speedKmh
      case 'hr':
        return p.hr
      case 'power':
        return p.power
      default:
        return null
    }
  }

  const values = points.map(pickValue).filter((v): v is number => v !== null)
  const minVal = values.reduce((min, value) => Math.min(min, value), values[0] ?? 0)
  const maxVal = values.reduce((max, value) => Math.max(max, value), values[0] ?? 1)
  const span = Math.max(1e-6, maxVal - minVal)

  const colorAt = (p: AlignedTrackPoint): string => {
    const val = pickValue(p)
    if (val === null) return solidColor
    if (mode === 'grade') return gradeColor(val)
    return rampColor((val - minVal) / span)
  }

  // Merge consecutive points that share the exact same colour bucket so GeoJSON stays compact.
  const features: Array<GeoJSON.Feature<GeoJSON.LineString, { color: string }>> = []
  for (const { start, end } of segments) {
    let run = start
    let color = colorAt(points[start]!)
    for (let i = start + 1; i < end; i++) {
      const nextColor = colorAt(points[i]!)
      if (i < end - 1 && nextColor === color) continue
      features.push({
        type: 'Feature',
        properties: { color },
        geometry: {
          type: 'LineString',
          coordinates: points.slice(run, i + 1).map((p) => [p.lng, p.lat]),
        },
      })
      run = i
      color = nextColor
    }
  }

  const legend: ColorLegend =
    mode === 'grade'
      ? {
          mode,
          stops: [
            { color: '#0ea5e9', label: '<-4%' },
            { color: '#22c55e', label: '0%' },
            { color: '#eab308', label: '5%' },
            { color: '#f97316', label: '8%' },
            { color: '#ef4444', label: '11%' },
            { color: '#a855f7', label: '>13%' },
          ],
        }
      : {
          mode,
          stops: [
            { color: rampColor(0), value: minVal },
            { color: rampColor(0.25), value: minVal + span * 0.25 },
            { color: rampColor(0.5), value: minVal + span * 0.5 },
            { color: rampColor(0.75), value: minVal + span * 0.75 },
            { color: rampColor(1), value: maxVal },
          ],
        }

  return {
    geojson: { type: 'FeatureCollection', features },
    legend,
  }
}
