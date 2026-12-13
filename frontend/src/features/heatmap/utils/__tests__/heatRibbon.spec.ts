import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import type { Map as MapLibreMap, CustomRenderMethodInput } from 'maplibre-gl'
import type { HeatmapTrack } from '../../types'
import { HeatRibbon, heatGradient } from '../heatRibbon'
import { makeScene, project, type Vertex } from '@/utils/rideRibbon/geometry'
import { RibbonLayer } from '@/utils/rideRibbon/ribbon'
import { elevationRamp, heatLegend, heatRgb } from '@/utils/rideRibbon/heatColor'

const options = { terrain: false, factor: 1, selectedIds: [] }
function ride(id: string, lat: number): HeatmapTrack {
  return {
    id,
    name: id,
    activityType: 'ride',
    startTime: null,
    timezone: null,
    distance: 1000,
    elevationGain: null,
    totalTimerTime: null,
    averageSpeed: null,
    averageHr: null,
    averagePower: null,
    points: [
      [116.3, lat],
      [116.31, lat],
    ],
  }
}

function harness(ready?: (count: number) => void) {
  let layer: RibbonLayer | undefined
  let zoom = 12
  const events = new Map<string, (e: { sourceId: string; sourceDataType: string }) => void>()
  const uniforms = vi.fn<(name: string, v: number) => void>()
  const vectors = vi.fn<(name: string, x: number, y: number, z: number) => void>()
  const upload = vi.fn<(target: number, data: Float32Array) => void>()
  const masks: [color: boolean, depth: boolean][] = []
  let color = true
  let depth = true
  const gl = new Proxy(
    {
      colorMask: (enabled: boolean) => {
        color = enabled
      },
      depthMask: (enabled: boolean) => {
        depth = enabled
      },
      drawArrays: () => masks.push([color, depth]),
      uniform1f: uniforms,
      uniform1i: uniforms,
      uniform3f: vectors,
      bufferData: upload,
      getUniformLocation: (_: unknown, k: string) => k,
    },
    {
      get: (target, name: string) => Reflect.get(target, name) ?? (() => true),
    },
  ) as unknown as WebGL2RenderingContext
  const map = {
    on: (name: string, handler: (e: { sourceId: string; sourceDataType: string }) => void) =>
      events.set(name, handler),
    off: (name: string) => events.delete(name),
    getLayer: () => layer,
    addLayer: (l: RibbonLayer) => {
      layer = l
      l.onAdd(map as unknown as MapLibreMap, gl)
    },
    removeLayer: () => {
      layer?.onRemove(map as unknown as MapLibreMap, gl)
      layer = undefined
    },
    triggerRepaint: vi.fn<() => void>(),
    getZoom: () => zoom,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
    queryTerrainElevation: vi.fn<() => number>(() => 25),
  }
  const renderer = new HeatRibbon(map as unknown as MapLibreMap, ready)
  function render() {
    const { x, y, scale } = layer!.scene.origin
    // One metre contributes 0.3 px to the screen, with height visible along y.
    const k = 0.001 / scale
    const matrix = [0.75 * k, 0, 0, 0, 0, -k, 0, 0, 0, k, 0, 0, -0.75 * k * x, k * y, 0, 1]
    layer!.render(gl, {
      defaultProjectionData: { mainMatrix: matrix },
    } as unknown as CustomRenderMethodInput)
    return layer!
  }
  return {
    renderer,
    map,
    render,
    upload,
    masks,
    uniforms,
    vectors,
    events,
    setZoom: (value: number) => {
      zoom = value
    },
  }
}

