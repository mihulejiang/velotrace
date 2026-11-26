import { describe, expect, it, vi } from 'vitest'
import type { Map as MapLibreMap } from 'maplibre-gl'

import {
  applyTerrain,
  coordinateBounds,
  cooperativeGestureLocale,
} from '@/features/activities/utils/map3d'

function fakeMap(hasHillshade = true) {
  return {
    setTerrain: vi.fn<(spec: unknown) => void>(),
    getLayer: vi.fn<(id: string) => object | undefined>(() => (hasHillshade ? {} : undefined)),
    setLayoutProperty: vi.fn<(layer: string, name: string, value: unknown) => void>(),
  }
}

describe('coordinateBounds', () => {
  it('encloses every coordinate', () => {
    expect(
      coordinateBounds([
        [116.3, 39.9],
        [116.1, 40.1],
        [116.5, 39.8],
      ]),
    ).toEqual([
      [116.1, 39.8],
      [116.5, 40.1],
    ])
  })

  it('returns null without coordinates', () => {
    expect(coordinateBounds([])).toBeNull()
  })
})

describe('applyTerrain', () => {
  it('enables terrain and shows hillshade', () => {
    const map = fakeMap()
    applyTerrain(map as unknown as MapLibreMap, true, 2.2)
    expect(map.setTerrain).toHaveBeenCalledWith({ source: 'terrain-dem', exaggeration: 2.2 })
    expect(map.setLayoutProperty).toHaveBeenCalledWith('hillshade-layer', 'visibility', 'visible')
  })

  it('disables terrain and hides hillshade', () => {
    const map = fakeMap()
    applyTerrain(map as unknown as MapLibreMap, false, 1.5)
    expect(map.setTerrain).toHaveBeenCalledWith(null)
    expect(map.setLayoutProperty).toHaveBeenCalledWith('hillshade-layer', 'visibility', 'none')
  })

  it('skips the hillshade layer when the style has none', () => {
    const map = fakeMap(false)
    applyTerrain(map as unknown as MapLibreMap, true, 1.5)
    expect(map.setLayoutProperty).not.toHaveBeenCalled()
  })
})

describe('cooperativeGestureLocale', () => {
  it('maps every MapLibre gesture hint to an i18n key', () => {
    const locale = cooperativeGestureLocale((key) => `t:${key}`)
    expect(locale).toEqual({
      'CooperativeGesturesHandler.WindowsHelpText': 't:activities.map3d.gestureHintWindows',
      'CooperativeGesturesHandler.MacHelpText': 't:activities.map3d.gestureHintMac',
      'CooperativeGesturesHandler.MobileHelpText': 't:activities.map3d.gestureHintMobile',
    })
  })
})
