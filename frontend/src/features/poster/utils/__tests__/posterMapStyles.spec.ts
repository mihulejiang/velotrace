import { describe, expect, it } from 'vitest'

import {
  buildPosterMapStyle,
  POSTER_MAP_STYLES,
  posterAttribution,
} from '@/features/poster/utils/posterMapStyles'

function styleById(id: string) {
  const found = POSTER_MAP_STYLES.find((s) => s.id === id)
  if (!found) throw new Error(id)
  return found
}

describe('buildPosterMapStyle', () => {
  it('applies the look to the basemap raster and drops terrain', () => {
    const spec = buildPosterMapStyle(styleById('mono'))
    const raster = spec.layers.find((l) => l.id === 'basemap-layer')
    expect(raster && 'paint' in raster ? raster.paint : null).toEqual({
      'raster-saturation': -1,
      'raster-contrast': 0.15,
    })
    expect(spec.terrain).toBeUndefined()
    expect(spec.layers.some((l) => l.id === 'hillshade-layer')).toBe(false)
  })

  it('leaves only a coloured background for the blank look', () => {
    const spec = buildPosterMapStyle(styleById('blank'))
    expect(spec.layers.map((l) => l.id)).toEqual(['background'])
    const bg = spec.layers[0]!
    expect('paint' in bg ? bg.paint : null).toEqual({ 'background-color': '#0f172a' })
  })

  it('turns the tile attribution into plain text, and has none without tiles', () => {
    expect(posterAttribution(styleById('satellite'))).toBe('© Esri, Maxar, Earthstar Geographics')
    expect(posterAttribution(styleById('blank'))).toBeNull()
  })

  it('offers unique style ids', () => {
    expect(new Set(POSTER_MAP_STYLES.map((s) => s.id)).size).toBe(POSTER_MAP_STYLES.length)
  })
})
