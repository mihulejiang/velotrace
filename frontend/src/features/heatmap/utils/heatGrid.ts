import { buildHeatTraces } from './heatLines3d'

/** A zoom-only request reuses the worker's last set of unmodified GPS samples. */
export interface HeatRequest {
  level: number
  tracks?: Float64Array[]
}

/** Interleave lng/lat for transfer without detaching any application-owned data. */
export function packCoordinates(points: readonly (readonly number[])[]) {
  const packed = new Float64Array(points.length * 2)
  for (let i = 0; i < points.length; i++) {
    packed[i * 2] = points[i]![0]!
    packed[i * 2 + 1] = points[i]![1]!
  }
  return packed
}

/** Count at full resolution, then send only drawable runs to the renderer. */
export function heatGrid(tracks: Float64Array[], level: number) {
  const { lines, maxCount } = buildHeatTraces(tracks, level, true)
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