class GridWorker {
  static instance: GridWorker
  onmessage?: (event: MessageEvent) => void
  onerror?: (event: ErrorEvent) => void
  postMessage = vi.fn<(payload: unknown, transfer: Transferable[]) => void>()
  terminate = vi.fn<() => void>()
  constructor() {
    GridWorker.instance = this
  }
  reply() {
    this.onmessage?.(
      new MessageEvent('message', {
        data: {
          maxCount: 1,
          runs: [{ trackIndex: 0, count: 1, coordinates: new Float64Array([116, 40, 116.01, 40]) }],
        },
      }),
    )
  }
}
afterEach(() => vi.unstubAllGlobals())
describe('heat ribbon worker', () => {
  it('transfers coordinates, coalesces rapid changes and ignores obsolete and disposed results', () => {
    vi.stubGlobal('Worker', GridWorker)
    const ready = vi.fn<(count: number) => void>()
    const { renderer, map, render, setZoom } = harness(ready)
    const a = ride('a', 40),
      b = ride('b', 40),
      c = ride('c', 40)
    renderer.sync([a], options)
    const worker = GridWorker.instance
    expect(map.getLayer()).toBeUndefined()
    expect(worker.postMessage.mock.calls[0]![1][0]).toBeInstanceOf(ArrayBuffer)
    renderer.sync([b], options)
    renderer.sync([c], options)
    expect(worker.postMessage).toHaveBeenCalledOnce()
    worker.reply()
    expect(ready).not.toHaveBeenCalled()
    expect(worker.postMessage).toHaveBeenCalledTimes(2)
    worker.reply()
    expect(ready).toHaveBeenCalledWith(1)
    const current = render().scene
    expect(current.paths[0]![0]!.trackId).toBe('c')
    setZoom(11)
    renderer.sync([c], options)
    expect(render().scene).toBe(current)
    expect(worker.postMessage.mock.calls[2]![1]).toHaveLength(0)
    setZoom(12)
    renderer.sync([c], options)
    worker.reply()
    expect(render().scene).toBe(current)
    setZoom(10)
    renderer.sync([c], options)
    renderer.dispose()
    worker.reply()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(map.getLayer()).toBeUndefined()
  })
  it('renders the latest rides inline if a worker cannot load', () => {
    vi.stubGlobal('Worker', GridWorker)
    const ready = vi.fn<(count: number) => void>()
    const { renderer, render } = harness(ready)
    renderer.sync([ride('old', 40)], options)
    renderer.sync([ride('a', 40), ride('b', 40)], options)
    GridWorker.instance.onerror!(new ErrorEvent('error'))
    expect(ready).toHaveBeenCalledWith(2)
    expect(render().scene.paths[0]![0]!.trackId).toBe('a')
  })
})

