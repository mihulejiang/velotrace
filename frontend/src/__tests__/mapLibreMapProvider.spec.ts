import { beforeEach, describe, expect, it, vi } from 'vitest'

type StyleLoadHandler = () => void

type SourceMock = { setData: ReturnType<typeof vi.fn<(data: unknown) => void>> }

const mapState = vi.hoisted(() => ({
  instances: [] as Array<{
    options: Record<string, unknown>
    styleLoadHandlers: StyleLoadHandler[]
    sources: Map<string, SourceMock>
    addControl: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
    addSource: ReturnType<typeof vi.fn<(id: string, spec: unknown) => SourceMock>>
    addLayer: ReturnType<typeof vi.fn<(spec: unknown) => void>>
    getSource: ReturnType<typeof vi.fn<(id: string) => SourceMock | undefined>>
    fitBounds: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
    jumpTo: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
    resize: ReturnType<typeof vi.fn<() => void>>
    remove: ReturnType<typeof vi.fn<() => void>>
  }>,
  loadMock: vi.fn<() => Promise<unknown>>(),
}))

vi.mock('@/features/activities/utils/map3d', () => ({
  loadMapLibre: mapState.loadMock,
}))

import { setMapProvider, useMapProvider } from '@/composables/useMapProvider'
import {
  boundsOf,
  buildRasterStyle,
  createMapLibreMapProvider,
  expandTileTemplates,
  toLngLats,
  transformTileRequest,
} from '@/providers/mapLibreMapProvider'

function createMockMapLibreNamespace() {
  class MockMap {
    options: Record<string, unknown>
    styleLoadHandlers: StyleLoadHandler[] = []
    sources = new Map<string, SourceMock>()
    addControl = vi.fn<(...args: unknown[]) => void>()
    addSource = vi.fn<(id: string, spec: unknown) => SourceMock>((id: string) => {
      const source: SourceMock = { setData: vi.fn<(data: unknown) => void>() }
      this.sources.set(id, source)
      return source
    })
    addLayer = vi.fn<(spec: unknown) => void>()
    getSource = vi.fn<(id: string) => SourceMock | undefined>((id: string) => this.sources.get(id))
    fitBounds = vi.fn<(...args: unknown[]) => void>()
    jumpTo = vi.fn<(...args: unknown[]) => void>()
    resize = vi.fn<() => void>()
    remove = vi.fn<() => void>()

    constructor(options: Record<string, unknown>) {
      this.options = options
      mapState.instances.push(this)
    }

    on(event: string, handler: StyleLoadHandler) {
      if (event === 'style.load') {
        this.styleLoadHandlers.push(handler)
      }
    }
  }

  class MockNavigationControl {
    options: Record<string, unknown>
    constructor(options: Record<string, unknown> = {}) {
      this.options = options
    }
  }

  class MockAttributionControl {
    options: Record<string, unknown>
    constructor(options: Record<string, unknown> = {}) {
      this.options = options
    }
  }

  return {
    Map: MockMap,
    NavigationControl: MockNavigationControl,
    AttributionControl: MockAttributionControl,
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  mapState.instances.length = 0
  mapState.loadMock.mockReset()
  mapState.loadMock.mockResolvedValue(createMockMapLibreNamespace())
})

describe('toLngLats', () => {
  it('converts geo points to [lng, lat] tuples preserving order', () => {
    expect(
      toLngLats([
        { lat: 1, lng: 2 },
        { lat: 3, lng: 4 },
      ]),
    ).toEqual([
      [2, 1],
      [4, 3],
    ])
  })

  it('returns an empty array when there are no points', () => {
    expect(toLngLats([])).toEqual([])
  })
})

describe('boundsOf', () => {
  it('returns null for an empty track', () => {
    expect(boundsOf({ points: [] })).toBeNull()
  })

  it('returns a degenerate box for a single point', () => {
    expect(boundsOf({ points: [{ lat: 10, lng: 20 }] })).toEqual([
      [20, 10],
      [20, 10],
    ])
  })

  it('spans the min/max longitude and latitude of all points', () => {
    expect(
      boundsOf({
        points: [
          { lat: 10, lng: -5 },
          { lat: -2, lng: 30 },
          { lat: 4, lng: 12 },
        ],
      }),
    ).toEqual([
      [-5, -2],
      [30, 10],
    ])
  })

  it('includes start and finish markers when computing bounds', () => {
    expect(
      boundsOf({
        points: [{ lat: 0, lng: 0 }],
        start: { lat: 50, lng: 60 },
        finish: { lat: -10, lng: -20 },
      }),
    ).toEqual([
      [-20, -10],
      [60, 50],
    ])
  })
})

