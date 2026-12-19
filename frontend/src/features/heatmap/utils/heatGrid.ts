import { buildHeatTraces } from './heatLines3d'

/** A zoom-only request reuses the worker's last set of unmodified GPS samples. */
export interface HeatRequest {
  level: number
  tracks?: Float64Array[]
}

/** Interleave lng/lat for transfer without detaching any application-owned data. */
export function packCoordinates(
  points: readonly (readonly number[])[],
  breaks: readonly number[] = [],
) {
  const packed = new Float64Array((points.length + breaks.length) * 2)
  let segment = 0
  let cursor = 0
  for (let i = 0; i < points.length; i++) {
    if (breaks[segment] === i) {
      // A non-coordinate separates runs inside the same transferred ride.
      packed[cursor++] = Number.NaN
      packed[cursor++] = Number.NaN
      segment++
    }
    packed[cursor++] = points[i]![0]!
    packed[cursor++] = points[i]![1]!
  }
  return packed
}

/** Grid resolution affects the heat counts, never the recorded route geometry. */
export function heatGrid(tracks: Float64Array[], level: number) {
  const { lines, maxCount } = buildHeatTraces(tracks, level)
  return {
    maxCount,
    runs: lines.features.map(({ geometry, properties }) => ({
      trackIndex: properties.trackIndex,
      count: properties.count,
      coordinates: packCoordinates(geometry.coordinates),
    })),
  }
}
export type HeatGrid = ReturnType<typeof heatGrid>