describe('3D ribbon gradients', () => {
  it('resolves the front wall before blending and keeps dimmed rides out of its depth mask', () => {
    const { renderer, render, masks } = harness()
    renderer.sync([ride('first', 40), ride('second', 40)], { ...options, selectedIds: ['first'] })
    render()
    expect(masks).toEqual([
      [false, true],
      [true, false],
      [true, false],
      [true, false],
      [true, false],
    ])
  })

  it('keeps the heat colours and crosses each interior stop at a continuous rate', () => {
    const delta = 0.0001
    for (const [stop, rgb] of [
      [0.36, [192, 89, 244]],
      [0.5, [255, 77, 121]],
      [0.74, [255, 119, 71]],
    ] as const) {
      expect(heatRgb(stop)).toEqual(rgb)
      const left = heatRgb(stop - delta)
      const right = heatRgb(stop + delta)
      rgb.forEach((v, i) => {
        expect(Math.abs(v - left[i]! - (right[i]! - v))).toBeLessThan(0.001)
      })
    }
  })

  it('keeps the elevation midpoint moving from cyan to gold without overshooting green', () => {
    const middle = (elevationRamp.length - 1) / 2
    expect(elevationRamp[0]).toBe('#0abfc9')
    expect(elevationRamp[middle]).toBe('#70ffa1')
    expect(elevationRamp[elevationRamp.length - 1]).toBe('#ffd154')
    const reds = elevationRamp.map((color) => parseInt(color.slice(1, 3), 16))
    expect(reds[middle + 1]! - reds[middle - 1]!).toBeLessThan(40)
    expect(reds[middle + 1]! - reds[middle - 1]!).toBeGreaterThan(10)
  })

  it('scales the elevation contour with zoom without displacing the recorded summits', () => {
    const { map, render, setZoom, uniforms, upload } = harness()
    const path = [
      { lng: 116, lat: 40, distanceM: 0, value: 10 },
      { lng: 116.01, lat: 40, distanceM: 850, value: 200 },
    ]
    const scene = makeScene({ paths: [path], min: 10, max: 200, distanceM: 850 }, 'elevation')
    map.addLayer(new RibbonLayer(scene, false))
    const width = (zoom: number) => {
      setZoom(zoom)
      uniforms.mockClear()
      expect(render().heightScale).toBe(1)
      return uniforms.mock.calls.find(([name]) => name === 'edgeWidth')![1]
    }
    const overview = width(8)
    const city = width(10)
    expect(city).toBeGreaterThan(overview)
    expect(width(12)).toBeGreaterThan(city)
    expect(upload).toHaveBeenCalledOnce()
  })

  it('uses the immediate edges around a tight switchback and interpolates the tip level', () => {
    const { map, render, upload, uniforms } = harness()
    const points = [
      [116, 40],
      [116.1, 40],
      [116.1001, 40],
      [116.1001, 40.0001],
      [116, 40],
    ] as const
    const path = points.map(([lng, lat], i) => ({
      lng,
      lat,
      distanceM: [0, 8500, 8510, 8520, 17020][i]!,
      value: i,
      trackId: 'hill',
    }))
    const scene = makeScene({ paths: [path], min: 0, max: 4, distanceM: 17020 }, 'elevation')
    const layer = new RibbonLayer(scene, false)
    map.addLayer(layer)
    render()
    const vertices = upload.mock.calls[0]![1]
    const corner = 2 * 32
    expect(vertices[corner + 4]).toBeGreaterThan(0)
    expect(vertices[corner + 5]).toBeCloseTo(0)
    expect(vertices[corner + 12]).toBeCloseTo(0)
    expect(vertices[corner + 13]).toBeLessThan(0)
    // The route returns to the same coordinates at a different altitude.
    expect(vertices[4]).toBe(0)
    expect(vertices[5]).toBe(0)
    expect(vertices[4 * 32 + 12]).toBe(0)
    // Centreline endpoints stay fixed when the round caps extend past them.
    expect(Array.from(vertices.slice(corner + 8, corner + 12))).toEqual([0.5, 0.25, 8500, 8510])
    layer.reveal('hill', 8505 / 17020)
    render()
    const visible = layer.visiblePath(scene.paths[0]!)
    expect(visible[visible.length - 1]!.level).toBeCloseTo(0.375)
    expect(uniforms).toHaveBeenCalledWith('tipLevel', expect.closeTo(0.375))
    expect(upload).toHaveBeenCalledOnce()
  })
})

