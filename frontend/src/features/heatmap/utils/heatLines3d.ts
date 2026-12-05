/**
 * 3D heat traces: the rides are sampled through a fine hexagon grid that counts, per cell,
 * how many different rides passed. Each ride's own track is then split into runs by that
 * count, to be draped on the terrain, coloured and, where ridden often, glowing.
 */

/** Web Mercator earth radius in metres (EPSG:3857). */
const EARTH_RADIUS = 6_378_137
/** Mercator metres per screen pixel at zoom 0 for 512 px tiles (MapLibre's zoom scale). */
const METERS_PER_PIXEL_Z0 = (2 * Math.PI * EARTH_RADIUS) / 512
/** Roughly how wide one cell is on screen, in pixels. */
const CELL_PIXELS = 6
const MIN_ZOOM_LEVEL = 3
/** Finer grids (cells under ~45 m) split the traces into more runs than they add detail. */
const MAX_ZOOM_LEVEL = 13
/** Gaps longer than this many cells (GPS loss, a train ride) are not drawn. */
const MAX_FILL_CELLS = 40
/** A stretch shorter than this many cells takes its neighbour's count (GPS wobble). */
const MIN_RUN_CELLS = 3
const SQRT3 = Math.sqrt(3)

/** Colour ramp stops for a trace's level (0..1): violet for rare roads to warm white for the most ridden. */
export const HEAT_LINE_COLORS: readonly (readonly [number, string])[] = [
  [0, '#6a5cff'],
  [0.35, '#d23fa0'],
  [0.65, '#ff7a3d'],
  [0.85, '#ffd23f'],
  [1, '#fff6c8'],
]

export interface HeatTraceProperties {
  /** Rides that passed here. */
  count: number
  /** `sqrt(count / maxCount)`: 0..1, what colour and glow follow. */
  level: number
}

export interface HeatTraces {
  /** Each ride's track, split into runs of equal count. */
  lines: GeoJSON.FeatureCollection<GeoJSON.LineString, HeatTraceProperties>
  /** The highest per-cell ride count (0 when nothing was ridden). */
  maxCount: number
}

/**
 * The grid level used for a map zoom: one grid per whole zoom step, so panning
 * and small zooms reuse the same traces.
 *
 * @param zoom - Current map zoom.
 * @returns A whole zoom level clamped to the supported range.
 */
export function heatGridLevel(zoom: number): number {
  return Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, Math.floor(zoom)))
}

function project([lng, lat]: readonly [number, number]): [number, number] {
  const clamped = Math.max(-85, Math.min(85, lat))
  return [
    (lng * Math.PI * EARTH_RADIUS) / 180,
    EARTH_RADIUS * Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360)),
  ]
}

/** Pointy-top hexagon axial coordinates of a projected point (cube rounding). */
function hexOf(x: number, y: number, size: number): string {
  const qf = ((SQRT3 / 3) * x - y / 3) / size
  const rf = ((2 / 3) * y) / size
  const sf = -qf - rf
  let q = Math.round(qf)
  let r = Math.round(rf)
  const s = Math.round(sf)
  const dq = Math.abs(q - qf)
  const dr = Math.abs(r - rf)
  const ds = Math.abs(s - sf)
  if (dq > dr && dq > ds) q = -r - s
  else if (dr > ds) r = -q - s
  return `${q},${r}`
}

/** A stretch of a ride with no long gap: evenly spaced samples, their cells and distances. */
interface Piece {
  coords: [number, number][]
  cells: string[]
  dist: number[]
}

/** Samples a ride every `step` Mercator metres, starting a new piece across a gap over `maxGap`. */
function samplePieces(
  points: readonly (readonly [number, number])[],
  size: number,
  step: number,
  maxGap: number,
): Piece[] {
  const pieces: Piece[] = []
  let piece: Piece | null = null
  let prev: { ll: readonly [number, number]; xy: [number, number] } | null = null
  const add = (ll: [number, number], x: number, y: number, d: number) => {
    piece!.coords.push(ll)
    piece!.cells.push(hexOf(x, y, size))
    piece!.dist.push(d)
  }
  for (const ll of points) {
    const xy = project(ll)
    const len = prev ? Math.hypot(xy[0] - prev.xy[0], xy[1] - prev.xy[1]) : Infinity
    if (!piece || !prev || len > maxGap) {
      piece = { coords: [], cells: [], dist: [] }
      pieces.push(piece)
      add([ll[0], ll[1]], xy[0], xy[1], 0)
    } else {
      const base = piece.dist[piece.dist.length - 1]!
      const steps = Math.max(1, Math.ceil(len / step))
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        add(
          [prev.ll[0] + (ll[0] - prev.ll[0]) * t, prev.ll[1] + (ll[1] - prev.ll[1]) * t],
          prev.xy[0] + (xy[0] - prev.xy[0]) * t,
          prev.xy[1] + (xy[1] - prev.xy[1]) * t,
          base + len * t,
        )
      }
    }
    prev = { ll, xy }
  }
  return pieces
}

