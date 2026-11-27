/** Map geometry of explorer tiles (Web Mercator slippy-map tiles). */

/** Longitude of a tile column's west edge. */
export function tileLon(x: number, zoom: number): number {
  return (x / 2 ** zoom) * 360 - 180
}

/** Latitude of a tile row's north edge. */
export function tileLat(y: number, zoom: number): number {
  const n = Math.PI * (1 - (2 * y) / 2 ** zoom)
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI
}

/** The `[west, south, east, north]` bounds of a `w × h` block of tiles starting at `x, y`. */
export function tileBounds(
  x: number,
  y: number,
  zoom: number,
  w = 1,
  h = w,
): [number, number, number, number] {
  return [tileLon(x, zoom), tileLat(y + h, zoom), tileLon(x + w, zoom), tileLat(y, zoom)]
}

function ring([w, s, e, n]: [number, number, number, number]): GeoJSON.Position[] {
  return [
    [w, n],
    [e, n],
    [e, s],
    [w, s],
    [w, n],
  ]
}

/** Tiles as polygons, `kind` telling explored tiles from the largest cluster. */
export function tilesToGeoJson(
  tiles: readonly (readonly [number, number])[],
  zoom: number,
  kind: 'tile' | 'cluster',
): GeoJSON.FeatureCollection<GeoJSON.Polygon, { kind: string }> {
  return {
    type: 'FeatureCollection',
    features: tiles.map(([x, y]) => ({
      type: 'Feature',
      properties: { kind },
      geometry: { type: 'Polygon', coordinates: [ring(tileBounds(x, y, zoom))] },
    })),
  }
}

/** The largest explored square as one outline polygon. */
export function squareToGeoJson(
  square: { x: number; y: number; size: number } | null,
  zoom: number,
): GeoJSON.FeatureCollection<GeoJSON.Polygon> {
  return {
    type: 'FeatureCollection',
    features: square
      ? [
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'Polygon',
              coordinates: [ring(tileBounds(square.x, square.y, zoom, square.size))],
            },
          },
        ]
      : [],
  }
}
