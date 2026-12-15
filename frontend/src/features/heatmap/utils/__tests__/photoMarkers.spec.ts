import { describe, expect, it } from 'vitest'
import type { Map as MapLibreMap } from 'maplibre-gl'

import { setImageSourceResolver } from '@/components/ui/image/imageSource'

import { PHOTO_SOURCE, PhotoMarkerLayer } from '../photoMarkers'

type Feature = { properties: Record<string, unknown>; geometry: GeoJSON.Point }

/** Just enough of a MapLibre map: events, a photo source and the features its loaded tiles hold. */
function fakeMap() {
  const handlers = new Map<string, ((e: Record<string, unknown>) => void)[]>()
  const state = { loaded: true, features: [] as Feature[] }
  const map = {
    on(type: string, fn: (e: Record<string, unknown>) => void) {
      handlers.set(type, [...(handlers.get(type) ?? []), fn])
    },
    getSource: (id: string) => (id === PHOTO_SOURCE ? {} : undefined),
    isSourceLoaded: () => state.loaded,
    querySourceFeatures: () => state.features,
  }
  const fire = (type: string, e: Record<string, unknown> = {}) => {
    for (const fn of handlers.get(type) ?? []) fn(e)
  }
  return { map: map as unknown as MapLibreMap, state, fire }
}

class FakeMarker {
  static live = new Set<FakeMarker>()
  constructor(readonly options: { element: HTMLElement }) {}
  getElement() {
    return this.options.element
  }
  setLngLat() {
    return this
  }
  addTo() {
    FakeMarker.live.add(this)
    return this
  }
  remove() {
    FakeMarker.live.delete(this)
  }
}

function photo(id: string, lng: number): Feature {
  return { properties: { id, thumb: '' }, geometry: { type: 'Point', coordinates: [lng, 40] } }
}

function cluster(clusterId: number, count: number): Feature {
  return {
    properties: { cluster: true, cluster_id: clusterId, point_count: count, thumb: '' },
    geometry: { type: 'Point', coordinates: [116.3, 40] },
  }
}

describe('PhotoMarkerLayer', () => {
  it('resolves thumbnails for individual pins and cluster covers', ({ onTestFinished }) => {
    FakeMarker.live.clear()
    const { map, state } = fakeMap()
    const layer = new PhotoMarkerLayer(
      { Marker: FakeMarker } as never,
      map,
      { onPhoto: () => {}, onCluster: () => {} },
      { photo: 'photo', cluster: (n) => `${n} photos` },
    )
    setImageSourceResolver((src) => '/proxy' + src)
    onTestFinished(() => {
      setImageSourceResolver((src) => src)
      layer.clear()
    })
    state.features = [photo('a', 116.3), cluster(7, 2)]
    state.features[0]!.properties.thumb = '/a.jpg'
    state.features[1]!.properties.thumb = '/b.jpg'
    layer.refresh()
    expect(
      [...FakeMarker.live].map((marker) =>
        marker.getElement().querySelector('img')?.getAttribute('src'),
      ),
    ).toEqual(['/proxy/a.jpg', '/proxy/b.jpg'])
  })

  it('updates translated labels on existing pins and clusters without replacing their images', () => {
    FakeMarker.live.clear()
    const { map, state } = fakeMap()
    const layer = new PhotoMarkerLayer(
      { Marker: FakeMarker } as never,
      map,
      { onPhoto: () => {}, onCluster: () => {} },
      { photo: 'photo', cluster: (n) => `${n} photos` },
    )
    state.features = [photo('a', 116.3), cluster(7, 1001)]
    layer.refresh()
    const buttons = [...FakeMarker.live].map((m) => m.getElement().querySelector('button')!)
    layer.setLabels({ photo: '照片', cluster: (n) => `${n} 张照片` })
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['照片', '1001 张照片'])
    state.features = [photo('b', 116.4)]
    layer.refresh()
    expect(
      [...FakeMarker.live][0]!.getElement().querySelector('button')?.getAttribute('aria-label'),
    ).toBe('照片')
  })
  it('keeps the pins until the zoomed-in tiles have loaded, instead of merging them for a moment', () => {
    FakeMarker.live.clear()
    const { map, state, fire } = fakeMap()
    const layer = new PhotoMarkerLayer(
      { Marker: FakeMarker } as never,
      map,
      { onPhoto: () => {}, onCluster: () => {} },
      { photo: 'photo', cluster: (n) => `${n} photos` },
    )
    state.features = [photo('a', 116.3), photo('b', 116.31)]
    layer.refresh()
    expect(FakeMarker.live.size).toBe(2)

    // The camera stops while only the coarser tiles are loaded: they still hold the old cluster.
    state.loaded = false
    state.features = [cluster(7, 2)]
    fire('moveend')
    expect(FakeMarker.live.size).toBe(2)

    // Once the source has the tiles of the new zoom, the pins follow them.
    state.loaded = true
    state.features = [photo('a', 116.3), photo('b', 116.31)]
    fire('sourcedata', { sourceId: PHOTO_SOURCE, isSourceLoaded: true })
    expect(FakeMarker.live.size).toBe(2)
  })

  it('scales the pin inside the element MapLibre positions, so hovering does not move it', () => {
    FakeMarker.live.clear()
    const { map, state } = fakeMap()
    const layer = new PhotoMarkerLayer(
      { Marker: FakeMarker } as never,
      map,
      { onPhoto: () => {}, onCluster: () => {} },
      { photo: 'photo', cluster: (n) => `${n} photos` },
    )
    state.features = [photo('a', 116.3), cluster(7, 2)]
    layer.refresh()
    for (const marker of FakeMarker.live) {
      // MapLibre writes `transform` on this element; a `scale` or position class here would
      // scale that offset too, pushing the pin out from under the pointer.
      const positioned = marker.options.element
      expect(positioned.className).not.toMatch(/scale|relative|absolute|transition/)
      expect(positioned.querySelector('button')?.className).toMatch(/hover:scale-110/)
    }
  })
})