describe('expandTileTemplates', () => {
  it('expands {s} into a, b, c subdomains and strips {r}', () => {
    expect(expandTileTemplates('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}{r}.png')).toEqual([
      'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png',
      'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png',
      'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png',
    ])
  })

  it('returns a single template when {s} is absent', () => {
    expect(expandTileTemplates('https://tiles.example.com/{z}/{x}/{y}{r}.png')).toEqual([
      'https://tiles.example.com/{z}/{x}/{y}.png',
    ])
  })
})

describe('buildRasterStyle', () => {
  it('creates a MapLibre v8 raster style with the expanded tiles and attribution', () => {
    const style = buildRasterStyle('https://{s}.example.com/{z}/{x}/{y}.png', '© Test', 18)
    expect(style.version).toBe(8)
    expect(style.sources.basemap).toMatchObject({
      type: 'raster',
      tiles: [
        'https://a.example.com/{z}/{x}/{y}.png',
        'https://b.example.com/{z}/{x}/{y}.png',
        'https://c.example.com/{z}/{x}/{y}.png',
      ],
      maxzoom: 18,
      attribution: '© Test',
    })
    expect(style.layers).toHaveLength(1)
  })
})

describe('transformTileRequest', () => {
  it('adds strict-origin-when-cross-origin referrerPolicy to Tile requests', () => {
    expect(transformTileRequest('https://tile.openstreetmap.org/1/0/0.png', 'Tile')).toEqual({
      url: 'https://tile.openstreetmap.org/1/0/0.png',
      referrerPolicy: 'strict-origin-when-cross-origin',
    })
  })

  it('leaves non-tile requests without a tile referrerPolicy override', () => {
    expect(transformTileRequest('https://example.com/style.json', 'Style')).toEqual({
      url: 'https://example.com/style.json',
    })
  })
})

describe('createMapLibreMapProvider', () => {
  it('names the provider and registers as available behind the seam', () => {
    const provider = createMapLibreMapProvider()
    expect(provider.name).toBe('maplibre')

    setMapProvider(provider)
    const { provider: active, isAvailable } = useMapProvider()
    expect(active.name).toBe('maplibre')
    expect(isAvailable).toBe(true)
  })

  it('mounts MapLibre with transformTileRequest, syncs track on style.load, updates, recenters, and destroys', async () => {
    const handle = createMapLibreMapProvider({
      tileUrl: 'https://tiles.example.com/{z}/{x}/{y}.png',
    }).mount(document.createElement('div'), {
      track: {
        points: [
          { lat: 40, lng: 116 },
          { lat: 40.1, lng: 116.2 },
        ],
        start: { lat: 40, lng: 116 },
        finish: { lat: 40.1, lng: 116.2 },
      },
    })

    await flushMicrotasks()

    expect(mapState.instances).toHaveLength(1)
    const map = mapState.instances[0]!
    expect(map.options.transformRequest).toBe(transformTileRequest)
    expect(map.options.cooperativeGestures).toBe(false)
    expect(map.addControl).toHaveBeenCalledTimes(2)

    map.styleLoadHandlers.forEach((fn) => fn())
    expect(map.addSource).toHaveBeenCalledWith('track', expect.any(Object))
    expect(map.addSource).toHaveBeenCalledWith('endpoints', expect.any(Object))
    expect(map.addLayer).toHaveBeenCalledTimes(2)
    expect(map.fitBounds).toHaveBeenCalled()

    handle.update({
      track: {
        points: [
          { lat: 1, lng: 2 },
          { lat: 3, lng: 4 },
          { lat: 5, lng: 6, breakBefore: true },
          { lat: 7, lng: 8 },
        ],
      },
    })
    expect(map.sources.get('track')?.setData).toHaveBeenCalledWith({
      type: 'FeatureCollection',
      features: [
        expect.objectContaining({
          geometry: {
            type: 'LineString',
            coordinates: [
              [2, 1],
              [4, 3],
            ],
          },
        }),
        expect.objectContaining({
          geometry: {
            type: 'LineString',
            coordinates: [
              [6, 5],
              [8, 7],
            ],
          },
        }),
      ],
    })

    handle.update({
      track: {
        points: [{ lat: 39.9, lng: 116.4 }],
      },
    })
    expect(map.sources.get('track')?.setData).toHaveBeenCalled()
    expect(map.jumpTo).toHaveBeenCalledWith({ center: [116.4, 39.9], zoom: 14 })

    handle.recenter()
    expect(map.jumpTo).toHaveBeenCalledTimes(2)

    handle.destroy()
    expect(map.remove).toHaveBeenCalledTimes(1)
  })

  it('does not construct a Map if destroyed before MapLibre resolves', async () => {
    let resolveLoad!: (ns: ReturnType<typeof createMockMapLibreNamespace>) => void
    mapState.loadMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve
        }),
    )

    const handle = createMapLibreMapProvider().mount(document.createElement('div'), {
      track: { points: [] },
    })
    handle.destroy()
    resolveLoad(createMockMapLibreNamespace())
    await flushMicrotasks()

    expect(mapState.instances).toHaveLength(0)
  })
})
