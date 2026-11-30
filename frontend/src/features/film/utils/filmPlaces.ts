import type { FilmPlace } from './filmScript'

/** A sampled route point and the place it lies in, as the route-places API returns it. */
export interface RoutePlace {
  distanceM: number
  locality: string | null
  sublocality: string | null
  region: string | null
}

/** The most specific name of a point: district, else town or city. */
export function placeName(p: RoutePlace): string | null {
  return p.sublocality?.trim() || p.locality?.trim() || null
}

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
      const label =
        p.sublocality && p.locality && p.locality !== p.sublocality
          ? `${p.locality} · ${name}`
          : name
      cards.push({ distanceM: p.distanceM, label })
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
