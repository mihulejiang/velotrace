/**
 * The data fields a poster can show, and the preset templates that pick and lay
 * them out. Values are formatted here once, honouring the viewer's privacy
 * visibility, so the editor and the renderer share one source of truth.
 */
import type { UnitKey } from '@/i18n'

import type { ActivitySummary } from '@/features/activities/types'
import type { MetricVisibility } from '@/features/activities/utils/metrics'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import {
  cadenceUnitLabel,
  formatDistance,
  formatElevation,
  formatHmsDuration,
  formatSpeed,
  type Units,
} from '@/features/activities/utils/format'
import { distinctElapsedTime } from '@/features/activities/utils/metrics'
import { formatNumber } from '@/utils/formatNumber'
import { formatZonedDateTime } from '@/utils/datetime'

export const POSTER_FIELD_KEYS = [
  'distance',
  'time',
  'elapsedTime',
  'avgSpeed',
  'maxSpeed',
  'elevationGain',
  'elevationLoss',
  'maxElevation',
  'maxGrade',
  'avgPower',
  'maxPower',
  'normalizedPower',
  'avgHr',
  'maxHr',
  'avgCadence',
  'calories',
  'date',
  'location',
] as const

export type PosterFieldKey = (typeof POSTER_FIELD_KEYS)[number]

/** One available field with its formatted value. */
export interface PosterFieldValue {
  key: PosterFieldKey
  labelKey: string
  value: string
  unit: UnitKey | null
}

/** A field placed on the poster: a catalog field or a free-text one. */
export interface PosterFieldEntry {
  /** Stable id for list rendering and reordering. */
  id: string
  key: PosterFieldKey | 'custom'
  /** Label override; empty uses the field's default label. */
  label: string
  /** Value of a custom field (ignored for catalog fields). */
  value: string
}

export type PosterLayout = 'grid' | 'hero' | 'strip'

export interface PosterTemplate {
  id: 'classic' | 'climb' | 'training' | 'minimal' | 'route' | 'sticker' | 'magazine'
  labelKey: string
  layout: PosterLayout
  fields: readonly PosterFieldKey[]
}

/** Preset templates; fields the activity lacks are skipped when applied. */
export const POSTER_TEMPLATES: readonly PosterTemplate[] = [
  {
    id: 'classic',
    labelKey: 'poster.template.classic',
    layout: 'grid',
    fields: ['distance', 'time', 'elevationGain', 'avgSpeed', 'avgPower', 'calories'],
  },
  {
    id: 'magazine',
    labelKey: 'poster.template.magazine',
    layout: 'hero',
    fields: ['distance', 'elevationGain', 'time', 'avgSpeed'],
  },
  {
    id: 'route',
    labelKey: 'poster.template.route',
    layout: 'strip',
    fields: ['distance', 'elevationGain', 'time'],
  },
  {
    id: 'sticker',
    labelKey: 'poster.template.sticker',
    layout: 'hero',
    fields: ['distance', 'time', 'elevationGain'],
  },
  {
    id: 'climb',
    labelKey: 'poster.template.climb',
    layout: 'hero',
    fields: ['elevationGain', 'distance', 'maxGrade', 'maxElevation', 'time'],
  },
  {
    id: 'training',
    labelKey: 'poster.template.training',
    layout: 'grid',
    fields: ['avgPower', 'normalizedPower', 'avgHr', 'avgCadence', 'avgSpeed', 'time'],
  },
  {
    id: 'minimal',
    labelKey: 'poster.template.minimal',
    layout: 'strip',
    fields: ['distance', 'elevationGain', 'time'],
  },
]

function has(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value)
}

function maxOf(values: (number | null)[]): number | null {
  let max: number | null = null
  for (const v of values) if (v !== null && Number.isFinite(v) && (max === null || v > max)) max = v
  return max
}

/**
 * Formats every field this activity can show to this viewer.
 *
 * @param activity - The activity.
 * @param track - Its aligned track, already stripped of metrics the viewer may not see.
 * @param units - Display units.
 * @param visibility - Which privacy-gated metrics the viewer may see.
 * @param locale - Active locale, for the date.
 * @returns The available fields, keyed by field key.
 */
