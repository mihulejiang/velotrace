import type { Activity, ActivityStream } from '../types'
import { STREAM_TYPE } from '../types'
import { computeBearing, haversineMeters } from './map3d'

/** Metric colour-mapping modes supported on the 3D activity map. */
export type TrackColorMode = 'solid' | 'elevation' | 'grade' | 'speed' | 'hr' | 'power'

/** One aligned telemetry sample along a GPS activity track. */
export interface AlignedTrackPoint {
  index: number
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
  stops: readonly { color: string; label: string }[]
}

const POWER_ZONE_SPEC: ReadonlyArray<{
  zone: number
  nameKey: string
  minPct: number
  maxPct: number | null
  color: string
}> = [
  { zone: 1, nameKey: 'activities.powerZones.z1', minPct: 0, maxPct: 0.55, color: '#94a3b8' },
  { zone: 2, nameKey: 'activities.powerZones.z2', minPct: 0.55, maxPct: 0.75, color: '#3b82f6' },
  { zone: 3, nameKey: 'activities.powerZones.z3', minPct: 0.75, maxPct: 0.9, color: '#22c55e' },
  { zone: 4, nameKey: 'activities.powerZones.z4', minPct: 0.9, maxPct: 1.05, color: '#eab308' },
  { zone: 5, nameKey: 'activities.powerZones.z5', minPct: 1.05, maxPct: 1.2, color: '#f97316' },
  { zone: 6, nameKey: 'activities.powerZones.z6', minPct: 1.2, maxPct: 1.5, color: '#ef4444' },
  { zone: 7, nameKey: 'activities.powerZones.z7', minPct: 1.5, maxPct: null, color: '#a855f7' },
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
function parseStreamTime(value: string | number | null | undefined): number | null {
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
  const times: number[] = []
  const values: number[] = []
  for (const wp of match.waypoints) {
    const t = parseStreamTime(wp.time)
    const v = validNumber(wp[field])
    // A repeated timestamp keeps its first sample: GPX import records a 0 speed placeholder for
    // a point whose time repeats the previous one's, and a series has one value per moment.
    if (t !== null && v !== null && t !== times[times.length - 1]) {
      times.push(t)
      values.push(v)
    }
  }
  return times.length > 0 ? { times, values } : null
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

  const rawCoords: Array<{ lat: number; lng: number; time: number | null }> = []
  for (const wp of gpsStream.waypoints) {
    const lat = validNumber(wp.lat)
    const lng = validNumber(wp.lon)
    if (lat !== null && lng !== null) {
      rawCoords.push({ lat, lng, time: parseStreamTime(wp.time) })
    }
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
  const timedSeries = timed
    ? {
        ele: extractTimedSeries(streams, STREAM_TYPE.elevation, 'ele'),
        vel: extractTimedSeries(streams, STREAM_TYPE.velocity, 'vel'),
        hr: extractTimedSeries(streams, STREAM_TYPE.hr, 'hr'),
        power: extractTimedSeries(streams, STREAM_TYPE.power, 'power'),
        cad: extractTimedSeries(streams, STREAM_TYPE.cadence, 'cad'),
      }
    : null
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
  const cumDistances: number[] = [0]
  for (let i = 1; i < count; i += 1) {
    const prev = rawCoords[i - 1]!
    const curr = rawCoords[i]!
    cumDistances.push(
      cumDistances[i - 1]! + haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng),
    )
  }

  // If haversine sum is 0 (e.g. stationary), fall back to activity distance.
  const totalGeoDist = cumDistances[count - 1] ?? 0
  const fallbackTotal = activity?.distance ?? 0
  const scaleFactor = totalGeoDist > 10 && fallbackTotal > 10 ? fallbackTotal / totalGeoDist : 1

  const points: AlignedTrackPoint[] = rawCoords.map((coord, i) => {
    const frac = count === 1 ? 0 : i / (count - 1)
    const velMs = read('vel', velSeries, coord.time, frac)
    const nextCoord = rawCoords[Math.min(count - 1, i + 2)] ?? coord
    const prevCoord = rawCoords[Math.max(0, i - 2)] ?? coord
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
      timeS: startTime !== null && coord.time !== null ? (coord.time - startTime) / 1000 : null,
    }
  })

  // Compute smoothed gradient (%) over a +/- window covering at least ~35m to suppress GPS jitter.
  const hasElevation = points.some((p) => p.elevationM !== null)
  if (hasElevation && count >= 3) {
    const halfWin = Math.max(2, Math.min(8, Math.round(count / 120)))
    for (let i = 0; i < count; i += 1) {
      let lo = Math.max(0, i - halfWin)
      let hi = Math.min(count - 1, i + halfWin)
      while (hi < count - 1 && points[hi]!.distanceM - points[lo]!.distanceM < 35) {
        hi += 1
      }
      while (lo > 0 && points[hi]!.distanceM - points[lo]!.distanceM < 35) {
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
  const gaps = points.slice(1).map((_, k) => gapBefore(k + 1))
  const threshold = pauseThresholdSeconds(gaps.filter((dt) => dt > 0))
  const [from, to] = range ?? [0, points.length - 1]
  let distanceM = 0
  let seconds = 0
  for (let i = Math.max(1, from + 1); i <= to; i += 1) {
    const dt = gapBefore(i)
    if (dt > threshold) continue
    distanceM += points[i]!.distanceM - points[i - 1]!.distanceM
    seconds += Math.max(0, dt)
  }
  return seconds > 0 ? (distanceM / seconds) * 3.6 : null
}

/** A gap longer than this is a pause that counts for one second (the backend's `_SERIES_MAX_SAMPLE_GAP_SECONDS`). */
const SERIES_MAX_SAMPLE_GAP_S = 30

/**
 * Average of a metric over a range of the track by time, the way the activity's averages are:
 * each sample holds until the next one, at whole seconds, and a gap over
 * {@link SERIES_MAX_SAMPLE_GAP_S} counts for one second. A sample mean would overweight the
 * stretches a smart-recording device logs most often.
 *
 * @param points - Aligned track points.
 * @param key - Metric to average; a 0 heart rate is a sensor dropout and is left out.
 * @param range - Inclusive point range, or `null` for the whole track.
 * @returns The average, or `null` without timestamps or values.
 */
export function timeWeightedMean(
  points: readonly AlignedTrackPoint[],
  key: 'hr' | 'power' | 'cadence',
  range: readonly [number, number] | null,
): number | null {
  if (points.some((p) => p.timeS === null)) return null
  const [from, to] = range ?? [0, points.length - 1]
  const samples = points
    .slice(from, to + 1)
    .filter((p) => p[key] !== null && !(key === 'hr' && p[key] === 0))
  if (samples.length === 0) return null
  let sum = 0
  let seconds = 0
  samples.forEach((p, i) => {
    const next = samples[i + 1]
    const gap = next ? Math.round(next.timeS!) - Math.round(p.timeS!) : 1
    if (gap <= 0) return
    const weight = gap <= SERIES_MAX_SAMPLE_GAP_S ? gap : 1
    sum += p[key]! * weight
    seconds += weight
  })
  return seconds > 0 ? sum / seconds : null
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

  const seconds = POWER_ZONE_SPEC.map(() => 0)
  const counts = POWER_ZONE_SPEC.map(() => 0)
  samples.forEach((sample, i) => {
    const next = samples[i + 1]
    const dt =
      sample.t !== null && next?.t != null
        ? Math.min(MAX_SAMPLE_GAP_S, Math.max(0, (next.t - sample.t) / 1000))
        : 1
    const ratio = sample.w / referenceFtp
    const idx = POWER_ZONE_SPEC.findIndex(
      (z) => ratio >= z.minPct && (z.maxPct === null || ratio < z.maxPct),
    )
    if (idx >= 0) {
      seconds[idx] = (seconds[idx] ?? 0) + dt
      counts[idx] = (counts[idx] ?? 0) + 1
    }
  })

  const total = seconds.reduce((a, b) => a + b, 0) || 1
  const zones: PowerZoneBucket[] = POWER_ZONE_SPEC.map((spec, idx) => {
    const minW = Math.round(spec.minPct * referenceFtp)
    const maxW = spec.maxPct !== null ? Math.round(spec.maxPct * referenceFtp) : null
    const rangeWatts = maxW !== null ? `${minW}–${maxW} W` : `>${minW} W`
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

/** Maps a cycling grade percentage to a classic climb-profile colour. */
export function gradeColor(gradePct: number): string {
  if (gradePct <= -4) return '#0ea5e9'
  if (gradePct < 1.5) return '#22c55e'
  if (gradePct < 4) return '#84cc16'
  if (gradePct < 6.5) return '#eab308'
  if (gradePct < 9.5) return '#f97316'
  if (gradePct < 13) return '#ef4444'
  return '#a855f7'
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

  if (mode === 'solid') {
    return {
      geojson: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { color: solidColor },
            geometry: {
              type: 'LineString',
              coordinates: points.map((p) => [p.lng, p.lat]),
            },
          },
        ],
      },
      legend: { mode, stops: [] },
    }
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
  const minVal = values.length > 0 ? Math.min(...values) : 0
  const maxVal = values.length > 0 ? Math.max(...values) : 1
  const span = Math.max(1e-6, maxVal - minVal)

  const colorAt = (p: AlignedTrackPoint): string => {
    const val = pickValue(p)
    if (val === null) return solidColor
    if (mode === 'grade') return gradeColor(val)
    return rampColor((val - minVal) / span)
  }

  // Merge consecutive points that share the exact same colour bucket so GeoJSON stays compact.
  const features: Array<GeoJSON.Feature<GeoJSON.LineString, { color: string }>> = []
  let runColor = colorAt(points[0]!)
  let runCoords: [number, number][] = [[points[0]!.lng, points[0]!.lat]]

  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i]!
    const nextColor = colorAt(pt)
    runCoords.push([pt.lng, pt.lat])
    if (nextColor !== runColor) {
      features.push({
        type: 'Feature',
        properties: { color: runColor },
        geometry: { type: 'LineString', coordinates: runCoords },
      })
      runColor = nextColor
      runCoords = [[pt.lng, pt.lat]]
    }
  }
  if (runCoords.length >= 2) {
    features.push({
      type: 'Feature',
      properties: { color: runColor },
      geometry: { type: 'LineString', coordinates: runCoords },
    })
  }

  const unitSuffix =
    mode === 'elevation'
      ? 'm'
      : mode === 'speed'
        ? 'km/h'
        : mode === 'hr'
          ? 'bpm'
          : mode === 'power'
            ? 'W'
            : '%'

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
            { color: '#06b6d4', label: `${Math.round(minVal)} ${unitSuffix}` },
            { color: '#22c55e', label: `${Math.round(minVal + span * 0.35)}` },
            { color: '#f59e0b', label: `${Math.round(minVal + span * 0.68)}` },
            { color: '#ef4444', label: `${Math.round(maxVal)} ${unitSuffix}` },
          ],
        }

  return {
    geojson: { type: 'FeatureCollection', features },
    legend,
  }
}
