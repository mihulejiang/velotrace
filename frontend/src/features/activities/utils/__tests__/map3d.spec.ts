import { describe, expect, it, vi } from 'vitest'
import type { Map as MapLibreMap } from 'maplibre-gl'

import {
  applyTerrain,
  collapseCompactAttribution,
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

describe('collapseCompactAttribution', () => {
  function attributionMap() {
    const container = document.createElement('div')
    const attrib = document.createElement('details')
    attrib.className = 'maplibregl-ctrl-attrib maplibregl-attrib-empty'
    container.append(attrib)
    const handlers = new Map<string, () => void>()
    const map = {
      getContainer: () => container,
      on: vi.fn<(type: string, fn: () => void) => void>((type, fn) => handlers.set(type, fn)),
      off: vi.fn<(type: string) => void>((type) => {
        handlers.delete(type)
      }),
    }
    return { map, attrib, fire: (type: string) => handlers.get(type)?.(), handlers }
  }

  it('folds the credit as soon as MapLibre first opens it, without waiting for every tile', () => {
    const { map, attrib, fire, handlers } = attributionMap()
    collapseCompactAttribution(map as unknown as MapLibreMap)

    fire('sourcedata')
    expect(handlers.has('sourcedata')).toBe(true)

    attrib.className = 'maplibregl-ctrl-attrib maplibregl-compact maplibregl-compact-show'
    fire('sourcedata')

    expect(attrib.classList.contains('maplibregl-compact')).toBe(true)
    expect(attrib.classList.contains('maplibregl-compact-show')).toBe(false)
    expect(handlers.has('sourcedata')).toBe(false)
  })
})
