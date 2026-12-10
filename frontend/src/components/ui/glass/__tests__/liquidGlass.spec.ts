import { describe, expect, it } from 'vitest'

import { LIQUID_MAP_URI, supportsLiquidGlass } from '../liquidGlass'

const env = (over: Partial<Parameters<typeof supportsLiquidGlass>[0]> = {}) => ({
  supports: () => true,
  brands: ['Chromium', 'Google Chrome'],
  reducedTransparency: false,
  ...over,
})

describe('liquid glass support', () => {
  it('turns on in Chromium browsers that accept an SVG backdrop filter', () => {
    expect(supportsLiquidGlass(env())).toBe(true)
    expect(supportsLiquidGlass(env({ brands: ['Microsoft Edge'] }))).toBe(true)
  })

  it('stays off in Safari and Firefox, which parse the filter but draw nothing', () => {
    expect(supportsLiquidGlass(env({ brands: [] }))).toBe(false)
  })

  it('stays off when the filter is not accepted or transparency is reduced', () => {
    expect(supportsLiquidGlass(env({ supports: () => false }))).toBe(false)
    expect(supportsLiquidGlass(env({ reducedTransparency: true }))).toBe(false)
  })

  it('stays off inside a native mobile shell so Android matches iOS glass', () => {
    expect(supportsLiquidGlass(env({ nativeShell: true }))).toBe(false)
  })

  it('ships the displacement map as an SVG data URI', () => {
    expect(LIQUID_MAP_URI.startsWith('data:image/svg+xml,')).toBe(true)
    expect(decodeURIComponent(LIQUID_MAP_URI)).toContain('mix-blend-mode:screen')
  })
})