export function buildPosterFieldCatalog(
  activity: ActivitySummary,
  track: readonly AlignedTrackPoint[],
  units: Units,
  visibility: MetricVisibility,
  locale: string,
): Partial<Record<PosterFieldKey, PosterFieldValue>> {
  const out: Partial<Record<PosterFieldKey, PosterFieldValue>> = {}
  const put = (key: PosterFieldKey, value: string, unit: UnitKey | null = null): void => {
    out[key] = { key, labelKey: `poster.field.${key}`, value, unit }
  }
  const type = activity.activityType

  if (activity.distance > 0) {
    const d = formatDistance(activity.distance, type, units)
    put('distance', d.value, d.unit)
  }
  const duration = activity.totalTimerTime
  if (has(duration) && duration > 0) put('time', formatHmsDuration(duration))
  const elapsed = out.time ? distinctElapsedTime(activity) : activity.totalElapsedTime
  if (has(elapsed) && elapsed > 0) put('elapsedTime', formatHmsDuration(elapsed))

  if (visibility.speed) {
    for (const [key, speed] of [
      ['avgSpeed', activity.averageSpeed],
      ['maxSpeed', activity.maxSpeed],
    ] as const) {
      if (has(speed) && speed > 0) {
        const s = formatSpeed(speed, type, units)
        put(key, s.value, s.unit)
      }
    }
  }
  if (visibility.elevation) {
    for (const [key, meters] of [
      ['elevationGain', activity.elevationGain],
      ['elevationLoss', activity.elevationLoss],
      ['maxElevation', maxOf(track.map((p) => p.elevationM))],
    ] as const) {
      if (has(meters)) {
        const e = formatElevation(meters, units)
        put(key, e.value, e.unit)
      }
    }
    const grade = maxOf(track.map((p) => p.gradePct))
    if (grade !== null && grade > 0) put('maxGrade', `${grade.toFixed(1)}%`)
  }
  if (visibility.power) {
    for (const [key, watts] of [
      ['avgPower', activity.averagePower],
      ['maxPower', activity.maxPower],
      ['normalizedPower', activity.normalizedPower],
    ] as const) {
      if (has(watts) && watts > 0) put(key, formatNumber(watts), 'w')
    }
  }
  if (visibility.hr) {
    for (const [key, bpm] of [
      ['avgHr', activity.averageHr],
      ['maxHr', activity.maxHr],
    ] as const) {
      if (has(bpm) && bpm > 0) put(key, formatNumber(bpm), 'bpm')
    }
  }
  if (visibility.cadence && has(activity.averageCadence) && activity.averageCadence > 0) {
    put('avgCadence', formatNumber(activity.averageCadence), cadenceUnitLabel(type))
  }
  if (has(activity.calories) && activity.calories > 0) {
    put('calories', formatNumber(activity.calories), 'kcal')
  }
  const date = formatZonedDateTime(activity.startTime, activity.timezone, locale, {
    dateStyle: 'medium',
  })
  if (date) put('date', date)
  const place = activity.city ?? activity.town
  if (place) put('location', place)
  return out
}

let nextEntryId = 0

/** A fresh, unique entry id. */
export function newEntryId(): string {
  nextEntryId += 1
  return `f${nextEntryId}`
}

/**
 * The entries a template places, skipping fields this activity cannot show.
 *
 * @param template - The preset.
 * @param catalog - The activity's available fields.
 * @returns Entries in the template's order.
 */
export function templateEntries(
  template: PosterTemplate,
  catalog: Partial<Record<PosterFieldKey, PosterFieldValue>>,
): PosterFieldEntry[] {
  return template.fields
    .map((key) => (key === 'time' && !catalog.time ? 'elapsedTime' : key))
    .filter((key) => catalog[key])
    .map((key) => ({ id: newEntryId(), key, label: '', value: '' }))
}
