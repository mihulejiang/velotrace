/**
 * Client-side `.fit`, `.gpx`, `.tcx` (and `.gz`) activity parsers aligned with VeloTrace backend:
 * - `backend/app/modules/activities/activity_file_import/fit_parser.py`
 * - `backend/app/modules/activities/activity_file_import/gpx_parser.py`
 * - `backend/app/modules/activities/activity_file_import/tcx_parser.py`
 * - `backend/app/modules/activities/activity_file_import/parser_utils.py`
 */

import type { ActivityType } from '@/features/activities/types'
import { parseFixedUtcOffsetMinutes } from '@/utils/datetime'
import { isValidGpsPoint } from '@/utils/validation'

import {
  calculateAvgAndMax,
  calculateInstantSpeed,
  calculatePaceFromDuration,
  calculatePowerMetrics,
  calculateRobustMax,
  computeDistanceFromWaypoints,
  computeElevationGainAndLoss,
  computeMovingTimeFromTimes,
  computePowerBests,
  DEFAULT_LAP_DISTANCE_KM,
  defineActivityType,
  doubleCadenceWaypoints,
  doubleRunningCadence,
  formatUtcIso,
  formatUtcSecond,
  geodesicDistanceMeters,
  gpsTrack,
  type GpsTrack,
  isRunningCadenceType,
  offsetSecondsToTimezone,
  pauseThresholdSeconds,
  parseTimestampMs,
  simplifyGpsTrack,
  ROUTE_PREVIEW_MAX_POINTS,
  smoothElevationStream,
  sumElevationDeltas,
  tilesOfTrack,
  toLocalDateString,
  VIRTUAL_ACTIVITY_TYPES,
} from '../compute/metrics'
import { gzipDecompress, isGzipBytes, sha256Hex } from '../db/crypto'
import type { ActivityStreamsBundle } from '../db/database'
import {
  decodeFitMessages,
  FIT_EPOCH_UNIX_SECONDS,
  FIT_INTENSITY,
  FIT_MANUFACTURERS,
  FIT_MSG,
  FIT_SPORTS,
  FIT_SUB_SPORTS,
  isFitBytes,
} from './fitDecoder'
import { parseXml, xmlAttr, xmlChild, xmlChildren, xmlWalk, type XmlNode } from './xmlParser'

export interface ParsedLap {
  start_time: string | null
  start_position_lat: number | null
  start_position_long: number | null
  end_position_lat: number | null
  end_position_long: number | null
  total_elapsed_time: number | null
  total_timer_time: number | null
  total_distance: number | null
  total_calories: number | null
  total_cycles: number | null
  avg_heart_rate: number | null
  max_heart_rate: number | null
  avg_cadence: number | null
  max_cadence: number | null
  avg_power: number | null
  max_power: number | null
  normalized_power: number | null
  total_ascent: number | null
  total_descent: number | null
  enhanced_avg_pace: number | null
  enhanced_avg_speed: number | null
  enhanced_max_pace: number | null
  enhanced_max_speed: number | null
  intensity: string | null
}

export interface ParsedActivitySummary {
  name: string
  description: string | null
  activity_type: ActivityType
  start_time: string
  end_time: string | null
  timezone: string
  local_date: string
  distance: number
  total_elapsed_time: number | null
  total_timer_time: number | null
  elevation_gain: number | null
  elevation_loss: number | null
  pace: number | null
  average_speed: number | null
  max_speed: number | null
  average_hr: number | null
  max_hr: number | null
  average_power: number | null
  max_power: number | null
  normalized_power: number | null
  average_cad: number | null
  max_cad: number | null
  calories: number | null
  total_cycles: number | null
  workout_feeling: number | null
  workout_rpe: number | null
  tracker_manufacturer: string | null
  tracker_model: string | null
}

export interface ParsedActivityPayload {
  activity: ParsedActivitySummary
  laps: ParsedLap[]
  streams: ActivityStreamsBundle
  powerBests: Record<number, number>
  explorerTiles: Array<[number, number]>
  routePreview: GpsTrack | null
  dedupKey: string
  fileExt: 'fit' | 'gpx' | 'tcx'
}

export interface ParseActivityOptions {
  defaultTimezone?: string
  activityNameInput?: string | null
  distancePerLapKm?: number
}

export class ActivityParseError extends Error {
  constructor(
    readonly code: 'unsupported_format' | 'invalid_file' | 'no_activities_found',
    message: string,
  ) {
    super(message)
    this.name = 'ActivityParseError'
  }
}

const DEFAULT_ACTIVITY_NAME = 'Workout'
const ELEVATION_MIN = -9999.99
const ELEVATION_MAX = 9999.99

/** Retains the source wall clock when a timed position carries an explicit non-zero offset. */
function extractIsoOffsetTimezone(rawTimestamp: string): string | null {
  const offset = /([+-]\d{2}):?(\d{2})$/.exec(rawTimestamp.trim())
  if (!offset || !parseFixedUtcOffsetMinutes(offset[0])) return null
  return `UTC${offset[1]}:${offset[2]}`
}

function sanitizeElevation(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return value >= ELEVATION_MIN && value <= ELEVATION_MAX ? value : null
}

function safeFloat(text: string | null | undefined): number | null {
  if (!text) return null
  const n = Number.parseFloat(text.trim())
  return Number.isFinite(n) ? n : null
}

function safeInt(text: string | null | undefined): number | null {
  const f = safeFloat(text)
  return f === null ? null : Math.trunc(f)
}

