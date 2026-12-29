/** Output sizes offered by the poster editor, in export pixels. */
export const POSTER_SIZES = [
  { id: 'portrait', labelKey: 'poster.size.portrait', width: 1080, height: 1350 },
  { id: 'note', labelKey: 'poster.size.note', width: 1080, height: 1440 },
  { id: 'square', labelKey: 'poster.size.square', width: 1080, height: 1080 },
  { id: 'story', labelKey: 'poster.size.story', width: 1080, height: 1920 },
  { id: 'landscape', labelKey: 'poster.size.landscape', width: 1920, height: 1080 },
] as const

export type PosterSizeId = (typeof POSTER_SIZES)[number]['id']

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Source rectangle that crops an image to fill a target aspect ratio without
 * distortion (CSS `object-fit: cover`).
 *
 * @param srcWidth - Image width.
 * @param srcHeight - Image height.
 * @param dstWidth - Target width.
 * @param dstHeight - Target height.
 * @returns The centred crop of the source to draw into the full target.
 */
export function coverCrop(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
): Rect {
  const scale = Math.max(dstWidth / srcWidth, dstHeight / srcHeight)
  const width = dstWidth / scale
  const height = dstHeight / scale
  return { x: (srcWidth - width) / 2, y: (srcHeight - height) / 2, width, height }
}

/**
 * Projects `[lng, lat]` coordinates into a box, keeping the route's shape
 * (longitude scaled by the cosine of the mean latitude) and centring it.
 *
 * @param coords - Route coordinates.
 * @param box - Target box in pixels.
 * @returns Pixel points, empty for fewer than two coordinates.
 */
export function fitRouteToBox(
  coords: readonly (readonly [number, number])[],
  box: Rect,
): { x: number; y: number }[] {
  if (coords.length < 2) return []
  const meanLat = coords.reduce((sum, [, lat]) => sum + lat, 0) / coords.length
  const kx = Math.cos((meanLat * Math.PI) / 180)
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  const projected = coords.map(([lng, lat]) => {
    const x = lng * kx
    const y = -lat
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
    return { x, y }
  })
  const spanX = maxX - minX || 1e-9
  const spanY = maxY - minY || 1e-9
  const scale = Math.min(box.width / spanX, box.height / spanY)
  const offX = box.x + (box.width - spanX * scale) / 2
  const offY = box.y + (box.height - spanY * scale) / 2
  return projected.map((p) => ({ x: offX + (p.x - minX) * scale, y: offY + (p.y - minY) * scale }))
}
