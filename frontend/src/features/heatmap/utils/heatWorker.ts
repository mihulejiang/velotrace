import { heatGrid, type HeatRequest } from './heatGrid'

let tracks: Float64Array[] = []
self.addEventListener('message', ({ data }: MessageEvent<HeatRequest>) => {
  if (data.tracks) tracks = data.tracks
  const grid = heatGrid(tracks, data.level)
  self.postMessage(grid, { transfer: grid.runs.map((run) => run.coordinates.buffer) })
})