function numField(fields: Record<string, number | string>, key: string): number | null {
  const v = fields[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function strField(fields: Record<string, number | string>, key: string): string | null {
  const v = fields[key]
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  return null
}

function sliceByTimeRange<T extends { time: string }>(
  stream: readonly T[],
  startMs: number,
  endMs: number,
): T[] {
  const out: T[] = []
  for (const wp of stream) {
    const t = parseTimestampMs(wp.time)
    if (t !== null && t >= startMs && t <= endMs) {
      out.push(wp)
    }
  }
  return out
}

function sliceLapElevation(
  smoothedEle: ReadonlyArray<{ time: string; ele: number }>,
  startMs: number,
  endMs: number,
): Array<{ time: string; ele: number }> {
  let first = -1
  let last = -1
  for (let i = 0; i < smoothedEle.length; i += 1) {
    const t = parseTimestampMs(smoothedEle[i]!.time)
    if (t === null) continue
    if (t >= startMs && t <= endMs) {
      if (first < 0) first = i
      last = i
    }
  }
  if (first < 0 || last < 0) return []
  const firstMs = parseTimestampMs(smoothedEle[first]!.time)
  if (first > 0 && firstMs !== null && firstMs > startMs) {
    first -= 1
  }
  return smoothedEle.slice(first, last + 1)
}

function generateDistanceLaps(
  segmentPoints: ReadonlyArray<{ time: string; lat: number; lon: number }>,
  smoothedEle: ReadonlyArray<{ time: string; ele: number }>,
  powerWps: ReadonlyArray<{ time: string; power: number }>,
  hrWps: ReadonlyArray<{ time: string; hr: number }>,
  cadWps: ReadonlyArray<{ time: string; cad: number }>,
  velWps: ReadonlyArray<{ time: string; vel: number }>,
  measuredVelIndices: ReadonlySet<number> | null,
  distancePerLapKm: number,
): ParsedLap[] {
  const laps: ParsedLap[] = []
  let currentKm = 0
  let lapStart: { time: string; lat: number; lon: number } | null = null

  const buildLap = (
    startPt: { time: string; lat: number; lon: number },
    endPt: { time: string; lat: number; lon: number },
    distKm: number,
  ): ParsedLap => {
    const startMs = parseTimestampMs(startPt.time) ?? 0
    const endMs = parseTimestampMs(endPt.time) ?? startMs
    const elapsed = Math.max(0, (endMs - startMs) / 1000)
    const lapEle = sliceLapElevation(smoothedEle, startMs, endMs)
    const eleDelta = lapEle.length > 0 ? sumElevationDeltas(lapEle) : null
    const lapHr = sliceByTimeRange(hrWps, startMs, endMs)
    const lapCad = sliceByTimeRange(cadWps, startMs, endMs)
    const lapPower = sliceByTimeRange(powerWps, startMs, endMs)

    const hrStats = calculateAvgAndMax(lapHr, 'hr')
    const cadStats = calculateAvgAndMax(lapCad, 'cad')
    const pwStats = lapPower.length > 0 ? calculatePowerMetrics(lapPower) : null

    const measuredVels: number[] = []
    for (let i = 0; i < velWps.length; i += 1) {
      if (measuredVelIndices && !measuredVelIndices.has(i)) continue
      const t = parseTimestampMs(velWps[i]!.time)
      if (t !== null && t >= startMs && t <= endMs) {
        measuredVels.push(velWps[i]!.vel)
      }
    }
    const distMeters = distKm * 1000
    const avgSpeed = elapsed > 0 ? distMeters / elapsed : null
    const maxSpeed = measuredVels.length > 0 ? calculateRobustMax(measuredVels) : null

    return {
      start_time: formatUtcIso(startMs),
      start_position_lat: startPt.lat,
      start_position_long: startPt.lon,
      end_position_lat: endPt.lat,
      end_position_long: endPt.lon,
      total_elapsed_time: elapsed,
      total_timer_time: elapsed,
      total_distance: distMeters,
      total_calories: null,
      total_cycles: null,
      avg_heart_rate: hrStats.avg ? Math.round(hrStats.avg) : null,
      max_heart_rate: hrStats.max ? Math.round(hrStats.max) : null,
      avg_cadence: cadStats.avg ? Math.round(cadStats.avg) : null,
      max_cadence: cadStats.max ? Math.round(cadStats.max) : null,
      avg_power: pwStats ? Math.round(pwStats.avgPower) : null,
      max_power: pwStats ? Math.round(pwStats.maxPower) : null,
      normalized_power: pwStats ? Math.round(pwStats.normalizedPower) : null,
      total_ascent: eleDelta ? Math.round(eleDelta.gain) : null,
      total_descent: eleDelta ? Math.round(eleDelta.loss) : null,
      enhanced_avg_pace: avgSpeed && avgSpeed > 0 ? 1 / avgSpeed : null,
      enhanced_avg_speed: avgSpeed,
      enhanced_max_pace: maxSpeed && maxSpeed > 0 ? 1 / maxSpeed : null,
      enhanced_max_speed: maxSpeed,
      intensity: null,
    }
  }

  for (let i = 1; i < segmentPoints.length; i += 1) {
    const prev = segmentPoints[i - 1]!
    const cur = segmentPoints[i]!
    const segKm = geodesicDistanceMeters(prev.lat, prev.lon, cur.lat, cur.lon) / 1000
    currentKm += segKm
    if (!lapStart) lapStart = prev
    if (currentKm >= distancePerLapKm) {
      laps.push(buildLap(lapStart, cur, currentKm))
      lapStart = cur
      currentKm = 0
    }
  }
  if (lapStart && currentKm > 0 && segmentPoints.length > 0) {
    laps.push(buildLap(lapStart, segmentPoints[segmentPoints.length - 1]!, currentKm))
  }
  return laps
}

/** Derives the same map and power summaries for tracks and archived sensor streams. */
export function deriveStreamMetrics(streams: ActivityStreamsBundle) {
  const powerBests = streams.power?.length ? computePowerBests(streams.power) : {}
  const track = gpsTrack(streams.lat_lon ?? [])
  const explorerTiles = track.points.length > 0 ? tilesOfTrack(track.points) : []
  const routePreview =
    track.points.length >= 2 ? simplifyGpsTrack(track, ROUTE_PREVIEW_MAX_POINTS) : null
  return { powerBests, explorerTiles, routePreview }
}

/** Match a retained file and start instant when the archive lacks its local session index. */
export function fileSessionKey(key: string, start: string | number | null | undefined) {
  return key.split('#')[0] + ':' + parseTimestampMs(start)
}

function finalizePayload(
  activity: ParsedActivitySummary,
  laps: ParsedLap[],
  streams: ActivityStreamsBundle,
  rawHash: string,
  sessionIndex: number,
  fileExt: 'fit' | 'gpx' | 'tcx',
): ParsedActivityPayload {
  const dedupKey = sessionIndex === 0 ? `file:${rawHash}` : `file:${rawHash}#${sessionIndex}`
  return {
    activity,
    laps,
    streams,
    ...deriveStreamMetrics(streams),
    dedupKey,
    fileExt,
  }
}

function heartRateStream() {
  const readings: NonNullable<ActivityStreamsBundle['heart_rate']> = []
  let gap = false
  function pause() {
    gap = readings.length > 0
  }
  function record(time: string, hr: number | null) {
    if (hr === null) return pause()
    readings.push({ time, hr, ...(gap ? { segment_start: true } : {}) })
    gap = false
  }
  return { readings, pause, record }
}

/** Parses a GPX 1.0/1.1 XML file matching `backend/.../gpx_parser.py`. */
export async function parseGpxBytes(
  bytes: Uint8Array,
  options: ParseActivityOptions = {},
): Promise<ParsedActivityPayload[]> {
  let timezone = options.defaultTimezone || 'UTC'
  const distancePerLapKm = options.distancePerLapKm ?? DEFAULT_LAP_DISTANCE_KM
  const rawHash = await sha256Hex(bytes)

  let root: XmlNode
  try {
    root = parseXml(new TextDecoder('utf-8').decode(bytes))
  } catch (err) {
    throw new ActivityParseError('invalid_file', `Failed to parse GPX XML: ${String(err)}`)
  }
  if (root.localName !== 'gpx') {
    throw new ActivityParseError('invalid_file', 'Invalid GPX file: root element is not <gpx>')
  }

  const tracks = xmlChildren(root, 'trk')
  if (tracks.length === 0) {
    throw new ActivityParseError('no_activities_found', 'Invalid GPX file: no tracks found')
  }

  const allTimesMs: number[] = []
  for (const trk of tracks) {
    for (const seg of xmlChildren(trk, 'trkseg')) {
      for (const pt of xmlChildren(seg, 'trkpt')) {
        const ms = parseTimestampMs(xmlChild(pt, 'time')?.text)
        if (ms !== null) allTimesMs.push(ms)
      }
    }
  }
  const pauseThreshold = pauseThresholdSeconds(allTimesMs)

  let activityName =
    options.activityNameInput?.trim() ||
    xmlChild(root, 'metadata')
      ?.children.find((c) => c.localName === 'name')
      ?.text.trim() ||
    xmlChild(root, 'name')?.text.trim() ||
    DEFAULT_ACTIVITY_NAME
  let activityDescription = xmlChild(root, 'desc')?.text.trim() || null
  let rawType: string | null = null
  let calories: number | null = null

  const latLonWps: Array<{ time: string; lat: number; lon: number; segment_start?: boolean }> = []
  const latLonSegments: Array<Array<{ time: string; lat: number; lon: number }>> = []
  const eleWps: Array<{ time: string; ele: number }> = []
  const { readings: hrWps, pause: pauseHr, record: recordHr } = heartRateStream()
  const cadWps: Array<{ time: string; cad: number }> = []
  const powerWps: Array<{ time: string; power: number }> = []
  const tempWps: Array<{ time: string; temp: number }> = []
  const velWps: Array<{ time: string; vel: number }> = []
  const paceWps: Array<{ time: string; pace: number }> = []
  const measuredVelIndices = new Set<number>()

  let isPowerSet = false
  let isHrSet = false
  let isCadSet = false
  let movingTime = 0
  let firstTimeMs: number | null = null
  let maxTimeMs: number | null = null
  let prevGps: { lat: number; lon: number; timeMs: number } | null = null
  let prevTimeMs: number | null = null
  let segmentStartIdx = 0

  const resetSegment = () => {
    pauseHr()
    prevGps = null
    prevTimeMs = null
  }
  const closeSegment = () => {
    const segWps = latLonWps.slice(segmentStartIdx)
    if (segmentStartIdx > 0 && segWps.length > 0) {
      segWps[0]!.segment_start = true
    }
    if (segWps.length >= 2) {
      latLonSegments.push(segWps)
    }
    segmentStartIdx = latLonWps.length
  }

  for (const trk of tracks) {
    const trkName = xmlChild(trk, 'name')?.text.trim()
    if (trkName && !options.activityNameInput) activityName = trkName
    const trkDesc = xmlChild(trk, 'desc')?.text.trim()
    if (trkDesc) activityDescription = trkDesc
    const trkType = xmlChild(trk, 'type')?.text.trim()
    if (trkType) rawType = trkType

    const trkExt = xmlChild(trk, 'extensions')
    if (trkExt) {
      for (const el of xmlWalk(trkExt)) {
        if (el.localName === 'calories') {
          const val = safeInt(el.text)
          if (val !== null) calories = (calories ?? 0) + val
        }
      }
    }

    const segments = xmlChildren(trk, 'trkseg')
    if (segments.length === 0) {
      throw new ActivityParseError('invalid_file', 'Invalid GPX file: no segments found')
    }

    for (const seg of segments) {
      resetSegment()
      for (const pt of xmlChildren(seg, 'trkpt')) {
        const lat = safeFloat(xmlAttr(pt, 'lat'))
        const lon = safeFloat(xmlAttr(pt, 'lon'))
        const rawTime = xmlChild(pt, 'time')?.text ?? ''
        const timeMs = parseTimestampMs(rawTime)
        if (timeMs === null) continue

        if (prevTimeMs !== null) {
          const delta = (timeMs - prevTimeMs) / 1000
          if (delta > pauseThreshold) {
            closeSegment()
            resetSegment()
          } else if (delta > 0) {
            movingTime += delta
          }
        }

        if (firstTimeMs === null) {
          firstTimeMs = timeMs
          timezone = extractIsoOffsetTimezone(rawTime) ?? timezone
        }
        maxTimeMs = Math.max(maxTimeMs ?? timeMs, timeMs)
        const ele = sanitizeElevation(safeFloat(xmlChild(pt, 'ele')?.text))

        let hr: number | null = null
        let cad: number | null = null
        let power: number | null = null
        let temp: number | null = null
        const ext = xmlChild(pt, 'extensions')
        if (ext) {
          for (const el of xmlWalk(ext)) {
            const tag = el.localName
            if (tag === 'hr' || tag === 'heartrate' || tag === 'heart_rate') {
              hr = safeInt(el.text) ?? 0
            } else if (tag === 'cad' || tag === 'cadence') {
              cad = safeInt(el.text) ?? 0
            } else if (tag === 'power' || tag === 'powerinwatts') {
              power = safeInt(el.text)
            } else if (tag === 'atemp' || tag === 'temp' || tag === 'temperature') {
              temp = safeFloat(el.text)
            }
          }
        }

        if (hr !== null && hr !== 0) isHrSet = true
        if (cad !== null && cad !== 0) isCadSet = true
        if (power !== null && power !== 0) isPowerSet = true

        const timestamp = formatUtcSecond(timeMs)
        let instantSpeed = 0
        if (lat !== null && lon !== null && isValidGpsPoint(lat, lon)) {
          if (prevGps && timeMs > prevGps.timeMs) {
            instantSpeed = calculateInstantSpeed(
              prevGps.timeMs,
              timeMs,
              lat,
              lon,
              prevGps.lat,
              prevGps.lon,
            )
            measuredVelIndices.add(velWps.length)
          }
          if (!prevGps || timeMs > prevGps.timeMs) prevGps = { lat, lon, timeMs }
          latLonWps.push({ time: timestamp, lat, lon })
        }
        const instantPace = instantSpeed > 0 ? 1 / instantSpeed : 0
        if (ele !== null) eleWps.push({ time: timestamp, ele })
        recordHr(timestamp, hr)
        if (cad !== null) cadWps.push({ time: timestamp, cad })
        if (power !== null) powerWps.push({ time: timestamp, power })
        if (temp !== null) tempWps.push({ time: timestamp, temp })
        velWps.push({ time: timestamp, vel: instantSpeed })
        paceWps.push({ time: timestamp, pace: instantPace })

        if (prevTimeMs === null || timeMs > prevTimeMs) prevTimeMs = timeMs
      }
      closeSegment()
    }
  }

  if (firstTimeMs === null || maxTimeMs === null) {
    throw new ActivityParseError('invalid_file', 'Invalid GPX file: no valid timed trackpoints')
  }
  if (latLonSegments.length === 0 && latLonWps.length < 2) {
    throw new ActivityParseError('invalid_file', 'Invalid GPX file: fewer than two GPS points')
  }

  const distance = latLonSegments.reduce((sum, seg) => sum + computeDistanceFromWaypoints(seg), 0)
  const elapsed = Math.max(0, (maxTimeMs - firstTimeMs) / 1000)
  const effectiveTimer = movingTime > 0 ? movingTime : elapsed
  const activityType = defineActivityType(rawType ?? 'ride')

  const eleDelta =
    eleWps.length > 0 ? computeElevationGainAndLoss(eleWps) : { gain: null, loss: null }
  const pace = calculatePaceFromDuration(distance, effectiveTimer)
  const avgSpeed = effectiveTimer > 0 ? distance / effectiveTimer : 0
  const measuredSpeedValues = velWps
    .filter((_, idx) => measuredVelIndices.has(idx))
    .map((w) => w.vel)
  const maxSpeed = measuredSpeedValues.length > 0 ? calculateRobustMax(measuredSpeedValues) : 0

  const hrStats = hrWps.length > 0 ? calculateAvgAndMax(hrWps, 'hr') : { avg: 0, max: 0 }
  let cadOut = cadWps
  let avgCad: number | null = null
  let maxCad: number | null = null
  if (cadWps.length > 0) {
    const cadStats = calculateAvgAndMax(cadWps, 'cad')
    avgCad = cadStats.avg || null
    maxCad = cadStats.max || null
    if (isRunningCadenceType(activityType)) {
      avgCad = doubleRunningCadence(avgCad)
      maxCad = doubleRunningCadence(maxCad)
      cadOut = doubleCadenceWaypoints(cadWps)
    }
  }

  // Keep 0W coasting samples unless every single reading is 0 (no power meter present).
  const finalPowerWps = isPowerSet ? powerWps : []
  const pwStats = finalPowerWps.length > 0 ? calculatePowerMetrics(finalPowerWps) : null

  const smoothedEle = smoothElevationStream(eleWps)
  const laps: ParsedLap[] = []
  for (const seg of latLonSegments) {
    laps.push(
      ...generateDistanceLaps(
        seg,
        smoothedEle,
        finalPowerWps,
        hrWps,
        cadOut,
        velWps,
        measuredVelIndices,
        distancePerLapKm,
      ),
    )
  }

  const startIso = formatUtcIso(firstTimeMs)
  const endIso = formatUtcIso(maxTimeMs)

  const summary: ParsedActivitySummary = {
    name: activityName,
    description: activityDescription,
    activity_type: activityType,
    start_time: startIso,
    end_time: endIso,
    timezone,
    local_date: toLocalDateString(startIso, timezone),
    distance: Math.round(distance),
    total_elapsed_time: elapsed,
    total_timer_time: effectiveTimer,
    elevation_gain: eleDelta.gain !== null ? Math.round(eleDelta.gain) : null,
    elevation_loss: eleDelta.loss !== null ? Math.round(eleDelta.loss) : null,
    pace,
    average_speed: avgSpeed,
    max_speed: maxSpeed,
    average_hr: hrStats.avg ? Math.round(hrStats.avg) : null,
    max_hr: hrStats.max ? Math.round(hrStats.max) : null,
    average_power: pwStats ? Math.round(pwStats.avgPower) : null,
    max_power: pwStats ? Math.round(pwStats.maxPower) : null,
    normalized_power: pwStats ? Math.round(pwStats.normalizedPower) : null,
    average_cad: avgCad !== null ? Math.round(avgCad) : null,
    max_cad: maxCad !== null ? Math.round(maxCad) : null,
    calories,
    total_cycles: null,
    workout_feeling: null,
    workout_rpe: null,
    tracker_manufacturer: null,
    tracker_model: null,
  }

  const streams: ActivityStreamsBundle = {
    ...(latLonWps.length > 0 ? { lat_lon: latLonWps } : {}),
    ...(eleWps.length > 0 ? { elevation: eleWps } : {}),
    ...(isHrSet && hrWps.length > 0 ? { heart_rate: hrWps } : {}),
    ...(isCadSet && cadOut.length > 0 ? { cadence: cadOut } : {}),
    ...(finalPowerWps.length > 0 ? { power: finalPowerWps } : {}),
    ...(velWps.length > 0 ? { speed: velWps, pace: paceWps } : {}),
    ...(tempWps.length > 0 ? { temperature: tempWps } : {}),
  }

  return [finalizePayload(summary, laps, streams, rawHash, 0, 'gpx')]
}

/** Parses a Garmin TCX XML file matching `backend/.../tcx_parser.py`. */
export async function parseTcxBytes(
  bytes: Uint8Array,
  options: ParseActivityOptions = {},
): Promise<ParsedActivityPayload[]> {
  const defaultTz = options.defaultTimezone || 'UTC'
  const rawHash = await sha256Hex(bytes)

  let root: XmlNode
  try {
    root = parseXml(new TextDecoder('utf-8').decode(bytes))
  } catch (err) {
    throw new ActivityParseError('invalid_file', `Failed to parse TCX XML: ${String(err)}`)
  }
  if (root.localName !== 'trainingcenterdatabase') {
    throw new ActivityParseError('invalid_file', 'Invalid TCX file: wrong root element')
  }

  const activitiesNode = xmlChild(root, 'activities')
  const activityNodes = activitiesNode ? xmlChildren(activitiesNode, 'activity') : []
  if (activityNodes.length === 0) {
    throw new ActivityParseError('no_activities_found', 'No activities found in TCX file')
  }

  const results: ParsedActivityPayload[] = []

  for (let actIndex = 0; actIndex < activityNodes.length; actIndex += 1) {
    const actNode = activityNodes[actIndex]!
    const sportAttr = xmlAttr(actNode, 'Sport') ?? 'Biking'
    const activityType = defineActivityType(sportAttr)
    const notes = xmlChild(actNode, 'notes')?.text.trim() || null
    const activityName = options.activityNameInput?.trim() || notes || DEFAULT_ACTIVITY_NAME

    interface RawTp {
      timeMs: number
      lat: number | null
      lon: number | null
      ele: number | null
      hr: number | null
      cad: number | null
      runCad: number | null
      power: number | null
      speed: number | null
    }

    const rawTps: RawTp[] = []
    const activityId = xmlChild(actNode, 'id')?.text ?? ''
    let explicitZone =
      parseTimestampMs(activityId) === null ? null : extractIsoOffsetTimezone(activityId)
    const lapNodes = xmlChildren(actNode, 'lap')
    let lapDistTotal = 0
    let lapCaloriesTotal = 0
    let hasLapCalories = false
    let lapTimeTotal = 0

    const lapRawMeta: Array<{
      startMs: number
      endMs: number | null
      distance: number | null
      calories: number | null
      totalTime: number | null
      tps: RawTp[]
    }> = []

    for (const lapNode of lapNodes) {
      const lapStart = xmlAttr(lapNode, 'StartTime') ?? ''
      const lapStartMs = parseTimestampMs(lapStart)
      if (lapStartMs !== null) explicitZone ??= extractIsoOffsetTimezone(lapStart)
      const lapDist = safeFloat(xmlChild(lapNode, 'distancemeters')?.text)
      const lapTime = safeFloat(xmlChild(lapNode, 'totaltimeseconds')?.text)
      const lapCal = safeInt(xmlChild(lapNode, 'calories')?.text)
      if (lapDist !== null) lapDistTotal += lapDist
      if (lapTime !== null) lapTimeTotal += lapTime
      if (lapCal !== null) {
        lapCaloriesTotal += lapCal
        hasLapCalories = true
      }

      const lapTps: RawTp[] = []
      for (const trackNode of xmlChildren(lapNode, 'track')) {
        for (const tpNode of xmlChildren(trackNode, 'trackpoint')) {
          const rawTime = xmlChild(tpNode, 'time')?.text ?? ''
          const timeMs = parseTimestampMs(rawTime)
          if (timeMs === null) continue
          explicitZone ??= extractIsoOffsetTimezone(rawTime)
          const posNode = xmlChild(tpNode, 'position')
          const lat = posNode ? safeFloat(xmlChild(posNode, 'latitudedegrees')?.text) : null
          const lon = posNode ? safeFloat(xmlChild(posNode, 'longitudedegrees')?.text) : null
          const hasGps = isValidGpsPoint(lat, lon)
          const ele = sanitizeElevation(safeFloat(xmlChild(tpNode, 'altitudemeters')?.text))
          const hrNode = xmlChild(tpNode, 'heartratebpm')
          const hr = hrNode ? safeInt(xmlChild(hrNode, 'value')?.text ?? hrNode.text) : null
          const cad = safeInt(xmlChild(tpNode, 'cadence')?.text)
          let runCad: number | null = null
          let power: number | null = null
          let speed: number | null = null
          const ext = xmlChild(tpNode, 'extensions')
          if (ext) {
            for (const el of xmlWalk(ext)) {
              if (el.localName === 'watts') power = safeInt(el.text)
              else if (el.localName === 'runcadence') runCad = safeInt(el.text)
              else if (el.localName === 'speed') speed = safeFloat(el.text)
            }
          }
          const tp: RawTp = {
            timeMs,
            lat: hasGps ? lat : null,
            lon: hasGps ? lon : null,
            ele,
            hr,
            cad,
            runCad,
            power,
            speed,
          }
          lapTps.push(tp)
          rawTps.push(tp)
        }
      }

      const effectiveStart = lapStartMs ?? lapTps[0]?.timeMs ?? null
      if (effectiveStart !== null) {
        const endMs =
          lapTps.length > 0
            ? lapTps[lapTps.length - 1]!.timeMs
            : lapTime !== null
              ? effectiveStart + lapTime * 1000
              : null
        lapRawMeta.push({
          startMs: effectiveStart,
          endMs,
          distance: lapDist,
          calories: lapCal,
          totalTime: lapTime,
          tps: lapTps,
        })
      }
    }

    if (rawTps.length === 0 && lapRawMeta.length === 0) {
      continue
    }

    const timesMs = rawTps.map((tp) => tp.timeMs)
    const pauseThreshold = pauseThresholdSeconds(timesMs)
    const latLonWps: Array<{ time: string; lat: number; lon: number; segment_start?: boolean }> = []
    const latLonSegments: Array<Array<{ time: string; lat: number; lon: number }>> = []
    const eleWps: Array<{ time: string; ele: number }> = []
    const { readings: hrWps, pause: pauseHr, record: recordHr } = heartRateStream()
    const cadWps: Array<{ time: string; cad: number }> = []
    const powerWps: Array<{ time: string; power: number }> = []
    const velWps: Array<{ time: string; vel: number }> = []
    const paceWps: Array<{ time: string; pace: number }> = []

    const hasDirectCad = rawTps.some((tp) => tp.cad !== null)
    let movingTime = 0
    let lastTimeMs: number | null = null
    let prevLat: number | null = null
    let prevLon: number | null = null
    let prevPosTimeMs: number | null = null
    let segStartIdx = 0

    const flushSeg = () => {
      const seg = latLonWps.slice(segStartIdx)
      if (segStartIdx > 0 && seg.length > 0) seg[0]!.segment_start = true
      if (seg.length >= 2) latLonSegments.push(seg)
      segStartIdx = latLonWps.length
    }

    for (const tp of rawTps) {
      if (lastTimeMs !== null) {
        const delta = (tp.timeMs - lastTimeMs) / 1000
        if (delta > pauseThreshold) {
          flushSeg()
          pauseHr()
          lastTimeMs = null
          prevLat = null
          prevLon = null
          prevPosTimeMs = null
        } else if (delta > 0) {
          movingTime += delta
        }
      }
      const timestamp = formatUtcSecond(tp.timeMs)
      if (tp.ele !== null) eleWps.push({ time: timestamp, ele: tp.ele })
      recordHr(timestamp, tp.hr)
      const cadVal = hasDirectCad ? tp.cad : tp.runCad
      if (cadVal !== null) cadWps.push({ time: timestamp, cad: cadVal })
      if (tp.power !== null) powerWps.push({ time: timestamp, power: tp.power })

      let speed = tp.speed ?? 0
      if (tp.lat !== null && tp.lon !== null) {
        latLonWps.push({ time: timestamp, lat: tp.lat, lon: tp.lon })
        if (tp.speed === null) {
          speed = calculateInstantSpeed(prevPosTimeMs, tp.timeMs, tp.lat, tp.lon, prevLat, prevLon)
        }
      }
      velWps.push({ time: timestamp, vel: speed })
      paceWps.push({ time: timestamp, pace: speed > 0 ? 1 / speed : 0 })

      if (lastTimeMs === null || tp.timeMs > lastTimeMs) lastTimeMs = tp.timeMs
      if (
        tp.lat !== null &&
        tp.lon !== null &&
        (prevPosTimeMs === null || tp.timeMs > prevPosTimeMs)
      ) {
        prevLat = tp.lat
        prevLon = tp.lon
        prevPosTimeMs = tp.timeMs
      }
    }
    flushSeg()

    const firstMs = rawTps[0]?.timeMs ?? lapRawMeta[0]!.startMs
    const finalMs =
      rawTps.length > 0
        ? rawTps[rawTps.length - 1]!.timeMs
        : (lapRawMeta[lapRawMeta.length - 1]?.endMs ?? firstMs)
    const elapsed = Math.max((finalMs - firstMs) / 1000, lapTimeTotal)
    const effectiveTimer = movingTime > 0 ? movingTime : lapTimeTotal > 0 ? lapTimeTotal : elapsed

    const segDist = latLonSegments.reduce((s, seg) => s + computeDistanceFromWaypoints(seg), 0)
    const distance = lapDistTotal > 0 ? lapDistTotal : segDist
    const eleDelta =
      eleWps.length > 0 ? computeElevationGainAndLoss(eleWps) : { gain: null, loss: null }
    const smoothedEle = smoothElevationStream(eleWps)

    const hrStats = hrWps.length > 0 ? calculateAvgAndMax(hrWps, 'hr') : { avg: 0, max: 0 }
    let cadOut = cadWps
    let avgCad: number | null = null
    let maxCad: number | null = null
    if (cadWps.length > 0) {
      const cadStats = calculateAvgAndMax(cadWps, 'cad')
      avgCad = cadStats.avg || null
      maxCad = cadStats.max || null
      if (isRunningCadenceType(activityType)) {
        avgCad = doubleRunningCadence(avgCad)
        maxCad = doubleRunningCadence(maxCad)
        cadOut = doubleCadenceWaypoints(cadWps)
      }
    }

    const pwStats = powerWps.length > 0 ? calculatePowerMetrics(powerWps) : null
    const pace = calculatePaceFromDuration(distance, effectiveTimer)
    const avgSpeed = effectiveTimer > 0 && distance > 0 ? distance / effectiveTimer : null
    const maxSpeed = velWps.length > 0 ? calculateRobustMax(velWps.map((w) => w.vel)) : null

    const laps: ParsedLap[] = lapRawMeta.map((lm) => {
      const lapElapsed = lm.endMs !== null ? (lm.endMs - lm.startMs) / 1000 : (lm.totalTime ?? null)
      const lapMoving = computeMovingTimeFromTimes(lm.tps.map((tp) => tp.timeMs))
      const lapTimer = lapMoving > 0 ? lapMoving : lapElapsed
      const lapEle =
        smoothedEle.length > 0 && lm.endMs !== null
          ? sliceLapElevation(smoothedEle, lm.startMs, lm.endMs)
          : []
      const lapEleDelta = lapEle.length > 0 ? sumElevationDeltas(lapEle) : null
      const lapPwWps = lm.tps
        .filter((tp) => tp.power !== null)
        .map((tp) => ({ time: formatUtcSecond(tp.timeMs), power: tp.power! }))
      const lapPw = lapPwWps.length > 0 ? calculatePowerMetrics(lapPwWps) : null
      const lapHrWps = lm.tps
        .filter((tp) => tp.hr !== null)
        .map((tp) => ({ time: formatUtcSecond(tp.timeMs), hr: tp.hr! }))
      const lapHr = lapHrWps.length > 0 ? calculateAvgAndMax(lapHrWps, 'hr') : { avg: 0, max: 0 }
      const lapCadWps = lm.tps
        .filter((tp) => (hasDirectCad ? tp.cad : tp.runCad) !== null)
        .map((tp) => ({
          time: formatUtcSecond(tp.timeMs),
          cad: (hasDirectCad ? tp.cad : tp.runCad)!,
        }))
      const lapCad =
        lapCadWps.length > 0 ? calculateAvgAndMax(lapCadWps, 'cad') : { avg: 0, max: 0 }
      const lapAvgSpeed = lm.distance && lapTimer && lapTimer > 0 ? lm.distance / lapTimer : null
      let lapMaxSpeed: number | null = null
      for (const tp of lm.tps) {
        if (tp.speed !== null && tp.speed > 0 && (lapMaxSpeed === null || tp.speed > lapMaxSpeed)) {
          lapMaxSpeed = tp.speed
        }
      }
      const firstTp = lm.tps[0]
      const lastTp = lm.tps[lm.tps.length - 1]
      return {
        start_time: formatUtcIso(lm.startMs),
        start_position_lat: firstTp?.lat ?? null,
        start_position_long: firstTp?.lon ?? null,
        end_position_lat: lastTp?.lat ?? null,
        end_position_long: lastTp?.lon ?? null,
        total_elapsed_time: lapElapsed,
        total_timer_time: lapTimer,
        total_distance: lm.distance !== null ? Math.round(lm.distance) : null,
        total_calories: lm.calories,
        total_cycles: null,
        avg_heart_rate: lapHr.avg ? Math.round(lapHr.avg) : null,
        max_heart_rate: lapHr.max ? Math.round(lapHr.max) : null,
        avg_cadence: lapCad.avg
          ? isRunningCadenceType(activityType)
            ? doubleRunningCadence(lapCad.avg)
            : Math.round(lapCad.avg)
          : null,
        max_cadence: lapCad.max
          ? isRunningCadenceType(activityType)
            ? doubleRunningCadence(lapCad.max)
            : Math.round(lapCad.max)
          : null,
        avg_power: lapPw ? Math.round(lapPw.avgPower) : null,
        max_power: lapPw ? Math.round(lapPw.maxPower) : null,
        normalized_power: lapPw ? Math.round(lapPw.normalizedPower) : null,
        total_ascent: lapEleDelta ? Math.round(lapEleDelta.gain) : null,
        total_descent: lapEleDelta ? Math.round(lapEleDelta.loss) : null,
        enhanced_avg_pace: lapAvgSpeed && lapAvgSpeed > 0 ? 1 / lapAvgSpeed : null,
        enhanced_avg_speed: lapAvgSpeed,
        enhanced_max_pace: lapMaxSpeed && lapMaxSpeed > 0 ? 1 / lapMaxSpeed : null,
        enhanced_max_speed: lapMaxSpeed,
        intensity: null,
      }
    })

    const timezone = explicitZone ?? defaultTz
    const startIso = formatUtcIso(firstMs)
    const endIso = formatUtcIso(finalMs)
    const summary: ParsedActivitySummary = {
      name: activityName,
      description: null,
      activity_type: activityType,
      start_time: startIso,
      end_time: endIso,
      timezone,
      local_date: toLocalDateString(startIso, timezone),
      distance: Math.round(distance),
      total_elapsed_time: elapsed,
      total_timer_time: effectiveTimer,
      elevation_gain: eleDelta.gain !== null ? Math.round(eleDelta.gain) : null,
      elevation_loss: eleDelta.loss !== null ? Math.round(eleDelta.loss) : null,
      pace,
      average_speed: avgSpeed,
      max_speed: maxSpeed,
      average_hr: hrStats.avg ? Math.round(hrStats.avg) : null,
      max_hr: hrStats.max ? Math.round(hrStats.max) : null,
      average_power: pwStats ? Math.round(pwStats.avgPower) : null,
      max_power: pwStats ? Math.round(pwStats.maxPower) : null,
      normalized_power: pwStats ? Math.round(pwStats.normalizedPower) : null,
      average_cad: avgCad !== null ? Math.round(avgCad) : null,
      max_cad: maxCad !== null ? Math.round(maxCad) : null,
      calories: hasLapCalories ? lapCaloriesTotal : null,
      total_cycles: null,
      workout_feeling: null,
      workout_rpe: null,
      tracker_manufacturer: null,
      tracker_model: null,
    }

    const streams: ActivityStreamsBundle = {
      ...(latLonWps.length > 0 ? { lat_lon: latLonWps } : {}),
      ...(eleWps.length > 0 ? { elevation: eleWps } : {}),
      ...(hrWps.length > 0 ? { heart_rate: hrWps } : {}),
      ...(cadOut.length > 0 ? { cadence: cadOut } : {}),
      ...(powerWps.length > 0 ? { power: powerWps } : {}),
      ...(velWps.length > 0 ? { speed: velWps, pace: paceWps } : {}),
    }

    results.push(finalizePayload(summary, laps, streams, rawHash, actIndex, 'tcx'))
  }

  if (results.length === 0) {
    throw new ActivityParseError('no_activities_found', 'No valid activities found in TCX file')
  }
  return results
}

function resolveFitActivityType(
  sportRaw: number | string | null,
  subSportRaw: number | string | null,
): ActivityType {
  const sport =
    typeof sportRaw === 'number'
      ? (FIT_SPORTS[sportRaw] ?? String(sportRaw))
      : (sportRaw ?? 'workout')
  const subSport =
    typeof subSportRaw === 'number'
      ? (FIT_SUB_SPORTS[subSportRaw] ?? String(subSportRaw))
      : subSportRaw

  if (subSport && subSport !== 'generic') {
    if (sport === 'cycling' && subSport === 'virtual_activity') return 'virtual_ride'
    if (sport === 'cycling' && subSport === 'commuting') return 'commuting_ride'
    if (sport === 'cycling' && subSport === 'mixed_surface') return 'mixed_surface_ride'
    if ((sport === 'generic' && subSport === 'breathing') || sportRaw === 62) return 'hiit'
    if (sportRaw === 64 && subSportRaw === 85) return 'padel'
    const mappedSub = defineActivityType(subSport)
    if (mappedSub !== 'workout') return mappedSub
  }
  return defineActivityType(sport)
}

function resolveFitTrackerIdentity(
  manufacturerRaw: number | string | null,
  productRaw: number | string | null,
  deviceProductName: string | null,
): { manufacturer: string | null; model: string | null } {
  const manufacturerStr =
    typeof manufacturerRaw === 'number'
      ? (FIT_MANUFACTURERS[manufacturerRaw] ?? String(manufacturerRaw))
      : manufacturerRaw
  const modelStr = productRaw !== null ? String(productRaw) : null
  const isDev =
    manufacturerRaw === 255 ||
    (typeof manufacturerStr === 'string' &&
      (manufacturerStr.toLowerCase() === 'development' || manufacturerStr === '255'))
  const isZeroProduct = productRaw === 0 || productRaw === '0'
  const cleaned = deviceProductName?.trim() ?? ''
  if (isDev && isZeroProduct && cleaned) {
    if (cleaned.toLowerCase().startsWith('velorealm')) {
      return { manufacturer: 'VeloRealm', model: cleaned }
    }
    return { manufacturer: cleaned, model: cleaned }
  }
  return { manufacturer: manufacturerStr, model: modelStr }
}

/** Parses a Garmin FIT binary file matching `backend/.../fit_parser.py` & `fit_frames.py`. */
export async function parseFitBytes(
  bytes: Uint8Array,
  options: ParseActivityOptions = {},
): Promise<ParsedActivityPayload[]> {
  const defaultTz = options.defaultTimezone || 'UTC'
  const rawHash = await sha256Hex(bytes)

  let messages
  try {
    messages = decodeFitMessages(bytes)
  } catch (err) {
    throw new ActivityParseError('invalid_file', `Failed to decode FIT file: ${String(err)}`)
  }

  let fileIdManufacturer: number | string | null = null
  let fileIdProduct: number | string | null = null
  let deviceProductName: string | null = null
  // 0 = unset, 1 = dev/unattributed peripheral, 2 = omitted device_index, 3 = explicit creator (0 / 'creator').
  let deviceProductNamePriority = 0
  let workoutName: string | null = options.activityNameInput?.trim() || null
  let deviceTimeOffsetSec: number | null = null
  let activityTimeOffsetSec: number | null = null

  const sessions: Array<{
    activityType: ActivityType
    startMs: number
    endMs: number
    elapsed: number
    timer: number
    distance: number | null
    calories: number | null
    avgHr: number | null
    maxHr: number | null
    avgCad: number | null
    maxCad: number | null
    avgFracCad: number | null
    maxFracCad: number | null
    avgPower: number | null
    maxPower: number | null
    np: number | null
    eleGain: number | null
    eleLoss: number | null
    avgSpeed: number | null
    maxSpeed: number | null
    workoutFeel: number | null
    workoutRpe: number | null
    totalCycles: number | null
  }> = []

  const allLaps: Array<
    ParsedLap & { _startMs: number | null; _avgFracCad: number; _maxFracCad: number }
  > = []
  const latLonWps: Array<{ time: string; lat: number; lon: number; segment_start?: boolean }> = []
  const eleWps: Array<{ time: string; ele: number }> = []
  const { readings: hrWps, pause: pauseHr, record: recordHr } = heartRateStream()
  const cadWps: Array<{ time: string; cad: number }> = []
  const powerWps: Array<{ time: string; power: number }> = []
  const velWps: Array<{ time: string; vel: number }> = []
  const paceWps: Array<{ time: string; pace: number }> = []
  const tempWps: Array<{ time: string; temp: number }> = []

  let prevLat: number | null = null
  let prevLon: number | null = null
  let prevTimeMs: number | null = null
  let segmentStart = false

  for (const msg of messages) {
    const f = msg.fields
    if (msg.globalMsgNum === FIT_MSG.FILE_ID) {
      fileIdManufacturer = (f.manufacturer ?? null) as number | string | null
      fileIdProduct = (f.product ?? null) as number | string | null
      if (
        deviceProductNamePriority === 0 &&
        typeof f.product_name === 'string' &&
        f.product_name.trim()
      ) {
        deviceProductName = f.product_name.trim()
      }
    } else if (msg.globalMsgNum === FIT_MSG.DEVICE_SETTINGS) {
      const rawOffset = numField(f, 'time_offset')
      if (rawOffset !== null) {
        const signed = rawOffset > 0x7fffffff ? rawOffset - 0x100000000 : rawOffset
        if (signed >= -12 * 3600 && signed <= 14 * 3600) {
          deviceTimeOffsetSec = signed
        }
      }
    } else if (msg.globalMsgNum === FIT_MSG.ACTIVITY) {
      const tsMs = numField(f, 'timestamp')
      const localTsRaw = numField(f, 'local_timestamp')
      if (tsMs !== null && localTsRaw !== null) {
        const localMs = (localTsRaw + FIT_EPOCH_UNIX_SECONDS) * 1000
        const offsetSec = Math.round((localMs - tsMs) / 1000)
        if (offsetSec >= -12 * 3600 && offsetSec <= 14 * 3600) {
          activityTimeOffsetSec = offsetSec
        }
      }
    } else if (msg.globalMsgNum === FIT_MSG.DEVICE_INFO) {
      const productName = typeof f.product_name === 'string' ? f.product_name.trim() : ''
      if (productName) {
        const idx = f.device_index
        const mfg = f.manufacturer
        const isDevMfg =
          mfg === undefined ||
          mfg === 255 ||
          (typeof mfg === 'string' && (mfg.toLowerCase() === 'development' || mfg === '255'))
        let priority = 0
        if (idx === 0 || idx === 'creator') {
          priority = 3
        } else if (idx === undefined) {
          priority = 2
        } else if (isDevMfg) {
          priority = 1
        }
        if (priority > deviceProductNamePriority) {
          deviceProductName = productName
          deviceProductNamePriority = priority
        }
      }
    } else if (msg.globalMsgNum === FIT_MSG.WORKOUT) {
      const name = strField(f, 'wkt_name')?.trim()
      if (name && !workoutName) workoutName = name
    } else if (msg.globalMsgNum === FIT_MSG.EVENT) {
      // Timer stop, stop_all, stop_disable and stop_disable_all end the current GPS segment.
      const eventType = numField(f, 'event_type')
      if (f.event === 0 && eventType !== null && [1, 4, 8, 9].includes(eventType)) {
        prevLat = null
        prevLon = null
        prevTimeMs = null
        segmentStart = latLonWps.length > 0
        pauseHr()
      }
    } else if (msg.globalMsgNum === FIT_MSG.RECORD) {
      const timeMs = numField(f, 'timestamp')
      if (timeMs === null) continue
      const timestamp = formatUtcSecond(timeMs)
      const lat = numField(f, 'position_lat')
      const lon = numField(f, 'position_long')
      const ele = sanitizeElevation(numField(f, 'enhanced_altitude') ?? numField(f, 'altitude'))
      const hr = numField(f, 'heart_rate')
      const cadBase = numField(f, 'cadence')
      const fracCad = numField(f, 'fractional_cadence') ?? 0
      const cad = cadBase !== null ? cadBase + fracCad : null
      const power = numField(f, 'power')
      const temp = numField(f, 'temperature')
      let speed = numField(f, 'enhanced_speed') ?? numField(f, 'speed')

      if (lat !== null && lon !== null && isValidGpsPoint(lat, lon)) {
        latLonWps.push({
          time: timestamp,
          lat,
          lon,
          ...(segmentStart ? { segment_start: true } : {}),
        })
        segmentStart = false
        if (speed === null) {
          speed = calculateInstantSpeed(prevTimeMs, timeMs, lat, lon, prevLat, prevLon)
        }
        prevLat = lat
        prevLon = lon
        prevTimeMs = timeMs
      }
      if (ele !== null) eleWps.push({ time: timestamp, ele })
      recordHr(timestamp, hr === null ? null : Math.round(hr))
      if (cad !== null) cadWps.push({ time: timestamp, cad })
      if (power !== null) powerWps.push({ time: timestamp, power: Math.round(power) })
      if (temp !== null) tempWps.push({ time: timestamp, temp })
      if (speed !== null) {
        velWps.push({ time: timestamp, vel: speed })
        if (speed > 0) {
          paceWps.push({ time: timestamp, pace: 1 / speed })
        }
      }
    } else if (msg.globalMsgNum === FIT_MSG.LAP) {
      const startMs = numField(f, 'start_time') ?? numField(f, 'timestamp')
      const avgSpeed = numField(f, 'enhanced_avg_speed') ?? numField(f, 'avg_speed')
      const maxSpeed = numField(f, 'enhanced_max_speed') ?? numField(f, 'max_speed')
      const intensityNum = numField(f, 'intensity')
      allLaps.push({
        _startMs: startMs,
        _avgFracCad: numField(f, 'avg_fractional_cadence') ?? 0,
        _maxFracCad: numField(f, 'max_fractional_cadence') ?? 0,
        start_time: startMs !== null ? formatUtcIso(startMs) : null,
        start_position_lat: numField(f, 'start_position_lat'),
        start_position_long: numField(f, 'start_position_long'),
        end_position_lat: numField(f, 'end_position_lat'),
        end_position_long: numField(f, 'end_position_long'),
        total_elapsed_time: numField(f, 'total_elapsed_time'),
        total_timer_time: numField(f, 'total_timer_time'),
        total_distance: numField(f, 'total_distance'),
        total_calories: numField(f, 'total_calories'),
        total_cycles: numField(f, 'total_cycles'),
        avg_heart_rate: numField(f, 'avg_heart_rate'),
        max_heart_rate: numField(f, 'max_heart_rate'),
        avg_cadence: numField(f, 'avg_cadence'),
        max_cadence: numField(f, 'max_cadence'),
        avg_power: numField(f, 'avg_power'),
        max_power: numField(f, 'max_power'),
        normalized_power: numField(f, 'normalized_power'),
        total_ascent: numField(f, 'total_ascent'),
        total_descent: numField(f, 'total_descent'),
        enhanced_avg_speed: avgSpeed,
        enhanced_avg_pace: avgSpeed && avgSpeed > 0 ? 1 / avgSpeed : null,
        enhanced_max_speed: maxSpeed,
        enhanced_max_pace: maxSpeed && maxSpeed > 0 ? 1 / maxSpeed : null,
        intensity: intensityNum !== null ? (FIT_INTENSITY[intensityNum] ?? null) : null,
      })
    } else if (msg.globalMsgNum === FIT_MSG.SESSION) {
      // Reset record cursor so multi-session FIT files never compute instant speed across sessions.
      prevLat = null
      prevLon = null
      prevTimeMs = null
      segmentStart = false
      const startMs = numField(f, 'start_time') ?? numField(f, 'timestamp')
      if (startMs === null) continue
      const elapsed = numField(f, 'total_elapsed_time') ?? 0
      const timer = numField(f, 'total_timer_time') ?? elapsed
      const endMs = startMs + elapsed * 1000
      const rpeRaw = numField(f, 'workout_rpe')
      sessions.push({
        activityType: resolveFitActivityType(
          (f.sport ?? null) as number | string | null,
          (f.sub_sport ?? null) as number | string | null,
        ),
        startMs,
        endMs,
        elapsed,
        timer,
        distance: numField(f, 'total_distance'),
        calories: numField(f, 'total_calories'),
        avgHr: numField(f, 'avg_heart_rate'),
        maxHr: numField(f, 'max_heart_rate'),
        avgCad: numField(f, 'avg_cadence'),
        maxCad: numField(f, 'max_cadence'),
        avgFracCad: numField(f, 'avg_fractional_cadence'),
        maxFracCad: numField(f, 'max_fractional_cadence'),
        avgPower: numField(f, 'avg_power'),
        maxPower: numField(f, 'max_power'),
        np: numField(f, 'normalized_power'),
        eleGain: numField(f, 'total_ascent'),
        eleLoss: numField(f, 'total_descent'),
        avgSpeed: numField(f, 'enhanced_avg_speed') ?? numField(f, 'avg_speed'),
        maxSpeed: numField(f, 'enhanced_max_speed') ?? numField(f, 'max_speed'),
        workoutFeel: numField(f, 'workout_feel'),
        workoutRpe: rpeRaw && rpeRaw > 0 ? Math.round(rpeRaw) : null,
        totalCycles: numField(f, 'total_cycles'),
      })
    }
  }

  // Synthesize a single session if a FIT file carried records without a session frame.
  if (sessions.length === 0) {
    const firstTimeStr =
      latLonWps[0]?.time ?? hrWps[0]?.time ?? powerWps[0]?.time ?? eleWps[0]?.time
    const lastTimeStr =
      latLonWps[latLonWps.length - 1]?.time ??
      hrWps[hrWps.length - 1]?.time ??
      powerWps[powerWps.length - 1]?.time ??
      eleWps[eleWps.length - 1]?.time
    const startMs = parseTimestampMs(firstTimeStr)
    const endMs = parseTimestampMs(lastTimeStr)
    if (startMs === null || endMs === null) {
      throw new ActivityParseError(
        'no_activities_found',
        'No sessions or records found in FIT file',
      )
    }
    const elapsed = Math.max(0, (endMs - startMs) / 1000)
    sessions.push({
      activityType: 'ride',
      startMs,
      endMs,
      elapsed,
      timer: elapsed,
      distance: null,
      calories: null,
      avgHr: null,
      maxHr: null,
      avgCad: null,
      maxCad: null,
      avgFracCad: null,
      maxFracCad: null,
      avgPower: null,
      maxPower: null,
      np: null,
      eleGain: null,
      eleLoss: null,
      avgSpeed: null,
      maxSpeed: null,
      workoutFeel: null,
      workoutRpe: null,
      totalCycles: null,
    })
  }

  const { manufacturer, model } = resolveFitTrackerIdentity(
    fileIdManufacturer,
    fileIdProduct,
    deviceProductName,
  )

  const payloads: ParsedActivityPayload[] = []

  for (let i = 0; i < sessions.length; i += 1) {
    const s = sessions[i]!
    const isMulti = sessions.length > 1
    const sessLatLon = isMulti ? sliceByTimeRange(latLonWps, s.startMs, s.endMs) : latLonWps
    const sessEle = isMulti ? sliceByTimeRange(eleWps, s.startMs, s.endMs) : eleWps
    const sessHr = isMulti ? sliceByTimeRange(hrWps, s.startMs, s.endMs) : hrWps
    let sessCad = isMulti ? sliceByTimeRange(cadWps, s.startMs, s.endMs) : cadWps
    const sessPower = isMulti ? sliceByTimeRange(powerWps, s.startMs, s.endMs) : powerWps
    const sessVel = isMulti ? sliceByTimeRange(velWps, s.startMs, s.endMs) : velWps
    const sessPace = isMulti ? sliceByTimeRange(paceWps, s.startMs, s.endMs) : paceWps
    const sessTemp = isMulti ? sliceByTimeRange(tempWps, s.startMs, s.endMs) : tempWps

    let resolvedDistance = s.distance
    if (!resolvedDistance && sessLatLon.length >= 2) {
      resolvedDistance = computeDistanceFromWaypoints(sessLatLon)
    }
    if (!resolvedDistance && s.avgSpeed && s.timer) {
      resolvedDistance = s.avgSpeed * s.timer
    }
    const distanceM = resolvedDistance ?? 0
    const pace = calculatePaceFromDuration(distanceM, s.timer)

    let avgPower = s.avgPower
    let maxPower = s.maxPower
    let npPower = s.np
    if (sessPower.length > 0 && (avgPower === null || maxPower === null || npPower === null)) {
      const computed = calculatePowerMetrics(sessPower)
      avgPower ??= computed.avgPower
      maxPower ??= computed.maxPower
      npPower ??= computed.normalizedPower
    }

    // Recompute HR excluding 0 bpm sensor dropouts (mirrors fit_parser.py lines 423-436).
    let avgHr = s.avgHr
    let maxHr = s.maxHr
    if (sessHr.length > 0) {
      const hrStats = calculateAvgAndMax(sessHr, 'hr')
      if (hrStats.avg) avgHr = Math.round(hrStats.avg)
      if (hrStats.max) maxHr = Math.round(hrStats.max)
    }

    let avgSpeed = s.avgSpeed
    let maxSpeed = s.maxSpeed
    if (avgSpeed === null && pace > 0) avgSpeed = 1 / pace
    if ((avgSpeed === null || maxSpeed === null) && sessVel.length > 0) {
      const velAvg = calculateAvgAndMax(sessVel, 'vel').avg
      const velMax = calculateRobustMax(sessVel.map((w) => w.vel))
      if (avgSpeed === null && velAvg) avgSpeed = velAvg
      if (maxSpeed === null && velMax) maxSpeed = velMax
    }

    let avgCad = s.avgCad
    let maxCad = s.maxCad
    if ((!avgCad || !maxCad) && sessCad.length > 0) {
      const cadStats = calculateAvgAndMax(sessCad, 'cad')
      if (!avgCad && cadStats.avg) avgCad = cadStats.avg
      if (!maxCad && cadStats.max) maxCad = cadStats.max
    }
    const doubleCad = isRunningCadenceType(s.activityType)
    if (doubleCad) {
      avgCad = doubleRunningCadence(avgCad, s.avgFracCad ?? 0)
      maxCad = doubleRunningCadence(maxCad, s.maxFracCad ?? 0)
      sessCad = doubleCadenceWaypoints(sessCad)
    } else {
      avgCad = avgCad !== null ? Math.round(avgCad) : null
      maxCad = maxCad !== null ? Math.round(maxCad) : null
    }

    let eleGain = s.eleGain
    let eleLoss = s.eleLoss
    if ((eleGain === null || eleLoss === null) && sessEle.length > 0) {
      const computedEle = computeElevationGainAndLoss(sessEle)
      if (eleGain === null && computedEle.gain !== null) eleGain = Math.round(computedEle.gain)
      if (eleLoss === null && computedEle.loss !== null) eleLoss = Math.round(computedEle.loss)
    }

    const smoothedEle = sessEle.length > 0 ? smoothElevationStream(sessEle) : []
    const sessLaps: ParsedLap[] = allLaps
      .filter(
        (lap) =>
          !isMulti ||
          (lap._startMs !== null && lap._startMs >= s.startMs && lap._startMs <= s.endMs),
      )
      .map((lap) => {
        let ascent = lap.total_ascent
        let descent = lap.total_descent
        if (
          (ascent === null || descent === null) &&
          smoothedEle.length > 0 &&
          lap._startMs !== null &&
          lap.total_elapsed_time !== null
        ) {
          const lapEle = sliceLapElevation(
            smoothedEle,
            lap._startMs,
            lap._startMs + lap.total_elapsed_time * 1000,
          )
          if (lapEle.length > 0) {
            const delta = sumElevationDeltas(lapEle)
            if (ascent === null) ascent = Math.round(delta.gain)
            if (descent === null) descent = Math.round(delta.loss)
          }
        }
        return {
          start_time: lap.start_time,
          start_position_lat: lap.start_position_lat,
          start_position_long: lap.start_position_long,
          end_position_lat: lap.end_position_lat,
          end_position_long: lap.end_position_long,
          total_elapsed_time: lap.total_elapsed_time,
          total_timer_time: lap.total_timer_time,
          total_distance: lap.total_distance,
          total_calories: lap.total_calories,
          total_cycles: lap.total_cycles,
          avg_heart_rate: lap.avg_heart_rate !== null ? Math.round(lap.avg_heart_rate) : null,
          max_heart_rate: lap.max_heart_rate !== null ? Math.round(lap.max_heart_rate) : null,
          avg_cadence: doubleCad
            ? doubleRunningCadence(lap.avg_cadence, lap._avgFracCad)
            : lap.avg_cadence !== null
              ? Math.round(lap.avg_cadence)
              : null,
          max_cadence: doubleCad
            ? doubleRunningCadence(lap.max_cadence, lap._maxFracCad)
            : lap.max_cadence !== null
              ? Math.round(lap.max_cadence)
              : null,
          avg_power: lap.avg_power !== null ? Math.round(lap.avg_power) : null,
          max_power: lap.max_power !== null ? Math.round(lap.max_power) : null,
          normalized_power: lap.normalized_power !== null ? Math.round(lap.normalized_power) : null,
          total_ascent: ascent !== null ? Math.round(ascent) : null,
          total_descent: descent !== null ? Math.round(descent) : null,
          enhanced_avg_pace: lap.enhanced_avg_pace,
          enhanced_avg_speed: lap.enhanced_avg_speed,
          enhanced_max_pace: lap.enhanced_max_pace,
          enhanced_max_speed: lap.enhanced_max_speed,
          intensity: lap.intensity,
        }
      })

    const fitOffsetSec =
      activityTimeOffsetSec !== null
        ? activityTimeOffsetSec
        : deviceTimeOffsetSec !== null && deviceTimeOffsetSec !== 0
          ? deviceTimeOffsetSec
          : null
    const fitDerivedTz = fitOffsetSec !== null ? offsetSecondsToTimezone(fitOffsetSec) : null
    const tz = VIRTUAL_ACTIVITY_TYPES.has(s.activityType)
      ? (fitDerivedTz ?? defaultTz)
      : (fitDerivedTz ?? defaultTz)
    const startIso = formatUtcIso(s.startMs)
    const endIso = formatUtcIso(s.endMs)

    const summary: ParsedActivitySummary = {
      name: workoutName || DEFAULT_ACTIVITY_NAME,
      description: null,
      activity_type: s.activityType,
      start_time: startIso,
      end_time: endIso,
      timezone: tz,
      local_date: toLocalDateString(startIso, tz),
      distance: Math.round(distanceM),
      total_elapsed_time: s.elapsed,
      total_timer_time: s.timer,
      elevation_gain: eleGain !== null ? Math.round(eleGain) : null,
      elevation_loss: eleLoss !== null ? Math.round(eleLoss) : null,
      pace,
      average_speed: avgSpeed,
      max_speed: maxSpeed,
      average_hr: avgHr !== null ? Math.round(avgHr) : null,
      max_hr: maxHr !== null ? Math.round(maxHr) : null,
      average_power: avgPower ? Math.round(avgPower) : null,
      max_power: maxPower ? Math.round(maxPower) : null,
      normalized_power: npPower ? Math.round(npPower) : null,
      average_cad: avgCad,
      max_cad: maxCad,
      calories: s.calories !== null ? Math.round(s.calories) : null,
      total_cycles: s.totalCycles !== null ? Math.round(s.totalCycles) : null,
      workout_feeling: s.workoutFeel !== null ? Math.round(s.workoutFeel) : null,
      workout_rpe: s.workoutRpe,
      tracker_manufacturer: manufacturer,
      tracker_model: model,
    }

    const streams: ActivityStreamsBundle = {
      ...(sessLatLon.length > 0 ? { lat_lon: sessLatLon } : {}),
      ...(sessEle.length > 0 ? { elevation: sessEle } : {}),
      ...(sessHr.length > 0 ? { heart_rate: sessHr } : {}),
      ...(sessCad.length > 0 ? { cadence: sessCad } : {}),
      ...(sessPower.length > 0 ? { power: sessPower } : {}),
      ...(sessVel.length > 0 ? { speed: sessVel, pace: sessPace } : {}),
      ...(sessTemp.length > 0 ? { temperature: sessTemp } : {}),
    }

    payloads.push(finalizePayload(summary, sessLaps, streams, rawHash, i, 'fit'))
  }

  return payloads
}

/** Detects format by magic bytes first, then filename extension, decompressing `.gz` transparently. */
export async function parseActivityFileBytes(
  rawBytes: Uint8Array,
  filename: string,
  options: ParseActivityOptions = {},
): Promise<{
  payloads: ParsedActivityPayload[]
  decompressedBytes: Uint8Array
  fileExt: 'fit' | 'gpx' | 'tcx'
}> {
  if (rawBytes.byteLength === 0) {
    throw new ActivityParseError('invalid_file', 'Activity file is empty')
  }

  let bytes = rawBytes
  if (isGzipBytes(rawBytes) || filename.toLowerCase().endsWith('.gz')) {
    try {
      bytes = await gzipDecompress(rawBytes)
    } catch (err) {
      throw new ActivityParseError('invalid_file', `Failed to decompress gzip file: ${String(err)}`)
    }
  }

  const lower = filename.toLowerCase().replace(/\.gz$/, '')

  if (isFitBytes(bytes)) {
    const payloads = await parseFitBytes(bytes, options)
    return { payloads, decompressedBytes: bytes, fileExt: 'fit' }
  }

  const prefix = new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(512, bytes.length)))
  const trimmed = prefix.replace(/^\uFEFF/, '').trimStart()

  if (trimmed.startsWith('<')) {
    const isTcx = /<TrainingCenterDatabase\b/i.test(trimmed) || lower.endsWith('.tcx')
    const isGpx = /<gpx\b/i.test(trimmed) || lower.endsWith('.gpx')
    if (isTcx) {
      const payloads = await parseTcxBytes(bytes, options)
      return { payloads, decompressedBytes: bytes, fileExt: 'tcx' }
    }
    if (isGpx) {
      const payloads = await parseGpxBytes(bytes, options)
      return { payloads, decompressedBytes: bytes, fileExt: 'gpx' }
    }
  }

  throw new ActivityParseError(
    'unsupported_format',
    `Unsupported activity file format: ${filename}`,
  )
}
