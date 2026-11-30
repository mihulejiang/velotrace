import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl'

import type { AlignedTrackPoint } from '@/features/activities/utils/trackTelemetry'
import { coordinateBounds, type BasemapId } from '@/features/activities/utils/map3d'

import type { FilmCamera } from './filmCamera'
import { progressGradient } from './filmLayers'
import { createFilmBaseMap, FILM_PIXEL_RATIO, waitForMapTiles } from './filmRenderer'

/** Colours of the two riders: this ride, and the one it races. */
export const RIDER_COLORS = ['#2dd4a7', '#f97316'] as const

export interface CompareMapOptions {
  width: number
  height: number
  basemap: BasemapId
  tileUrl?: string
}

/** The comparison film's map: both routes, each drawn up to where its rider has reached. */
export class CompareMap {
  map: MapLibreMap | null = null
  private lib: typeof import('maplibre-gl') | null = null
  private routes: (readonly AlignedTrackPoint[])[] = []

  constructor(
    private container: HTMLElement,
    private options: CompareMapOptions,
  ) {}

  async init(
    routes: readonly [readonly AlignedTrackPoint[], readonly AlignedTrackPoint[]],
  ): Promise<void> {
    this.routes = [...routes]
    const all = routes.flatMap((r) => r.map((p) => [p.lng, p.lat] as [number, number]))
    const { map, lib } = await createFilmBaseMap(this.container, {
      ...this.options,
      exaggeration: 1.5,
      bounds: coordinateBounds(all),
    })
    this.map = map
    this.lib = lib
    // The opponent goes first and wider, so where the routes coincide this ride's line sits on it as a
    // two-tone stripe instead of one hiding the other.
    ;[1, 0].forEach((k) => {
      const route = routes[k as 0 | 1]
      const id = `cmp-${k}`
      map.addSource(id, {
        type: 'geojson',
        lineMetrics: true,
        data: {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: route.map((p) => [p.lng, p.lat]) },
        },
      })
      if (k === 1) {
        map.addLayer({
          id: 'cmp-ghost',
          type: 'line',
          source: id,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#ffffff', 'line-width': 3, 'line-opacity': 0.35 },
        })
      }
      map.addLayer({
        id: `${id}-glow`,
        type: 'line',
        source: id,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-gradient': this.gradient(k, 0),
          'line-width': 11,
          'line-blur': 6,
          'line-opacity': 0.5,
        },
      })
      map.addLayer({
        id: `${id}-line`,
        type: 'line',
        source: id,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-gradient': this.gradient(k, 0), 'line-width': k === 0 ? 3.5 : 8 },
      })
    })
    await waitForMapTiles(map)
  }

  private gradient(k: number, progress: number): ExpressionSpecification {
    return progressGradient([{ p: 0, color: RIDER_COLORS[k as 0 | 1] }], progress)
  }

  /** Camera framing both routes, tilted. */
  overviewCamera(): FilmCamera {
    const map = this.map!
    const all = this.routes.flatMap((r) => r.map((p) => [p.lng, p.lat] as const))
    const bounds = coordinateBounds(all)
    const cssW = this.options.width / FILM_PIXEL_RATIO
    const cssH = this.options.height / FILM_PIXEL_RATIO
    const cam = bounds
      ? map.cameraForBounds(bounds, {
          padding: { top: cssH * 0.18, bottom: cssH * 0.3, left: cssW * 0.1, right: cssW * 0.1 },
          pitch: 45,
          bearing: -15,
        })
      : undefined
    const ll = cam?.center ? this.lib!.LngLat.convert(cam.center) : map.getCenter()
    return {
      center: [ll.lng, ll.lat],
      zoom: Math.min(15, cam?.zoom ?? map.getZoom()),
      bearing: 345,
      pitch: 45,
    }
  }

  /** Applies the camera and each rider's share of their own route. */
  setFrame(camera: FilmCamera, progress: readonly [number, number]): void {
    const map = this.map
    if (!map) return
    map.jumpTo({
      center: camera.center,
      zoom: camera.zoom,
      bearing: camera.bearing,
      pitch: camera.pitch,
    })
    progress.forEach((p, k) => {
      const g = this.gradient(k, p)
      map.setPaintProperty(`cmp-${k}-line`, 'line-gradient', g)
      map.setPaintProperty(`cmp-${k}-glow`, 'line-gradient', g)
    })
  }

  project(lng: number, lat: number): { x: number; y: number } | null {
    const map = this.map
    if (!map) return null
    const pt = map.project([lng, lat])
    return { x: pt.x * FILM_PIXEL_RATIO, y: pt.y * FILM_PIXEL_RATIO }
  }

  waitForTiles(): Promise<boolean> {
    return this.map ? waitForMapTiles(this.map) : Promise.resolve(false)
  }

  get canvas(): HTMLCanvasElement | null {
    return this.map?.getCanvas() ?? null
  }

  destroy(): void {
    this.map?.remove()
    this.map = null
  }
}
