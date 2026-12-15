/**
 * Photo layer of the heatmap: geotagged photos as thumbnail pins, clustered
 * into stacked cards with a count when they would overlap. Clustering runs in
 * a MapLibre GeoJSON source; the pins themselves are DOM markers, kept in sync
 * with the clusters currently rendered.
 */
import type { GeoJSONSource, Map as MapLibreMap, Marker } from 'maplibre-gl'

import { resolveImageSource } from '@/components/ui/image/imageSource'

import type { FootprintPhoto } from '../types'

type MapLibreModule = typeof import('maplibre-gl')

export const PHOTO_SOURCE = 'footprint-photos'
const ANCHOR_LAYER = 'footprint-photos-anchor'
/** Beyond this zoom photos are never merged: a cluster here is photos taken at one spot. */
export const PHOTO_CLUSTER_MAX_ZOOM = 16

type PhotoProps = { id: string; thumb: string }
type PhotoLabels = { photo: string; cluster: (count: number) => string }

/** Photos as GeoJSON points carrying their id and thumbnail URL. */
export function photosToGeoJson(
  photos: readonly FootprintPhoto[],
): GeoJSON.FeatureCollection<GeoJSON.Point, PhotoProps> {
  return {
    type: 'FeatureCollection',
    features: photos.map((p) => ({
      type: 'Feature',
      properties: { id: p.id, thumb: p.thumbUrl },
      geometry: { type: 'Point', coordinates: [p.longitude, p.latitude] },
    })),
  }
}

export interface PhotoLayerHandlers {
  onPhoto: (photoId: string) => void
  onCluster: (clusterId: number, center: [number, number]) => void
}

const PIN =
  'relative block cursor-pointer transition-transform duration-200 ease-out hover:scale-110 focus-visible:scale-110 focus-visible:outline-none'
const FRAME =
  'block overflow-hidden rounded-xl border-2 border-white bg-muted shadow-[0_8px_20px_-6px_rgb(0_0_0/0.65)]'
const STACK =
  'absolute inset-0 translate-x-1 -translate-y-1 rotate-6 rounded-xl border-2 border-white/80 bg-white/30 shadow-md'
const BADGE =
  'absolute -top-2 -right-2 grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground tabular-nums shadow'

function pinElement(thumb: string | undefined, count: number | null, label: string): HTMLElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = PIN
  el.setAttribute('aria-label', label)
  if (count !== null) {
    const stack = document.createElement('span')
    stack.className = STACK
    el.appendChild(stack)
  }
  const frame = document.createElement('span')
  frame.className = `${FRAME} ${count !== null ? 'size-12' : 'size-11'} relative`
  if (thumb) {
    const img = document.createElement('img')
    img.src = resolveImageSource(thumb)
    img.alt = ''
    img.loading = 'lazy'
    img.decoding = 'async'
    img.className = 'size-full object-cover'
    frame.appendChild(img)
  }
  el.appendChild(frame)
  if (count !== null) {
    const badge = document.createElement('span')
    badge.className = BADGE
    badge.textContent = count > 999 ? '999+' : String(count)
    el.appendChild(badge)
  }
  // MapLibre positions the marker element with `transform`; the pin's own hover scale lives on
  // the button inside, since a `scale` on the positioned element would scale its offset too.
  const marker = document.createElement('div')
  // Raised over neighbouring pins while hovered.
  marker.className = 'hover:z-10'
  marker.appendChild(el)
  // A pin sits on the map canvas container: keep its clicks from also selecting a track underneath.
  for (const type of ['mousedown', 'touchstart', 'dblclick'] as const) {
    marker.addEventListener(type, (e) => e.stopPropagation())
  }
  return marker
}

export class PhotoMarkerLayer {
  private readonly markers = new Map<string, { marker: Marker; count: number | null }>()
  private visible = true

