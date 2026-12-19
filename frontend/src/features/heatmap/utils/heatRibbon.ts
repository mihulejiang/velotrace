import type { Map as MapLibreMap } from 'maplibre-gl'
import { toRaw } from 'vue'
import { haversineMeters } from '@/features/activities/utils/map3d'
import type { HeatmapTrack } from '../types'
import { heatGrid, packCoordinates, type HeatGrid, type HeatRequest } from './heatGrid'
import { heatGridLevel } from './heatLines3d'
import { makeScene, project, type Scene, type TracePoint } from '@/utils/rideRibbon/geometry'
import { RibbonLayer, watchTerrain } from '@/utils/rideRibbon/ribbon'

export { heatGradient } from '@/utils/rideRibbon/heatColor'

interface Display {
  terrain: boolean
  factor: number
  opacity?: number
  selectedIds: readonly string[]
}

function buildScene(tracks: readonly HeatmapTrack[], { runs, maxCount }: HeatGrid, level: number) {
  const paths: TracePoint[][] = []
  let distanceM = 0
  for (const { coordinates, count, trackIndex } of runs) {
    const trackId = tracks[trackIndex]!.id
    const path: TracePoint[] = []
    for (let i = 0; i < coordinates.length; i += 2) {
      const lng = coordinates[i]!,
        lat = coordinates[i + 1]!
      const prev = path[path.length - 1]
      if (prev) distanceM += haversineMeters(prev.lat, prev.lng, lat, lng)
      path.push({ lng, lat, trackId, distanceM, value: count })
    }
    if (path.length > 1) paths.push(path)
  }
  if (!paths.length) return null
  const scene = makeScene({ paths, min: 1, max: maxCount, distanceM, heatGridLevel: level }, 'heat')
  return { scene, maxCount }
}

interface Point {
  x: number
  y: number
}

function side(a: Point, b: Point, x: number, y: number) {
  return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)
}

function inside(a: Point, b: Point, c: Point, x: number, y: number) {
  const s = side(a, b, x, y),
    t = side(b, c, x, y),
    r = side(c, a, x, y)
  return (
    ((s >= 0 && t >= 0 && r >= 0) || (s <= 0 && t <= 0 && r <= 0)) &&
    (s !== 0 || t !== 0 || r !== 0)
  )
}

function distanceSquared(a: Point, b: Point, x: number, y: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return (a.x + dx * t - x) ** 2 + (a.y + dy * t - y) ** 2
}

// Build the screen triangles only on pointer input, once for each rendered camera.
function screenPaths(layer: RibbonLayer, matrix: Float32Array, width: number, height: number) {
  return layer.scene.paths.map((path) =>
    layer.visiblePath(path).map((p) => {
      const top = p.ground + (p.top - p.ground) * layer.heightScale
      const a = project(matrix, { x: p.x, y: p.y, top }, width, height, layer.globe)
      const b = project(matrix, { x: p.x, y: p.y, top: p.ground }, width, height, layer.globe)
      if (!a || !b) return null
      const depth = a.depth
      return { a, b, depth, count: p.value, id: p.trackId! }
    }),
  )
}

/** Multi-ride heat rendering, cached by the active rides and whole grid zoom. */
export class HeatRibbon {
  private layer?: RibbonLayer
  private rides: readonly HeatmapTrack[] = []
  private cache = new Map<number, ReturnType<typeof buildScene>>()
  private terrain = false
  private selected = new Set<string>()
  private stopTerrain: () => void
  private projected?: { matrix: Float32Array; paths: ReturnType<typeof screenPaths> }

  private worker?: Worker
  private sent?: readonly HeatmapTrack[]
  private busy = false
  private level = 0
  private options!: Display
  private maximum = 0
  private pending = false

