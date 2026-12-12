import { computed, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Map as LibreMap } from 'maplibre-gl'

import { apiFetch } from '@/services/http'
import type { ActivityStream } from '@/features/activities/types'
import { useHeatElevation } from '../../composables/useHeatElevation'
import { buildHeatElevation } from '../heatElevation'
import { RideElevation } from '@/utils/rideRibbon/elevation'
import { RibbonLayer } from '@/utils/rideRibbon/ribbon'

vi.mock('@/features/auth/stores/auth', () => ({ useAuthStore: () => ({ isAuthenticated: true }) }))
vi.mock('@/services/http', async (original) => ({
  ...(await original<typeof import('@/services/http')>()),
  apiFetch: vi.fn<typeof apiFetch>(),
}))
const request = vi.mocked(apiFetch)
let wrapper: ReturnType<typeof mount> | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function streams(values: (number | null)[]): ActivityStream[] {
  return [
    {
      id: 'gps',
      streamType: 'map',
      hrZones: null,
      waypoints: values.map((_, i) => ({ lat: 40, lon: 116 + i * 0.001 })),
    },
    {
      id: 'elev',
      streamType: 'elevation',
      hrZones: null,
      waypoints: values.map((ele) => ({ ele })),
    },
  ]
}

function page(height: number) {
  return {
    items: streams([height, height + 10]).map((s) => ({
      id: s.id,
      stream_type: s.streamType,
      stream_waypoints: s.waypoints,
    })),
  }
}

function mountSelection() {
  const id = ref<string | null>(null)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let elevation!: ReturnType<typeof useHeatElevation>
  wrapper = mount(
    {
      setup() {
        elevation = useHeatElevation(computed(() => id.value))
        return () => null
      },
    },
    { global: { plugins: [[VueQueryPlugin, { queryClient }]] } },
  )
  return { id, ...elevation }
}

describe('heatmap elevation selection', () => {
  it('loads only the selected ride, clears on switch and ignores a late response', async () => {
    let finish!: (value: ReturnType<typeof page>) => void
    request
      .mockResolvedValueOnce(page(0))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      .mockResolvedValueOnce(page(220))
    const { id, data, loading, retry } = mountSelection()
    retry()
    expect(request).not.toHaveBeenCalled()
    id.value = 'first'
    await vi.waitFor(() => expect(data.value?.min).toBe(0))
    id.value = 'slow'
    await nextTick()
    expect(data.value).toBeNull()
    expect(loading.value).toBe(true)
    id.value = 'new'
    await vi.waitFor(() => expect(data.value?.min).toBe(220))
    expect(request.mock.calls.map(([url]) => url.split('?')[0])).toEqual([
      '/activities/first/streams',
      '/activities/slow/streams',
      '/activities/new/streams',
    ])
    expect(request.mock.calls[1]![1]?.signal?.aborted).toBe(true)
    finish(page(100))
    await nextTick()
    expect(data.value?.min).toBe(220)
    id.value = null
    await nextTick()
    expect(data.value).toBeNull()
    expect(loading.value).toBe(false)
  })

  it('reports failed loads and distinguishes an empty result after retry', async () => {
    request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [] })
    const { id, data, failed, retry } = mountSelection()
    id.value = 'retry'
    await vi.waitFor(() => expect(failed.value).toBe(true))
    retry()
    await vi.waitFor(() => expect(failed.value).toBe(false))
    expect(data.value).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('heatmap elevation paths', () => {
  it('preserves segment boundaries and excludes isolated points from the range', () => {
    const input = streams([-2, 0, 20, 30, null, 900, null, 32, 36])
    input[0]!.waypoints[2]!.segment_start = true
    const data = buildHeatElevation(input)!
    expect(data.paths.map((path) => path.map((p) => p.value))).toEqual([
      [-2, 0],
      [20, 30],
      [32, 36],
    ])
    expect(data.paths.map((path) => path.map((p) => p.sourceIndex))).toEqual([
      [0, 1],
      [2, 3],
      [7, 8],
    ])
    expect(data.min).toBe(-2)
    expect(data.max).toBe(36)
  })
  it('needs consecutive samples with GPS movement and elevation', () => {
    expect(buildHeatElevation([])).toBeNull()
    expect(buildHeatElevation(streams([10, 20]).slice(0, 1))).toBeNull()
    expect(buildHeatElevation(streams([1, null, 2]))).toBeNull()
    const stationary = streams([10, 20])
    stationary[0]!.waypoints[1]!.lon = 116
    expect(buildHeatElevation(stationary)).toBeNull()
  })
})

describe('heatmap elevation rendering', () => {
  it('updates one strip with terrain, preserves raw measurements and removes its listener', () => {
    type SourceEvent = { sourceId: string; sourceDataType: string }
    const events = new Map<string, (e: SourceEvent) => void>()
    const update = vi.spyOn(RibbonLayer.prototype, 'update').mockImplementation(function (
      this: RibbonLayer,
      scene,
    ) {
      this.scene = scene
    })
    const map = {
      on: (name: string, listener: (e: SourceEvent) => void) => events.set(name, listener),
      off: (name: string) => events.delete(name),
      getLayer: () => ({}),
      addLayer: vi.fn<(layer: RibbonLayer) => void>(),
      removeLayer: vi.fn<(id: string) => void>(),
      queryTerrainElevation: vi.fn<() => number>().mockReturnValue(0),
    }
    const layer = new RideElevation(map as unknown as LibreMap)
    const data = buildHeatElevation(streams([10, 20]))!
    layer.sync(data, false, 3)
    const path = layer.scene!.paths[0]!
    expect(path[1]!.top - path[0]!.top).toBeCloseTo(30)
    expect(path.map((p) => p.value)).toEqual([10, 20])
    const gpu = map.addLayer.mock.calls[0]![0]
    gpu.matrix = new Float32Array(16)
    gpu.matrix[15] = 1
    gpu.matrix[9] = 0.01
    expect(layer.projectSample(1, 800, 600)?.y).toBeCloseTo(300 * (1 - 0.01 * path[1]!.top), 3)
    expect(layer.projectSample(2, 800, 600)).toBeNull()
    expect(map.queryTerrainElevation).not.toHaveBeenCalled()
    layer.sync(data, true, 1)
    expect(events.size).toBe(2)
    map.queryTerrainElevation.mockReturnValue(50)
    const event = { sourceId: 'terrain-dem', sourceDataType: 'content' }
    events.get('sourcedata')!(event)
    events.get('idle')!(event)
    expect(layer.scene!.paths[0]![0]!.ground).toBe(50)
    expect(map.addLayer).toHaveBeenCalledOnce()
    expect(update).toHaveBeenCalledTimes(2)
    layer.dispose()
    expect(events.size).toBe(0)
    expect(map.removeLayer).toHaveBeenCalledOnce()
    expect(layer.scene).toBeNull()
    expect(layer.matrix).toBeNull()
  })
})
