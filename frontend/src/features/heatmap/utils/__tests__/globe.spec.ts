import { describe, expect, it } from 'vitest'
import { earthZoom, heatmapStyle, rideZoom } from '../globe'

describe('heatmap globe', () => {
  it.each([
    ['satellite', 'blue-marble', 'NASA'],
    ['osm', 'earth-topo', 'Natural Earth'],
    ['dark', 'earth-night', 'Black Marble'],
  ] as const)('pairs %s with its own local globe and regional tiles', (id, asset, credit) => {
    const style = heatmapStyle(id, 'https://example.com/{z}/{x}/{y}')
    expect(style.projection?.type).toContain('vertical-perspective')
    const visible = style.layers.filter((l) => 'source' in l && l.layout?.visibility !== 'none')
    const sources = visible.map((l) => ('source' in l ? l.source : ''))
    expect([...new Set(sources)]).toEqual([
      'earth-' + id,
      id === 'dark' ? 'basemap-streets' : 'basemap-' + id,
    ])
    const regionalStart = Math.min(...visible.slice(1).map((l) => l.minzoom ?? 0))
    expect(regionalStart).toBe(3.5)
    expect(visible[0]?.maxzoom).toBeGreaterThan(regionalStart)
    expect(style.sources['earth-' + id]).toMatchObject({
      tiles: [expect.stringContaining(asset)],
      maxzoom: 0,
      attribution: expect.stringContaining(credit),
    })
    // Keep author details available without laying a paragraph over the tracks.
    const source = style.sources['earth-' + id]
    if (source?.type !== 'raster') throw new Error('Missing earth tiles')
    const creditText = document.createElement('div')
    creditText.innerHTML = source.attribution ?? ''
    expect(creditText.textContent?.length).toBeLessThanOrEqual(36)
    expect(creditText.querySelector('a')?.title.includes('NASA Earth Observatory') ?? false).toBe(
      id !== 'osm',
    )
    expect(style.sources['basemap-osm']).toMatchObject({
      tiles: ['https://example.com/{z}/{x}/{y}'],
    })
    expect(style.sources['basemap-satellite']).toMatchObject({ tileSize: 352 })
  })

  it.each(['osm', 'dark'] as const)(
    'draws %s from the same vector geometry without labels or shields',
    (id) => {
      const style = heatmapStyle(id, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png')
      expect(style.state?.lightStreets?.default).toBe(id === 'osm')
      expect(style.sources['basemap-osm']).toBeUndefined()
      expect(new Set(style.layers.map((l) => l.id)).size).toBe(style.layers.length)
      const visible = style.layers.filter((l) => l.layout?.visibility !== 'none' && 'source' in l)
      expect(style.sources['basemap-streets']).toMatchObject({
        type: 'vector',
        tiles: [expect.stringContaining('/shortbread_v1/')],
        attribution: expect.stringContaining('openstreetmap.org/copyright'),
      })
      const regional = style.layers.filter((l) => 'source' in l && l.source === 'basemap-streets')
      expect(visible.map((l) => l.id)).toEqual(['earth-' + id, ...regional.map((l) => l.id)])
      expect(regional.every((l) => l.type === 'fill' || l.type === 'line')).toBe(true)
      expect(regional.every((l) => (l.minzoom ?? 0) >= 3.5)).toBe(true)
      const roads = regional.filter((l) => l.type === 'line' && l['source-layer'] === 'streets')
      expect(roads.length).toBeGreaterThanOrEqual(3)
      for (const layer of roads) {
        expect(layer).toMatchObject({
          paint: {
            'line-opacity': expect.arrayContaining(['interpolate']),
            'line-width': expect.arrayContaining(['interpolate']),
          },
        })
      }
      const major = roads.find((l) => JSON.stringify(l).includes('motorway'))
      const local = roads.find((l) => JSON.stringify(l).includes('residential'))
      expect(major?.minzoom).toBeLessThanOrEqual(7)
      expect(local?.minzoom).toBeGreaterThanOrEqual(11)
      const deferred = heatmapStyle(id, undefined, true)
      for (const layer of regional) {
        expect(deferred.layers.find((l) => l.id === layer.id)?.layout?.visibility).toBe('none')
      }
    },
  )

  it('keeps the normal street and satellite styles until the community layer is enabled', () => {
    const style = heatmapStyle('dark')
    expect(style.state?.communityOverlay?.default).toBe(false)
    const roads = style.layers.filter((l) => l.type === 'line' && l['source-layer'] === 'streets')
    expect(roads.length).toBeGreaterThan(0)
    for (const road of roads) {
      expect(road).toMatchObject({ paint: { 'line-color': expect.arrayContaining(['case']) } })
      expect(JSON.stringify(road.paint)).toContain('communityOverlay')
    }
    const satellite = style.layers.find((l) => l.id === 'basemap-satellite')
    expect(satellite).toMatchObject({
      paint: { 'raster-saturation': ['case', expect.any(Array), expect.any(Number), 0] },
    })
  })

  it('skips park detail and redundant polygon outline passes at overview scale', () => {
    const { layers } = heatmapStyle('dark')
    const fills = layers.filter((l) => l.type === 'fill' && l.source === 'basemap-streets')
    expect(fills.find((l) => l.id === 'basemap-streets-land')?.minzoom).toBeGreaterThanOrEqual(10)
    for (const layer of fills) expect(layer).toMatchObject({ paint: { 'fill-antialias': false } })
  })

  it('uses the same DEM level for shading and terrain without reducing terrain detail', () => {
    const { sources } = heatmapStyle('dark')
    expect(sources['terrain-dem']).toMatchObject({ tileSize: 256 })
    expect(sources['hillshade-dem']).toMatchObject({ tileSize: 512 })
  })

  it('fits the same globe at high latitudes and in a smaller phone viewport', () => {
    expect(earthZoom(800, 600, 60)).toBeCloseTo(earthZoom(800, 600, 0) - 1)
    expect(earthZoom(844, 300, 40)).toBeLessThan(earthZoom(800, 600, 40))
  })
})

it('keeps the near edge of tilted city routes inside the padded viewport', () => {
  const bounds: [[number, number], [number, number]] = [
    [116, 39.8],
    [117, 40.2],
  ]
  const room = { width: 900, height: 600 }
  const overhead = rideZoom(bounds, room, 780, 0)
  expect(overhead).toBeCloseTo(Math.log2((900 * 360) / 512))
  expect(rideZoom(bounds, room, 780, 52)).toBeLessThan(overhead)
})

it.each([0, 52])('frames distant clusters inside the usable phone area at %d degrees', (pitch) => {
  const bounds: [[number, number], [number, number]] = [
    [100, 22],
    [109, 39],
  ]
  const phone = rideZoom(bounds, { width: 286, height: 410 }, 844, pitch)
  expect(phone).toBeGreaterThan(3.4)
  expect(phone).toBeLessThan(3.85)
  const desktop = rideZoom(bounds, { width: 860, height: 605 }, 816, pitch)
  expect(desktop).toBeGreaterThan(phone)
  expect(desktop).toBeLessThan(4.4)
})
