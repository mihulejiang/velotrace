/**
 * Static map layout for route previews: picks a Web-Mercator zoom that fits a
 * route into a box, lists the raster tiles covering the viewport and projects
 * the route into viewport pixels. Pure maths, so a card preview needs no WebGL
 * context and the layout is unit-testable.
 */

/** A `[longitude, latitude]` pair. */
export type LonLat = readonly [number, number]

/** One raster tile placed in viewport pixels. */
export interface StaticMapTile {
  key: string
  url: string
  left: number
  top: number
}

/** A fitted viewport: its tiles, their CSS size and the projected route. */
export interface StaticMapLayout {
  tiles: StaticMapTile[]
  tileSize: number
  /** Route vertices in viewport pixels, in track order. */
  path: [number, number][]
}

/** Where, inside the viewport, the route must fit (viewport pixels). */
export interface FitBox {
  left: number
  top: number
  right: number
  bottom: number
}

export interface StaticMapOptions {
  width: number
  height: number
  fit: FitBox
  /** XYZ template with `{z}`, `{x}` and `{y}` placeholders. */
  tileTemplate: string
  /** CSS pixels per tile (128 renders one zoom level sharper on high-DPI screens). */
  tileSize?: number
  minZoom?: number
  maxZoom?: number
}

const MAX_LAT = 85.05112878

/** Projects a point to world pixels at `zoom` for tiles of `tileSize` CSS px. */
function project([lon, lat]: LonLat, zoom: number, tileSize: number): [number, number] {
  const world = tileSize * 2 ** zoom
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat))
  const sin = Math.sin((clamped * Math.PI) / 180)
  return [
    ((lon + 180) / 360) * world,
    (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world,
  ]
}

/**
 * Lays out a static map so `points` fill `fit` as tightly as a whole zoom level
 * allows, centred in it.
 *
 * @param points - The route, `[lon, lat]` in track order (at least 2).
 * @param options - Viewport size, fit box, tile template and zoom bounds.
 * @returns The layout, or `null` when there are fewer than two points or the
 *   viewport has no area.
 */
export function buildStaticMap(
  points: readonly LonLat[],
  { width, height, fit, tileTemplate, tileSize = 256, minZoom = 2, maxZoom = 16 }: StaticMapOptions,
): StaticMapLayout | null {
  const fitWidth = fit.right - fit.left
  const fitHeight = fit.bottom - fit.top
  if (points.length < 2 || width <= 0 || height <= 0 || fitWidth <= 0 || fitHeight <= 0) {
    return null
  }

  // Largest zoom whose projected route still fits; the route's extent doubles per level.
  let zoom = minZoom
  for (let z = maxZoom; z >= minZoom; z--) {
    const projected = points.map((p) => project(p, z, tileSize))
    const xs = projected.map(([x]) => x)
    const ys = projected.map(([, y]) => y)
    if (
      Math.max(...xs) - Math.min(...xs) <= fitWidth &&
      Math.max(...ys) - Math.min(...ys) <= fitHeight
    ) {
      zoom = z
      break
    }
  }

  const projected = points.map((p) => project(p, zoom, tileSize))
  const xs = projected.map(([x]) => x)
  const ys = projected.map(([, y]) => y)
  const centreX = (Math.min(...xs) + Math.max(...xs)) / 2
  const centreY = (Math.min(...ys) + Math.max(...ys)) / 2
  const originX = centreX - (fit.left + fitWidth / 2)
  const originY = centreY - (fit.top + fitHeight / 2)

  const tilesPerAxis = 2 ** zoom
  const tiles: StaticMapTile[] = []
  for (let ty = Math.floor(originY / tileSize); ty * tileSize < originY + height; ty++) {
    if (ty < 0 || ty >= tilesPerAxis) continue
    for (let tx = Math.floor(originX / tileSize); tx * tileSize < originX + width; tx++) {
      const wrappedX = ((tx % tilesPerAxis) + tilesPerAxis) % tilesPerAxis
      tiles.push({
        key: `${zoom}/${tx}/${ty}`,
        url: tileTemplate
          .replace('{z}', String(zoom))
          .replace('{x}', String(wrappedX))
          .replace('{y}', String(ty)),
        left: tx * tileSize - originX,
        top: ty * tileSize - originY,
      })
    }
  }

  return {
    tiles,
    tileSize,
    path: projected.map(([x, y]) => [x - originX, y - originY]),
  }
}
