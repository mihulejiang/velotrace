import type { Map as MapLibreMap } from 'maplibre-gl'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as map3d from '@/features/activities/utils/map3d'
import { progressGradient } from '../filmLayers'
import { FilmMap, filmLookPreset } from '../filmRenderer'

afterEach(() => {
  vi.restoreAllMocks()
})

it('applies the last template selected while the film map is loading', async () => {
  const setSky = vi.fn<MapLibreMap['setSky']>()
  const setPaintProperty = vi.fn<MapLibreMap['setPaintProperty']>()
  class TestMap {
    once(event: string, callback: () => void) {
      if (event === 'load') queueMicrotask(callback)
    }
    loaded = () => true
    redraw = vi.fn<MapLibreMap['redraw']>()
    addSource = vi.fn<MapLibreMap['addSource']>()
    addLayer = vi.fn<MapLibreMap['addLayer']>()
    getLayer = () => ({})
    setSky = setSky
    setPaintProperty = setPaintProperty
  }
  vi.spyOn(map3d, 'loadMapLibre').mockResolvedValue({
    Map: TestMap,
  } as unknown as Awaited<ReturnType<typeof map3d.loadMapLibre>>)
  const film = new FilmMap(document.createElement('div'), {
    width: 1920,
    height: 1080,
    basemap: 'satellite',
    atmosphere: 'cinema',
    exaggeration: 1.5,
    colorStops: [{ p: 0, color: 'green' }],
  })
  const loading = film.init([])
  film.setAtmosphere('vivid')
  film.setAtmosphere('alpine')
  await loading
  const look = filmLookPreset('satellite', 'alpine')
  expect(setSky).toHaveBeenCalledExactlyOnceWith(look.sky)
  expect(setPaintProperty).toHaveBeenCalledWith(
    'basemap-layer',
    'raster-contrast',
    look.raster!['raster-contrast'],
  )
  expect(setPaintProperty).toHaveBeenCalledWith(
    'hillshade-layer',
    'hillshade-exaggeration',
    look.hillshade!['hillshade-exaggeration'],
  )
})

describe('film route highlight', () => {
  const stops = [
    { p: 0, color: 'green' },
    { p: 0.4, color: 'orange' },
    { p: 0.7, color: 'red' },
  ]
  function gradient(p: number) {
    const values = progressGradient(stops, p, { tipColor: 'white' }).slice(3)
    const positions = values.filter((_, i) => i % 2 === 0) as number[]
    const colors = values.filter((_, i) => i % 2 === 1) as string[]
    return { positions, colors }
  }

  it('ramps from the last metric colour over 3.5% of a long segment, ending at the rider', () => {
    const { positions, colors } = gradient(0.5)
    const tip = colors.indexOf('white')
    expect(colors).toContain('green')
    expect(colors[tip - 1]).toBe('orange')
    expect(positions[tip - 1]).toBeCloseTo(0.465, 7)
    expect(positions[tip]).toBeLessThan(0.5)
    expect(colors[tip + 1]).toBe('rgba(0,0,0,0)')
    expect(positions[tip + 1]).toBe(0.5)
  })

  it.each([0.01, 0.401, 0.9995])('tapers the tip inside the last short span at %s', (p) => {
    const { positions, colors } = gradient(p)
    const tip = colors.indexOf('white')
    const last = stops.filter((stop) => stop.p < p).at(-1)!
    expect(colors[tip - 1]).toBe(last.color)
    expect(positions[tip - 1]).toBeGreaterThanOrEqual(last.p)
    expect(positions[tip - 1]).toBeGreaterThanOrEqual(p - (1 - p))
    expect(positions[tip]! - positions[tip - 1]!).toBeGreaterThan(0.0001)
    expect(positions[tip + 1]).toBe(p)
    expect(positions.every((v, i) => i === 0 || v > positions[i - 1]!)).toBe(true)
  })

  it('leaves completed runs in their metric colours', () => {
    expect(gradient(0).colors).not.toContain('white')
    expect(gradient(1).colors.at(-1)).toBe('red')
  })
})
