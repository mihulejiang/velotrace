/**
 * Title and opening-line suggestions, written by rules from the ride's own numbers and places.
 * Nothing leaves the browser; each suggestion is an i18n key and its parameters.
 */

export interface CopyFacts {
  /** Formatted distance with unit, e.g. `21.4 公里`. */
  distance: string
  /** Formatted climbing with unit, or `null` without elevation. */
  gain: string | null
  gainM: number | null
  /** Steepest smoothed grade in percent, or `null`. */
  maxGradePct: number | null
  /** Formatted top speed with unit, or `null`. */
  maxSpeed: string | null
  /** Formatted moving time, or `null`. */
  duration: string | null
  /** Start place, or `null`. */
  place: string | null
  /** Place of the summit, or `null`. */
  summitPlace: string | null
  /** Number of distinct places the route passes. */
  placeCount: number
  photoCount: number
  /** Local hour the ride started (0–23), or `null` when hidden. */
  startHour: number | null
  /** Local month (1–12), or `null`. */
  month: number | null
  /** Whether the ride was in the southern hemisphere (seasons are flipped). */
  southern: boolean
}

export interface CopySuggestion {
  key: string
  params: Record<string, string | number>
}

export type DayPart = 'dawn' | 'morning' | 'noon' | 'afternoon' | 'evening' | 'night'
export type Season = 'spring' | 'summer' | 'autumn' | 'winter'

export function dayPart(hour: number): DayPart {
  if (hour < 5) return 'night'
  if (hour < 8) return 'dawn'
  if (hour < 11) return 'morning'
  if (hour < 14) return 'noon'
  if (hour < 17) return 'afternoon'
  if (hour < 20) return 'evening'
  return 'night'
}

export function season(month: number, southern: boolean): Season {
  const m = southern ? ((month + 5) % 12) + 1 : month
  if (m >= 3 && m <= 5) return 'spring'
  if (m >= 6 && m <= 8) return 'summer'
  if (m >= 9 && m <= 11) return 'autumn'
  return 'winter'
}

/**
 * Title suggestions, most specific first. A suggestion is offered only when every value it names
 * is known; the plain distance title is always last, so there is at least one.
 */
export function titleSuggestions(f: CopyFacts, prefix = 'film.copy.title'): CopySuggestion[] {
  const out: CopySuggestion[] = []
  const part = f.startHour !== null ? dayPart(f.startHour) : null
  const s = f.month !== null ? season(f.month, f.southern) : null
  if (f.summitPlace && f.gain)
    out.push({ key: `${prefix}.summit`, params: { place: f.summitPlace, gain: f.gain } })
  if (f.place && s)
    out.push({
      key: `${prefix}.season`,
      params: { place: f.place, season: `film.copy.season.${s}` },
    })
  if (f.place && part)
    out.push({
      key: `${prefix}.dayPart`,
      params: { place: f.place, part: `film.copy.dayPart.${part}` },
    })
  if (f.gain && f.gainM !== null && f.gainM >= 300)
    out.push({ key: `${prefix}.climb`, params: { gain: f.gain } })
  if (f.place)
    out.push({ key: `${prefix}.place`, params: { place: f.place, distance: f.distance } })
  out.push({ key: `${prefix}.distance`, params: { distance: f.distance, gain: f.gain ?? '' } })
  return out
}

/** Opening-line suggestions; may be empty when the ride has nothing notable. */
export function hookSuggestions(f: CopyFacts, prefix = 'film.copy.hook'): CopySuggestion[] {
  const out: CopySuggestion[] = []
  if (f.maxGradePct !== null && f.maxGradePct >= 6 && f.gain) {
    out.push({ key: `${prefix}.steep`, params: { grade: Math.round(f.maxGradePct), gain: f.gain } })
  }
  if (f.photoCount >= 2) out.push({ key: `${prefix}.photos`, params: { n: f.photoCount } })
  if (f.placeCount >= 3) out.push({ key: `${prefix}.places`, params: { n: f.placeCount } })
  if (f.maxSpeed) out.push({ key: `${prefix}.speed`, params: { speed: f.maxSpeed } })
  if (f.startHour !== null && f.duration) {
    out.push({
      key: `${prefix}.time`,
      params: { part: `film.copy.dayPart.${dayPart(f.startHour)}`, duration: f.duration },
    })
  }
  return out
}
