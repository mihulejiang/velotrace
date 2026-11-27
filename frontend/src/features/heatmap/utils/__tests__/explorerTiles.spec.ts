import { describe, expect, it } from 'vitest'

import { squareToGeoJson, tileBounds, tileLat, tileLon, tilesToGeoJson } from '../explorerTiles'

describe('explorer tile geometry', () => {
  it('maps tile edges back to longitude and latitude', () => {
    expect(tileLon(0, 14)).toBe(-180)
    expect(tileLon(2 ** 13, 14)).toBe(0)
    expect(tileLat(2 ** 13, 14)).toBeCloseTo(0, 9)
    // Tile 13489/6208 at z14 contains Tiananmen (116.3975, 39.9087).
    const [w, s, e, n] = tileBounds(13489, 6208, 14)
    expect(w).toBeLessThan(116.3975)
    expect(e).toBeGreaterThan(116.3975)
    expect(s).toBeLessThan(39.9087)
    expect(n).toBeGreaterThan(39.9087)
  })

  it('builds one closed polygon per tile and one for the square', () => {
    const tiles = tilesToGeoJson(
      [
        [1, 2],
        [3, 4],
      ],
      14,
      'cluster',
    )
    expect(tiles.features).toHaveLength(2)
    const ring = tiles.features[0]!.geometry.coordinates[0]!
    expect(ring[0]).toEqual(ring[4])
    expect(tiles.features[0]!.properties.kind).toBe('cluster')
    expect(squareToGeoJson(null, 14).features).toHaveLength(0)
    const square = squareToGeoJson({ x: 10, y: 10, size: 3 }, 14).features[0]!.geometry
    expect(square.coordinates[0]![2]).toEqual([tileLon(13, 14), tileLat(13, 14)])
  })
})
