import { placeLabel, placeName, type RoutePlace } from '@/features/activities/utils/routePlaces'

import type { FilmPlace } from './filmScript'

/**
 * Place cards: one where the route enters a district or town it was not in at the previous point.
 * The start is not a card (the title and top bar already name it), and coming back to a place the
 * route has just left is shown again.
 *
 * @param places - Points in route order.
 * @returns Cards in route order.
 */
export function buildFilmPlaces(places: readonly RoutePlace[]): FilmPlace[] {
  const cards: FilmPlace[] = []
  let current: string | null = null
  places.forEach((p, i) => {
    const name = placeName(p)
    if (!name) return
    if (i > 0 && current !== null && name !== current) {
      cards.push({ distanceM: p.distanceM, label: placeLabel(p)! })
    }
    current = name
  })
  return cards
}

/** The name of the place the route is in at `distanceM` (the last named point at or before it). */
export function placeAtDistance(places: readonly RoutePlace[], distanceM: number): string | null {
  let name: string | null = null
  for (const p of places) {
    if (p.distanceM > distanceM) break
    name = placeName(p) ?? name
  }
  return name
}

/** Distinct place names along the route, in order. */
export function distinctPlaces(places: readonly RoutePlace[]): string[] {
  const names: string[] = []
  for (const p of places) {
    const name = placeName(p)
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}
