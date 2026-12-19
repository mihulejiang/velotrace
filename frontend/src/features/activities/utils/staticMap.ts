/**
 * Static map layout for route previews: picks a Web-Mercator zoom that fits a
 * route into a box, lists the raster tiles covering the viewport and projects
 * the route into viewport pixels. Pure maths, so a card preview needs no WebGL
 * context and the layout is unit-testable.
 */

/** A longitude/latitude pair with an optional segment start flag. */
export type LonLat = readonly [number, number, breakBefore?: boolean]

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
  /** Projected route extent, independent of the surrounding basemap. */
  bounds: FitBox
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
  /** Fill the available space between whole tile levels on a ride card. */
  continuous?: boolean
  minZoom?: number
  maxZoom?: number
}

const MAX_LAT = 85.05112878

// Project in world units so the same coordinates can be reused at any scale.
function project([lon, lat]: LonLat): [number, number] {
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat))
  const sin = Math.sin((clamped * Math.PI) / 180)
  return [(lon + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)]
}

/**
 * Lays out a static map so `points` fill `fit`, centred at the selected zoom.
 *
 * @param points - The route, `[lon, lat]` in track order (at least 2).
 * @param options - Viewport size, fit box, tile template and zoom bounds.
 * @returns The layout, or `null` when there are fewer than two points or the
 *   viewport has no area.
 */
export function buildStaticMap(
  points: readonly LonLat[],
  {
    width,
    height,
    fit,
    tileTemplate,
    tileSize = 256,
    minZoom = 2,
    maxZoom = 16,
    continuous,
  }: StaticMapOptions,
): StaticMapLayout | null {
  const fitWidth = fit.right - fit.left
  const fitHeight = fit.bottom - fit.top
  if (points.length < 2 || width <= 0 || height <= 0 || fitWidth <= 0 || fitHeight <= 0) {
    return null
  }

  // Project once in world units. The route and tiles share the same fractional scale.
  const projected = points.map(project)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of projected) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  const spanX = maxX - minX
  const spanY = maxY - minY
  const ideal = Math.min(fitWidth / spanX, fitHeight / spanY)
  const zoom = Math.max(minZoom, Math.min(maxZoom, Math.floor(Math.log2(ideal / tileSize))))
  if (continuous && zoom < maxZoom) tileSize = Math.max(tileSize, ideal / 2 ** zoom)
  const world = tileSize * 2 ** zoom
  const centreX = (minX + spanX / 2) * world
  const centreY = (minY + spanY / 2) * world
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
    bounds: {
      left: minX * world - originX,
      right: maxX * world - originX,
      top: minY * world - originY,
      bottom: maxY * world - originY,
    },
    path: projected.map(([x, y]) => [x * world - originX, y * world - originY]),
  }
}
