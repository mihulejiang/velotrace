import type { Map as LibreMap } from 'maplibre-gl'
import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { makeScene, project, type SampleData, type TracePoint, type Vertex } from './geometry'
import { RibbonLayer, watchTerrain } from './ribbon'

/** Split a ride at GPS and sensor gaps before its elevation strip is built. */
export function elevationSamples(points: readonly AlignedTrackPoint[]): SampleData | null {
  const segments: TracePoint[][] = []
  let path: TracePoint[] = []
  for (const [sourceIndex, { lng, lat, elevationM, distanceM, breakBefore }] of points.entries()) {
    if (breakBefore || elevationM === null) path = []
    if (elevationM === null) continue
    path.push({ sourceIndex, lng, lat, value: elevationM, distanceM })
    if (path.length === 2) segments.push(path)
  }

  // Stationary samples have no span for the projected strip or its distance profile.
  const paths = segments.filter(
    (segment) => segment[segment.length - 1]!.distanceM > segment[0]!.distanceM,
  )
  const last = paths[paths.length - 1]
  if (!last) return null
  let min = Infinity
  let max = -Infinity
  for (const segment of paths) {
    for (const { value } of segment) {
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
  }
  return { paths, distanceM: last[last.length - 1]!.distanceM, min, max }
}

/** A selected ride rendered with its own altitude scale and an optional terrain footprint. */
export class RideElevation {
  private ribbon: RibbonLayer | null = null
  private unwatchTerrain?: () => void
  private data: SampleData | null = null
  private terrain = false
  private factor = 1
  private vertices: Vertex[] = []

  constructor(
    private map: LibreMap,
    private onFrame?: () => void,
  ) {}

  /** Vertices used by the profile to place its marker on the projected ridge. */
  get scene() {
    return this.ribbon?.scene ?? null
  }

  /** Projection from the latest WebGL frame. */
  get globe() {
    return this.ribbon?.globe
  }

  get matrix() {
    return this.ribbon?.matrix ?? null
  }

  /** Map a telemetry index to the top of the strip, skipping gaps without shifting later points. */
  projectSample(index: number, width: number, height: number) {
    const vertex = this.vertices[index]
    return vertex && this.matrix ? project(this.matrix, vertex, width, height, this.globe) : null
  }

  /** Highlight the selected portion without changing the geometry or its elevation scale. */
  setHighlight(range: readonly [number, number] | null) {
    this.ribbon?.setHighlight(range)
  }

  /** Limit a ground-based fit so a raised summit stays in view above the selected road. */
  maxZoom(range: readonly [number, number], availableHeight: number) {
    const scene = this.scene
    if (!scene || availableHeight <= 0) return 16
    let peak = 0
    for (let i = range[0]; i <= range[1]; i++) {
      peak = Math.max(peak, this.vertices[i]?.top ?? 0)
    }
    if (peak === 0) return 16
    // Perspective at MapLibre's default field of view, allowing space for the road itself.
    const tilt = (this.map.getPitch() * Math.PI) / 180
    const camera = this.map.getCanvas().clientHeight * 1.5
    const metresPerPixel =
      peak * (Math.sin(tilt) / (availableHeight * 0.35) + Math.cos(tilt) / camera)
    return Math.min(16, Math.log2(1 / (metresPerPixel * scene.origin.scale * 512)))
  }

  /**
   * Update the selected ribbon while preserving the map camera.
   * @param data - A single aligned, drawable ride.
   * @param terrain - Whether to sample the underlying terrain.
   * @param factor - Multiplier for the displayed height differences.
   */
  sync(data: SampleData, terrain: boolean, factor: number) {
    if (data === this.data && terrain === this.terrain && factor === this.factor) return
    this.data = data
    this.factor = factor
    if (this.terrain !== terrain) {
      this.terrain = terrain
      this.unwatchTerrain?.()
      this.unwatchTerrain = terrain ? watchTerrain(this.map, () => this.draw()) : undefined
    }
    this.draw()
  }

  private draw() {
    if (!this.data) return
    const scene = makeScene(
      this.data,
      'elevation',
      this.terrain ? (p) => this.map.queryTerrainElevation([p.lng, p.lat]) ?? 0 : undefined,
      this.factor,
    )
    this.vertices = []
    for (const path of scene.paths) {
      for (const v of path) {
        if (v.sourceIndex !== undefined) this.vertices[v.sourceIndex] = v
      }
    }
    if (this.ribbon) this.ribbon.update(scene, false)
    else {
      this.ribbon = new RibbonLayer(scene, false, this.onFrame, 'elevation-ribbon')
      this.map.addLayer(this.ribbon)
    }
  }

  /** Stop pending terrain redraws and release the custom layer. */
  dispose() {
    this.unwatchTerrain?.()
    this.unwatchTerrain = undefined
    this.terrain = false
    this.data = null
    this.vertices = []
    if (this.ribbon && this.map.getLayer(this.ribbon.id)) this.map.removeLayer(this.ribbon.id)
    this.ribbon = null
  }
}
