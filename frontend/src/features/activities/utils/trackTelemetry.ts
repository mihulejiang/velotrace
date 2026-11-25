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

  const rawCoords: Array<{ lat: number; lng: number }> = []
  for (const wp of gpsStream.waypoints) {
    const lat = validNumber(wp.lat)
    const lng = validNumber(wp.lon)
    if (lat !== null && lng !== null) {
      rawCoords.push({ lat, lng })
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
    const velMs = sampleAtFraction(velSeries, frac)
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
      elevationM: sampleAtFraction(eleSeries, frac),
      gradePct: null,
      speedKmh: velMs !== null ? velMs * 3.6 : null,
      hr: sampleAtFraction(hrSeries, frac),
      power: sampleAtFraction(powerSeries, frac),
      cadence: sampleAtFraction(cadSeries, frac),
      bearing,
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
 * Derives 7 Coggan power zones from an activity's power stream. Uses the
 * activity's normalized power (or 95% of 90th-percentile power) as a practical
 * reference threshold when no explicit FTP is stored.
 *
 * @param streams - Activity streams.
 * @param activity - Parent activity metrics.
 * @returns Estimated FTP and zone buckets, or `null` when no power stream exists.
 */
export function computePowerZones(
  streams: readonly ActivityStream[],
  activity?: Pick<Activity, 'normalizedPower' | 'averagePower'> | null,
): { referenceFtp: number; zones: PowerZoneBucket[] } | null {
  const powerSamples = extractSeries(streams, STREAM_TYPE.power, 'power').filter(
    (v): v is number => v !== null && v >= 0,
  )
  if (powerSamples.length < 10) {
    return null
  }

  const nonZero = powerSamples.filter((v) => v > 0).sort((a, b) => a - b)
  if (nonZero.length < 5) {
    return null
  }
  const p90 = nonZero[Math.floor(nonZero.length * 0.9)] ?? 200
  const referenceFtp = Math.max(
    100,
    Math.round(activity?.normalizedPower ?? activity?.averagePower ?? p90 * 0.92),
  )

  const counts = POWER_ZONE_SPEC.map(() => 0)
  for (const w of powerSamples) {
    const ratio = w / referenceFtp
    const idx = POWER_ZONE_SPEC.findIndex(
      (z) => ratio >= z.minPct && (z.maxPct === null || ratio < z.maxPct),
    )
    if (idx >= 0) {
      counts[idx] = (counts[idx] ?? 0) + 1
    }
  }

  const total = powerSamples.length
  const zones: PowerZoneBucket[] = POWER_ZONE_SPEC.map((spec, idx) => {
    const minW = Math.round(spec.minPct * referenceFtp)
    const maxW = spec.maxPct !== null ? Math.round(spec.maxPct * referenceFtp) : null
    const rangeWatts = maxW !== null ? `${minW}–${maxW} W` : `>${minW} W`
    const sampleCount = counts[idx] ?? 0
    return {
      zone: spec.zone,
      nameKey: spec.nameKey,
      rangeWatts,
      percent: Number(((sampleCount / total) * 100).toFixed(1)),
      sampleCount,
      color: spec.color,
    }
  })

  return { referenceFtp, zones }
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
