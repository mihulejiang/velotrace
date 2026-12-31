import { describe, expect, it } from 'vitest'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import {
  buildPosterFieldCatalog,
  POSTER_TEMPLATES,
  templateEntries,
} from '@/features/poster/utils/posterFields'
import { makeActivitySummary } from '@/__tests__/fixtures/activity'

const ALL_VISIBLE = {
  pace: true,
  speed: true,
  hr: true,
  power: true,
  cadence: true,
  elevation: true,
}

const ride = makeActivitySummary({
  activityType: 'ride',
  distance: 14730,
  totalTimerTime: 3885,
  elevationGain: 799,
  averagePower: 208,
  maxPower: 512,
  normalizedPower: 0,
  averageHr: 149,
  averageSpeed: 3.79,
  calories: null,
})

const track = [
  { elevationM: 120, gradePct: 2.5 },
  { elevationM: 980, gradePct: 13.2 },
  { elevationM: null, gradePct: null },
] as unknown as AlignedTrackPoint[]

describe('buildPosterFieldCatalog', () => {
  it('formats recorded fields and derives max elevation and grade from the track', () => {
    const catalog = buildPosterFieldCatalog(ride, track, 'metric', ALL_VISIBLE, 'en')
    expect(catalog.distance?.value).toBe('14.73')
    expect(catalog.distance?.unit).toBe('km')
    expect(catalog.maxPower).toMatchObject({ value: '512', unit: 'w' })
    expect(catalog.maxElevation?.value).toBe('980')
    expect(catalog.maxGrade).toMatchObject({ value: '13.2%', unit: null })
    expect(catalog.maxGrade?.labelKey).toBe('poster.field.maxGrade')
  })

  it('leaves out zero and missing values', () => {
    const catalog = buildPosterFieldCatalog(ride, track, 'metric', ALL_VISIBLE, 'en')
    expect(catalog.normalizedPower).toBeUndefined()
    expect(catalog.calories).toBeUndefined()
  })

  it('respects privacy visibility', () => {
    const catalog = buildPosterFieldCatalog(
      ride,
      track,
      'metric',
      { ...ALL_VISIBLE, power: false, hr: false, elevation: false },
      'en',
    )
    expect(catalog.avgPower).toBeUndefined()
    expect(catalog.avgHr).toBeUndefined()
    expect(catalog.elevationGain).toBeUndefined()
    expect(catalog.maxGrade).toBeUndefined()
    expect(catalog.distance).toBeDefined()
  })
})

describe('templateEntries', () => {
  it('places the template fields the activity has, in template order', () => {
    const catalog = buildPosterFieldCatalog(ride, track, 'metric', ALL_VISIBLE, 'en')
    const classic = POSTER_TEMPLATES.find((t) => t.id === 'classic')!
    const keys = templateEntries(classic, catalog).map((e) => e.key)
    expect(keys).toEqual(['distance', 'time', 'elevationGain', 'avgSpeed', 'avgPower'])
  })

  it('gives every entry a unique id and no label override', () => {
    const catalog = buildPosterFieldCatalog(ride, track, 'metric', ALL_VISIBLE, 'en')
    const entries = templateEntries(POSTER_TEMPLATES[1]!, catalog)
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length)
    expect(entries.every((e) => e.label === '')).toBe(true)
  })
})

it('labels elapsed-only segments without claiming moving time', () => {
  const catalog = buildPosterFieldCatalog(
    { ...ride, totalElapsedTime: 600, totalTimerTime: null },
    track,
    'metric',
    ALL_VISIBLE,
    'en',
  )
  expect(catalog.time).toBeUndefined()
  expect(catalog.elapsedTime?.value).toBe('10:00')
  for (const id of ['magazine', 'route', 'sticker', 'climb']) {
    const template = POSTER_TEMPLATES.find((template) => template.id === id)!
    expect(templateEntries(template, catalog).map((field) => field.key)).toContain('elapsedTime')
  }
})
