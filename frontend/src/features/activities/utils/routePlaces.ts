/** A sampled route point and the place it lies in, as the route-places API returns it. */
export interface RoutePlace {
  distanceM: number
  latitude: number
  longitude: number
  locality: string | null
  sublocality: string | null
  region: string | null
}

/** The most specific name of a point: district, else town or city. */
export function placeName(p: RoutePlace): string | null {
  return p.sublocality?.trim() || p.locality?.trim() || null
}

/** A point's name with its town or city in front when they differ, e.g. `北京市 · 海淀区`. */
export function placeLabel(p: RoutePlace): string | null {
  const name = placeName(p)
  if (!name) return null
  return p.sublocality && p.locality && p.locality !== p.sublocality
    ? `${p.locality} · ${name}`
    : name
}
