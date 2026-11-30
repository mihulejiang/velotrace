import type { Activity } from '@/features/activities/types'
import type { MetricVisibility } from '@/features/activities/utils/metrics'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { formatHmsDuration } from '@/features/activities/utils/format'

import {
  formatFilmDistance,
  formatFilmElevation,
  formatFilmSpeed,
  type FilmChannel,
  type FilmHudContent,
  type FilmSummaryItem,
} from './filmHud'

type Formatting = Pick<FilmHudContent, 'units' | 'unit' | 'label'>

/** Dashboard channels this ride has data for, in display order. */
export function filmChannels(points: readonly AlignedTrackPoint[]): FilmChannel[] {
  const has = (pick: (p: AlignedTrackPoint) => number | null) =>
    points.some((p) => pick(p) !== null)
  const channels: FilmChannel[] = ['distance']
  if (has((p) => p.elevationM)) channels.push('elevation', 'grade')
  if (has((p) => p.hr)) channels.push('hr')
  if (has((p) => p.power)) channels.push('power')
  if (has((p) => p.cadence)) channels.push('cadence')
  return channels
}

/** Elevation profile reduced to at most `max` samples, or `null` without elevation. */
export function downsampleProfile(
  points: readonly AlignedTrackPoint[],
  max = 240,
): { d: number[]; e: number[] } | null {
  const step = Math.max(1, Math.ceil(points.length / max))
  const d: number[] = []
  const e: number[] = []
  points.forEach((p, i) => {
    if ((i % step === 0 || i === points.length - 1) && p.elevationM !== null) {
      d.push(p.distanceM)
      e.push(p.elevationM)
    }
  })
  return d.length >= 2 ? { d, e } : null
}

/**
 * Epoch ms of the ride's start. Stream and activity times without a zone suffix are UTC.
 *
 * @param startTime - The activity's start time.
 * @returns Epoch ms, or `null` when unknown.
 */
export function rideStartMs(startTime: string | null): number | null {
  if (!startTime) return null
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(startTime) ? startTime : `${startTime}Z`)
  return Number.isFinite(ms) ? ms : null
}

/** The ride's start date (`YYYY-MM-DD`) in its own time zone, for file names; `ride` when unknown. */
export function rideLocalDay(startTime: string | null, timezone: string | null): string {
  const ms = rideStartMs(startTime)
  if (ms === null) return 'ride'
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone ?? undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(0, 10)
  }
}

/**
 * The outro's summary grid: distance, moving time, climbing, average and top speed, and average
 * power or heart rate, each only when the activity has it and the viewer may see it.
 */
export function buildFilmSummary(
  activity: Pick<
    Activity,
    | 'distance'
    | 'totalTimerTime'
    | 'elevationGain'
    | 'averageSpeed'
    | 'maxSpeed'
    | 'averagePower'
    | 'averageHr'
  >,
  visibility: MetricVisibility,
  fmt: Formatting,
): FilmSummaryItem[] {
  const items: FilmSummaryItem[] = []
  const dist = formatFilmDistance(activity.distance, fmt, 1)
  items.push({ label: fmt.label('summary.distance'), ...dist })
  if (activity.totalTimerTime) {
    items.push({
      label: fmt.label('summary.movingTime'),
      value: formatHmsDuration(activity.totalTimerTime),
      unit: '',
    })
  }
  if (visibility.elevation && activity.elevationGain !== null) {
    items.push({
      label: fmt.label('summary.elevationGain'),
      ...formatFilmElevation(activity.elevationGain, fmt),
    })
  }
  if (visibility.speed && activity.averageSpeed !== null) {
    items.push({
      label: fmt.label('summary.avgSpeed'),
      ...formatFilmSpeed(activity.averageSpeed * 3.6, fmt),
    })
  }
  if (visibility.speed && activity.maxSpeed !== null) {
    items.push({
      label: fmt.label('summary.maxSpeed'),
      ...formatFilmSpeed(activity.maxSpeed * 3.6, fmt),
    })
  }
  if (visibility.power && activity.averagePower !== null) {
    items.push({
      label: fmt.label('summary.avgPower'),
      value: Math.round(activity.averagePower).toString(),
      unit: fmt.unit('w'),
    })
  } else if (visibility.hr && activity.averageHr !== null) {
    items.push({
      label: fmt.label('summary.avgHr'),
      value: Math.round(activity.averageHr).toString(),
      unit: fmt.unit('bpm'),
    })
  }
  return items
}

/** One line under the intro title: distance · climbing · moving time. */
export function buildIntroLine(
  activity: Pick<Activity, 'distance' | 'totalTimerTime' | 'elevationGain'>,
  visibility: MetricVisibility,
  fmt: Formatting,
): string {
  const dist = formatFilmDistance(activity.distance, fmt, 1)
  const parts = [`${dist.value} ${dist.unit}`]
  if (visibility.elevation && activity.elevationGain !== null) {
    const gain = formatFilmElevation(activity.elevationGain, fmt)
    parts.push(`↑ ${gain.value} ${gain.unit}`)
  }
  if (activity.totalTimerTime) parts.push(formatHmsDuration(activity.totalTimerTime))
  return parts.join(' · ')
}