  constructor(
    private map: MapLibreMap,
    private ready?: (maximum: number) => void,
    private onTip?: (point: Point | null) => void,
  ) {
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./heatWorker.ts', import.meta.url), { type: 'module' })
        this.worker.onerror = () => this.fallback()
        this.worker.onmessageerror = () => this.fallback()
      } catch {
        // Embedded WebViews may not support module workers. Use the same grid calculation inline.
      }
    }
    this.stopTerrain = watchTerrain(map, () => {
      if (this.layer && this.terrain && this.updateGround(this.layer.scene)) {
        this.layer.update(this.layer.scene, true)
      }
    })
  }

  private updateGround(scene: Scene) {
    let changed = false
    for (const path of scene.paths) {
      for (const p of path) {
        const z = this.terrain ? (this.map.queryTerrainElevation([p.lng, p.lat]) ?? 0) : 0
        if (z === p.ground) continue
        p.top += z - p.ground
        p.ground = z
        changed = true
      }
    }
    return changed
  }

  /** While a job is running only keep the latest requested ride set and zoom. */
  get loading() {
    return this.pending
  }

  private fallback() {
    this.stopWorker()
    if (this.pending) this.build()
  }

  private stopWorker() {
    if (this.worker) {
      this.worker.onmessage = this.worker.onmessageerror = this.worker.onerror = null
      this.worker.terminate()
    }
    this.worker = undefined
    this.sent = undefined
    this.busy = false
  }

  private build() {
    if (this.busy) return
    const { rides, level, worker } = this
    const tracks =
      this.sent === rides ? undefined : rides.map((t) => packCoordinates(t.points, t.breaks))
    const complete = (grid: HeatGrid) => {
      this.busy = false
      if (!this.pending) return
      if (rides !== this.rides || level !== this.level) {
        this.build()
        return
      }
      const built = buildScene(rides, grid, level)
      if (this.cache.size >= 2) this.cache.delete(this.cache.keys().next().value!)
      this.cache.set(level, built)
      this.pending = false
      this.maximum = this.draw(built)
      this.ready?.(this.maximum)
    }
    if (!worker) {
      complete(heatGrid(tracks!, level))
      return
    }
    this.busy = true
    this.sent = rides
    worker.onmessage = (event: MessageEvent<HeatGrid>) => complete(event.data)
    const message: HeatRequest = { level, tracks }
    try {
      worker.postMessage(message, tracks?.map((t) => t.buffer) ?? [])
    } catch {
      this.fallback()
    }
  }

  /**
   * Update the target grid while keeping the previous camera level on screen.
   * @param tracks - Current filter and timeline subset.
   * @param options - Display settings, independent of the ride grid.
   * @returns The visible maximum until the next grid is ready.
   */
  sync(tracks: readonly HeatmapTrack[], options: Display): number {
    const rides = toRaw(tracks).map((t) => toRaw(t))
    if (rides.length !== this.rides.length || rides.some((ride, i) => this.rides[i] !== ride)) {
      // An advancing timeline can retain its visible prefix. Never show a filtered-out ride.
      const included = new Set(rides)
      if (this.worker && this.rides.some((ride) => !included.has(ride))) {
        this.remove()
        this.maximum = 0
      }
      this.rides = rides
      this.cache.clear()
    }
    this.options = options
    this.level = heatGridLevel(this.map.getZoom())
    const built = rides.length ? this.cache.get(this.level) : null
    this.pending = built === undefined
    if (built === undefined) this.build()
    else this.maximum = this.draw(built)
    return this.maximum
  }

  private draw(built: ReturnType<typeof buildScene>) {
    if (!built) {
      this.remove()
      return 0
    }
    const { rides, options } = this
    const { scene, maxCount } = built
    const different = this.layer?.scene !== scene
    const resample = different || this.terrain !== options.terrain
    this.terrain = options.terrain
    const moved = resample && this.updateGround(scene)
    if (!this.layer) {
      this.layer = new RibbonLayer(
        scene,
        true,
        () => this.onTip?.(this.layer?.tip ?? null),
        'heat-ribbon',
      )
      this.map.addLayer(this.layer)
    } else if (different || moved) {
      this.layer.update(scene, true)
    }
    this.selected = new Set(options.selectedIds.filter((id) => rides.some((t) => t.id === id)))
    this.layer.setHeatStyle(options.factor, [...this.selected], maxCount, options.opacity)
    return maxCount
  }

  /** Move the current ride's endpoint without recounting cells or re-uploading geometry. */
  reveal(id: string | null, fraction: number) {
    this.layer?.reveal(id, fraction)
  }

  /**
   * Hit-test the same two triangles as the GPU, including the crest and the footprint.
   * @param x - Horizontal CSS pixel within the canvas.
   * @param y - Vertical CSS pixel within the canvas.
   * @param threshold - Additional edge tolerance in CSS pixels.
   * @param hits - On click, collect rides that overlap the nearest wall.
   * @returns The picked ride and its original count, or null off the ribbons.
   */
  pick(
    x: number,
    y: number,
    threshold: number,
    hits?: Set<string>,
  ): { id: string; count: number } | null {
    const layer = this.layer
    if (!layer?.matrix) return null
    if (this.projected?.matrix !== layer.matrix) {
      const { clientWidth, clientHeight } = this.map.getCanvas()
      this.projected = {
        matrix: layer.matrix,
        paths: screenPaths(layer, layer.matrix, clientWidth, clientHeight),
      }
    }
    const distances = hits && new Map<string, number>()
    let bestDistance = threshold ** 2
    let bestDepth = Infinity
    let picked: { id: string; count: number } | null = null
    for (const path of this.projected.paths) {
      for (let i = 1; i < path.length; i++) {
        const p = path[i - 1],
          q = path[i]
        if (!p || !q) continue
        const { a, b } = p,
          { a: c, b: d } = q
        if (
          x + threshold < Math.min(a.x, b.x, c.x, d.x) ||
          x - threshold > Math.max(a.x, b.x, c.x, d.x) ||
          y + threshold < Math.min(a.y, b.y, c.y, d.y) ||
          y - threshold > Math.max(a.y, b.y, c.y, d.y)
        )
          continue
        const dist =
          inside(a, b, d, x, y) || inside(a, c, d, x, y)
            ? 0
            : Math.min(distanceSquared(a, c, x, y), distanceSquared(b, d, x, y))
        if (distances && dist <= threshold ** 2 && dist < (distances.get(p.id) ?? Infinity)) {
          distances.set(p.id, dist)
        }
        if (dist > bestDistance) continue
        if (dist === bestDistance && picked) {
          const selected = this.selected.has(p.id)
          if (selected !== this.selected.has(picked.id) ? !selected : p.depth >= bestDepth) continue
        }
        bestDistance = dist
        bestDepth = p.depth
        picked = { id: p.id, count: p.count }
      }
    }
    // A finger can miss a narrow wall. Nearby parallel routes aren't necessarily overlaps.
    if (hits && distances && picked) {
      const limit = (Math.sqrt(bestDistance) + 1.5) ** 2
      for (const [id, distance] of distances) if (distance <= limit) hits.add(id)
    }
    return picked
  }

  private remove() {
    if (this.layer && this.map.getLayer(this.layer.id)) this.map.removeLayer(this.layer.id)
    this.layer = undefined
    this.projected = undefined
  }

  /** Release map handlers, WebGL resources and level caches. */
  dispose() {
    this.pending = false
    this.stopWorker()
    this.stopTerrain()
    this.remove()
    this.cache.clear()
    this.rides = []
  }
}