/** Splits a piece into runs of equal count; runs shorter than `minRun` take a neighbour's count. */
function countRuns(
  piece: Piece,
  counts: ReadonlyMap<string, number>,
  minRun: number,
): { count: number; start: number; end: number }[] {
  const runs: { count: number; start: number; end: number }[] = []
  piece.cells.forEach((cell, i) => {
    const count = counts.get(cell)!
    const last = runs[runs.length - 1]
    if (last && last.count === count) last.end = i
    else runs.push({ count, start: i, end: i })
  })
  const length = (i: number) =>
    piece.dist[runs[i + 1]?.start ?? runs[i]!.end]! - piece.dist[runs[i]!.start]!
  for (let i = 0; runs.length > 1 && i < runs.length;) {
    if (length(i) >= minRun) {
      i++
      continue
    }
    // Fold the short run into its longer neighbour, then join neighbours that now match.
    const into = i === 0 || (i < runs.length - 1 && length(i + 1) > length(i - 1)) ? i + 1 : i - 1
    if (into > i) runs[into]!.start = runs[i]!.start
    else runs[into]!.end = runs[i]!.end
    runs.splice(i, 1)
    for (let j = runs.length - 1; j > 0; j--) {
      if (runs[j]!.count === runs[j - 1]!.count) {
        runs[j - 1]!.end = runs[j]!.end
        runs.splice(j, 1)
      }
    }
    i = 0
  }
  return runs
}

/**
 * Counts, per grid cell, how many rides passed (once per ride however often it went back
 * and forth), then splits each ride's own track into runs by those counts. Sparse samples
 * are filled in; gaps over {@link MAX_FILL_CELLS} cells are not.
 *
 * @param tracks - Each ride's ordered `[lng, lat]` points.
 * @param level - Grid level from {@link heatGridLevel}.
 * @returns Trace runs and the highest count.
 */
export function buildHeatTraces(
  tracks: readonly (readonly (readonly [number, number])[])[],
  level: number,
): HeatTraces {
  const width = (CELL_PIXELS * METERS_PER_PIXEL_Z0) / 2 ** level
  // Hexagon "size" is the centre-to-corner radius; a pointy-top hexagon is √3·size wide.
  const size = width / SQRT3
  const rides = tracks.map((points) =>
    samplePieces(points, size, width / 2, width * MAX_FILL_CELLS),
  )

  const counts = new Map<string, number>()
  for (const pieces of rides) {
    const seen = new Set(pieces.flatMap((p) => p.cells))
    for (const cell of seen) counts.set(cell, (counts.get(cell) ?? 0) + 1)
  }
  let maxCount = 0
  for (const count of counts.values()) maxCount = Math.max(maxCount, count)
  const levelOf = (count: number) => Math.sqrt(count / maxCount)

  const lines: HeatTraces['lines']['features'] = []
  for (const piece of rides.flat()) {
    if (piece.coords.length < 2) continue
    const runs = countRuns(piece, counts, width * MIN_RUN_CELLS)
    runs.forEach((run, i) => {
      // Each run ends on the next one's first sample, so the trace stays joined.
      const end = i < runs.length - 1 ? run.end + 1 : run.end
      lines.push({
        type: 'Feature',
        properties: { count: run.count, level: levelOf(run.count) },
        geometry: { type: 'LineString', coordinates: piece.coords.slice(run.start, end + 1) },
      })
    })
  }

  return {
    lines: { type: 'FeatureCollection', features: lines },
    maxCount,
  }
}

/**
 * Ride counts at evenly spaced legend positions. Levels follow `sqrt(count / max)`,
 * so position `p` on the ramp stands for `max · p²` rides. A count that repeats the
 * one before it (few rides) is left out.
 *
 * @param maxCount - The highest per-cell count.
 * @param stops - Ramp positions between 0 and 1, ascending.
 * @returns The distinct counts to show along the ramp (at least 1).
 */
export function heatLegendCounts(maxCount: number, stops: readonly number[]): number[] {
  const counts = stops.map((p) => Math.max(1, Math.round(maxCount * p * p)))
  return counts.filter((count, i) => i === 0 || count !== counts[i - 1])
}