describe('heat ribbon', () => {
  it('accepts empty and stationary rides and removes the layer and terrain listeners', () => {
    const { renderer, map, events } = harness()
    const isolated = ride('isolated', 40)
    isolated.points = [
      [116, 40],
      [116, 40],
    ]
    expect(renderer.sync([isolated], options)).toBe(0)
    expect(map.getLayer()).toBeUndefined()
    renderer.sync([ride('a', 40)], options)
    expect(map.getLayer()).toBeDefined()
    expect(renderer.sync([], options)).toBe(0)
    expect(map.getLayer()).toBeUndefined()
    renderer.dispose()
    expect(events.size).toBe(0)
  })
  it('keeps matching rides distinct, including contiguous endpoints, and never bridges GPS breaks', () => {
    const { renderer, render } = harness()
    const a = ride('a', 40)
    a.points.push([118, 40], [118.002, 40])
    const b = ride('b', 40)
    b.points = [
      [118.002, 40],
      [118.004, 40],
    ]
    renderer.sync([a, b], options)
    expect(render().scene.paths.map((p) => p[0]!.trackId)).toEqual(['a', 'a', 'b'])
  })
  it('anchors the trail to the moving crest and resets its metre offsets after each GPS gap', () => {
    const { renderer, render, upload, vectors, uniforms, setZoom } = harness()
    const current = ride('current', 40)
    current.points.push([118, 40], [118.01, 40])
    renderer.sync([ride('prior', 41), current], options)
    renderer.reveal('current', 0.75)
    const [prior, beforeGap, afterGap] = render().scene.paths
    const offset = prior!.length + beforeGap!.length
    const distance = afterGap![afterGap!.length - 1]!.distanceM - afterGap![0]!.distanceM
    const data = upload.mock.calls[0]![1]
    expect(data[offset * 32 + 11]).toBe(0)
    expect(data[offset * 32 + 10]).toBe(0)
    expect(data[(offset + 1) * 32 + 10]).toBe(0)
    expect(data[(offset + afterGap!.length - 1) * 32 + 10]).toBeCloseTo(
      afterGap![afterGap!.length - 2]!.distanceM - afterGap![0]!.distanceM,
      2,
    )
    expect(data[(offset + afterGap!.length - 1) * 32 + 11]).toBeCloseTo(distance, 2)
    expect(vectors).toHaveBeenCalledWith(
      'trail',
      offset,
      expect.closeTo(distance / 2),
      expect.any(Number),
    )
    const length = vectors.mock.lastCall![3]
    expect(length).toBeGreaterThan(0)
    expect(length).toBeLessThan(distance / 2)
    setZoom(18)
    render()
    expect(vectors.mock.lastCall![3]).toBeLessThan(length)
    renderer.reveal('current', 0.2)
    render()
    expect(vectors.mock.lastCall![1]).toBe(prior!.length)
    renderer.reveal(null, 1)
    render()
    expect(uniforms).toHaveBeenCalledWith('tipPair', -1)
    expect(upload).toHaveBeenCalledOnce()
  })
  it('reduces height gently at city scale and preserves detail and the height control', () => {
    const { renderer, render, setZoom, upload } = harness()
    renderer.sync([ride('a', 40)], { ...options, factor: 1.5 })
    setZoom(8)
    expect(render().heightScale).toBeCloseTo(1.5 * 0.85)
    setZoom(10)
    expect(render().heightScale).toBeCloseTo(1.5 * 0.925)
    setZoom(12)
    expect(render().heightScale).toBeCloseTo(1.5)
    expect(upload).toHaveBeenCalledOnce()
  })
  it('draws and picks only the travelled part without rebuilding the scene', () => {
    const { renderer, render, upload } = harness()
    renderer.sync([ride('a', 40)], options)
    renderer.reveal('a', 0.25)
    const layer = render()
    const path = layer.scene.paths[0]!
    const start = project(layer.matrix!, path[0]!, 800, 600)!
    const end = project(layer.matrix!, path[path.length - 1]!, 800, 600)!
    const x = (f: number) => start.x + (end.x - start.x) * f
    expect(layer.tip?.x).toBeCloseTo(x(0.25), 1)
    expect(renderer.pick(x(0.2), start.y, 1)?.id).toBe('a')
    expect(renderer.pick(x(0.6), start.y, 1)).toBeNull()
    renderer.reveal('a', 0.7)
    render()
    expect(renderer.pick(x(0.6), start.y, 1)?.id).toBe('a')
    renderer.reveal(null, 1)
    render()
    expect(layer.tip).toBeNull()
    expect(renderer.pick(x(0.95), start.y, 1)?.id).toBe('a')
    expect(upload).toHaveBeenCalledOnce()
  })
  it('sends both incident edges at a tight turn and the same pair at the closing seam', () => {
    const { renderer, render, upload } = harness()
    const route = ride('corner', 40)
    route.points = [
      [116, 40],
      [116.0002, 40],
      [116.0002, 40.0002],
      [116, 40.0002],
      [116, 40],
    ]
    renderer.sync([route], options)
    const path = render().scene.paths[0]!
    const vertices = upload.mock.calls[0]![1]
    const edge = (i: number, offset: number) => vertices[i * 32 + offset]!
    const last = path.length - 1
    expect(vertices.length).toBe(path.length * 32)
    for (const offset of [4, 5, 12, 13]) expect(edge(0, offset)).toBe(edge(last, offset))
    expect(edge(1, 4)).toBeGreaterThan(0)
    expect(edge(1, 5)).toBeCloseTo(0)
    expect(edge(1, 12)).toBeCloseTo(0)
    expect(edge(1, 13)).toBeLessThan(0)
  })

  it('can fade the three heat passes without changing the colours or re-uploading geometry', () => {
    const { renderer, render, upload, uniforms } = harness()
    const tracks = [ride('heat', 40)]
    renderer.sync(tracks, { ...options, opacity: 1 })
    render()
    expect(uniforms).toHaveBeenCalledWith('layerAlpha', 1)
    uniforms.mockClear()
    renderer.sync(tracks, { ...options, opacity: 0.35 })
    render()
    expect(uniforms).toHaveBeenCalledWith('layerAlpha', 0.35)
    expect(upload).toHaveBeenCalledOnce()
  })
  it('uses the square-root range of the visible grid for overlap without dimming an isolated selection', () => {
    const { renderer, render, uniforms, upload } = harness()
    const tracks = ['a', 'b', 'c', 'd'].map((id) => ride(id, 40))
    expect(renderer.sync(tracks, options)).toBe(4)
    render()
    expect(uniforms).toHaveBeenCalledWith('heatSpread', 1)
    uniforms.mockClear()
    renderer.sync(tracks, { ...options, selectedIds: ['a'] })
    render()
    expect(uniforms).toHaveBeenCalledWith('heatSpread', 0)
    expect(upload).toHaveBeenCalledOnce()
    uniforms.mockClear()
    renderer.sync(tracks.slice(0, 1), options)
    render()
    expect(uniforms).toHaveBeenCalledWith('heatSpread', 0)
  })
  it('narrows the glow at city scale without uploading the buffer again', () => {
    const { renderer, render, setZoom, uniforms, upload } = harness()
    renderer.sync([ride('first', 40)], options)
    setZoom(8)
    render()
    expect(uniforms).toHaveBeenCalledWith('edgeWidth', 8)
    setZoom(8.1)
    uniforms.mockClear()
    render()
    const width = uniforms.mock.calls.find(([name]) => name === 'edgeWidth')![1]
    expect(width).toBeGreaterThan(8)
    expect(width).toBeLessThan(8.1)
    setZoom(12)
    render()
    expect(uniforms).toHaveBeenCalledWith('edgeWidth', 20)
    expect(upload).toHaveBeenCalledTimes(1)
  })
  it('keeps the same buffer across selection, height and sub-level zoom changes', () => {
    const { renderer, render, upload, setZoom, uniforms } = harness()
    const tracks = [ride('first', 40), ride('second', 40.001)]
    renderer.sync(tracks, options)
    const layer = render()
    setZoom(12.7)
    renderer.sync(reactive(tracks), options)
    render()
    renderer.sync([...tracks], { ...options, selectedIds: ['second'], factor: 1.5 })
    render()
    expect(upload).toHaveBeenCalledTimes(1)
    expect(uniforms).toHaveBeenCalledWith('opacity', expect.closeTo(0.16))
    expect(uniforms).toHaveBeenCalledWith('opacity', 1)
    const height = layer.heightScale
    setZoom(17)
    render()
    expect(layer.heightScale).toBeLessThan(height)
    setZoom(12)
    renderer.sync(tracks.slice(1), options)
    expect(render().scene.paths).toHaveLength(1)
    expect(upload).toHaveBeenCalledTimes(2)
  })
  it('picks either the crest or the inside of a projected wall, preferring a selected overlapping ride', () => {
    const { renderer, render } = harness()
    expect(renderer.sync([ride('a', 40), ride('b', 40)], { ...options, selectedIds: ['b'] })).toBe(
      2,
    )
    const layer = render()
    const path = layer.scene.paths[0]!
    const point = path[Math.floor(path.length / 2)]!
    for (const t of [1, 0.5]) {
      const top = point.ground + (point.top - point.ground) * layer.heightScale * t
      const pos = project(layer.matrix!, { ...point, top }, 800, 600)!
      const hits = new Set<string>()
      expect(renderer.pick(pos.x, pos.y, 1, hits)).toEqual({ id: 'b', count: 2 })
      expect(hits).toEqual(new Set(['a', 'b']))
    }
    expect(renderer.pick(0, 0, 1)).toBeNull()
  })
  it('does not label a neighbouring wall inside the touch tolerance as an overlap', () => {
    const { renderer, render } = harness()
    renderer.sync([ride('a', 40), ride('b', 40.00035)], options)
    const layer = render()
    const path = layer.scene.paths[0]!
    const point = path[Math.floor(path.length / 2)]!
    const pos = project(layer.matrix!, { ...point, top: point.ground }, 800, 600)!
    const hits = new Set<string>()
    renderer.pick(pos.x, pos.y, 18, hits)
    expect([...hits]).toEqual(['a'])
  })
  it('does not pick removed rides before a replacement scene has rendered', () => {
    const { renderer, render } = harness()
    renderer.sync([ride('previous', 40)], options)
    render()
    expect(renderer.pick(400, 300, 2)?.id).toBe('previous')
    renderer.sync([ride('new', 39)], options)
    expect(renderer.pick(400, 300, 2)).toBeNull()
    render()
    expect(renderer.pick(400, 300, 2)?.id).toBe('new')
  })
  it('keeps the paused tip on its strip when terrain arrives after a GPS break', () => {
    const { renderer, render, map, events } = harness()
    const a = ride('a', 40)
    a.points.push([118, 40], [118.01, 40])
    renderer.sync([a], { ...options, terrain: true })
    renderer.reveal('a', 0.25)
    const layer = render()
    const next = layer.scene.paths[1]!
    expect(layer.visiblePath(next)).toHaveLength(0)
    map.queryTerrainElevation.mockReturnValue(80)
    const event = { sourceId: 'terrain-dem', sourceDataType: 'content' }
    events.get('sourcedata')!(event)
    events.get('idle')!(event)
    expect(render().tip).not.toBeNull()
    expect(layer.visiblePath(next)).toHaveLength(0)
    renderer.reveal('a', 0.75)
    expect(layer.visiblePath(next).length).toBeGreaterThan(1)
  })
  it('refreshes terrain in batches only when elevation data arrives', () => {
    const { renderer, map, render, events } = harness()
    const tracks = [ride('a', 40)]
    renderer.sync(tracks, { ...options, terrain: true })
    expect(render().scene.paths[0]![0]!.ground).toBe(25)
    map.queryTerrainElevation.mockReturnValue(42)
    const event = { sourceId: 'terrain-dem', sourceDataType: 'content' }
    events.get('sourcedata')!({ ...event, sourceId: 'basemap' })
    events.get('idle')!(event)
    expect(render().scene.paths[0]![0]!.ground).toBe(25)
    events.get('sourcedata')!(event)
    events.get('idle')!(event)
    expect(render().scene.paths[0]![0]!.ground).toBe(42)
    renderer.sync(tracks, options)
    expect(render().scene.paths[0]![0]!.ground).toBe(0)
  })
  it('handles large collections without spreading all points into a function call', () => {
    const path = Array.from({ length: 140000 }, (_, i) => ({
      lng: 116 + i * 1e-7,
      lat: 40,
      value: 1,
      distanceM: i / 100,
    }))
    const scene = makeScene({ paths: [path], distanceM: 1400, min: 1, max: 1 }, 'heat')
    expect(scene.paths[0]).toHaveLength(path.length)
  })
  it('maps one ride to cool blue even with a changing maximum, preserving the accepted colour ramp', () => {
    expect(heatGradient(20)).toEqual(heatLegend)
    expect(heatGradient(1)).not.toEqual(heatGradient(2))
    expect(heatGradient(3)).not.toContain('NaN')
    const { renderer, render } = harness()
    renderer.sync([ride('a', 40), ride('b', 40), ride('c', 40.005)], options)
    const levels = render().scene.paths.map((p: Vertex[]) => p[0]!.level)
    expect(levels).toEqual([1, 1, Math.sqrt(1 / 20)])
  })
})

it('projects the moving tip and picking onto the front hemisphere and clips the far side', () => {
  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const globe = {
    origin: { x: 0.5, y: 0.5, scale: 1 },
    data: {
      mainMatrix: identity,
      clippingPlane: [0, 0, 1, -0.1],
      projectionTransition: 1,
    } as CustomRenderMethodInput['defaultProjectionData'],
  }
  const at = (x: number) => project(identity, { x, y: 0, top: 0 }, 200, 100, globe)
  expect(at(1 / 12)?.x).toBeCloseTo(150)
  expect(at(0.5)).toBeNull()
  globe.data.projectionTransition = 0.5
  expect(at(1 / 12)?.x).toBeCloseTo(100 + 50 * (0.5 + 1 / 12))
})