  constructor(
    private readonly lib: MapLibreModule,
    private readonly map: MapLibreMap,
    private readonly handlers: PhotoLayerHandlers,
    private labels: PhotoLabels,
  ) {
    // Right after a zoom the loaded tiles can still be the previous zoom's, whose clusters
    // differ: refresh only once the source has the tiles of the current view.
    map.on('moveend', () => {
      if (!map.getSource(PHOTO_SOURCE) || map.isSourceLoaded(PHOTO_SOURCE)) this.refresh()
    })
    map.on('sourcedata', (e) => {
      if (e.sourceId === PHOTO_SOURCE && e.isSourceLoaded) this.refresh()
    })
  }

  /** Adds the clustered source (after every style load) or replaces its data. */
  setData(data: GeoJSON.FeatureCollection<GeoJSON.Point, PhotoProps>): void {
    const source = this.map.getSource(PHOTO_SOURCE) as GeoJSONSource | undefined
    if (source) {
      source.setData(data)
      return
    }
    this.map.addSource(PHOTO_SOURCE, {
      type: 'geojson',
      data,
      cluster: true,
      clusterRadius: 56,
      clusterMaxZoom: PHOTO_CLUSTER_MAX_ZOOM,
      // A cluster keeps one member's thumbnail as its cover.
      clusterProperties: {
        thumb: [
          ['coalesce', ['accumulated'], ['get', 'thumb']],
          ['get', 'thumb'],
        ],
      },
    })
    // Invisible: it only makes the source's features queryable for the DOM pins.
    this.map.addLayer({
      id: ANCHOR_LAYER,
      type: 'circle',
      source: PHOTO_SOURCE,
      paint: { 'circle-radius': 1, 'circle-opacity': 0, 'circle-stroke-opacity': 0 },
    })
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    this.refresh()
  }

  private label(count: number | null) {
    return count === null ? this.labels.photo : this.labels.cluster(count)
  }

  /** Update accessible names without replacing the focused button or reloading its thumbnail. */
  setLabels(labels: PhotoLabels): void {
    this.labels = labels
    for (const { marker, count } of this.markers.values()) {
      marker.getElement().querySelector('button')!.setAttribute('aria-label', this.label(count))
    }
  }

  /** Brings the DOM pins in line with the clusters and photos currently in view. */
  refresh(): void {
    if (!this.visible || !this.map.getSource(PHOTO_SOURCE)) {
      this.clear()
      return
    }
    const seen = new Set<string>()
    for (const feature of this.map.querySourceFeatures(PHOTO_SOURCE)) {
      const props = feature.properties ?? {}
      const isCluster = props.cluster === true
      const key = isCluster ? `c${props.cluster_id}` : `p${props.id}`
      // Clusters are reported once per tile and per wrapped world copy.
      if (seen.has(key)) continue
      seen.add(key)
      if (this.markers.has(key)) continue

      const [lng, lat] = (feature.geometry as GeoJSON.Point).coordinates as [number, number]
      const count = isCluster ? Number(props.point_count) : null
      const el = pinElement(props.thumb as string | undefined, count, this.label(count))
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        if (isCluster) this.handlers.onCluster(Number(props.cluster_id), [lng, lat])
        else this.handlers.onPhoto(String(props.id))
      })
      const marker = new this.lib.Marker({ element: el, anchor: 'center' })
        .setLngLat([lng, lat])
        .addTo(this.map)
      this.markers.set(key, { marker, count })
    }
    for (const [key, { marker }] of this.markers) {
      if (!seen.has(key)) {
        marker.remove()
        this.markers.delete(key)
      }
    }
  }

  /** The photo ids inside a cluster, at most `limit`. */
  async clusterPhotoIds(clusterId: number, limit: number): Promise<string[]> {
    const source = this.map.getSource(PHOTO_SOURCE) as GeoJSONSource | undefined
    if (!source) return []
    const leaves = await source.getClusterLeaves(clusterId, limit, 0)
    return leaves.map((f) => String(f.properties?.id))
  }

  async clusterExpansionZoom(clusterId: number): Promise<number | null> {
    const source = this.map.getSource(PHOTO_SOURCE) as GeoJSONSource | undefined
    return source ? source.getClusterExpansionZoom(clusterId) : null
  }

  clear(): void {
    for (const { marker } of this.markers.values()) marker.remove()
    this.markers.clear()
  }
}
