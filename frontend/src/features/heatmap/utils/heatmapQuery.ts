import type { LocationQuery, LocationQueryRaw } from 'vue-router'

import type { HeatmapSportFilter } from '../types'
import type { HeatmapDatePreset } from './dateRange'

/**
 * How the heatmap draws the tracks. `points` draws every GPS sample as a dot, so roads
 * ridden often build up into bright lines and hot spots on their own; `lines` draws each
 * track as a line; `lines3d` raises each road into a 3D line whose height and brightness
 * follow how many rides took it.
 */
export type HeatmapRenderMode = 'points' | 'lines' | 'lines3d' | 'elevation'

/** What the side panel shows: the rides' totals and list, or the photos grouped into a gallery. */
export type HeatmapPanelView = 'tracks' | 'gallery'

/** The heatmap view state that lives in the URL, so a view can be shared or returned to. */
export interface HeatmapUrlState {
  sport: HeatmapSportFilter
  /** A single activity type (its API value), or `''` for all of the sport. */
  type: string
  range: HeatmapDatePreset
  from: string
  to: string
  mode: HeatmapRenderMode
  globe: boolean
  basemap: string
  view: HeatmapPanelView
  ride: string
}

export const DEFAULT_HEATMAP_STATE: HeatmapUrlState = {
  sport: '',
  type: '',
  range: 'all',
  from: '',
  to: '',
  mode: 'points',
  globe: false,
  basemap: 'dark',
  view: 'tracks',
  ride: '',
}

const SPORTS: readonly HeatmapSportFilter[] = ['', 'bike', 'run', 'walk', 'hike', 'swim']
const RANGES: readonly HeatmapDatePreset[] = ['all', 'year', '90d', '30d', 'custom']
const MODES: readonly HeatmapRenderMode[] = ['points', 'lines', 'lines3d', 'elevation']
const VIEWS: readonly HeatmapPanelView[] = ['tracks', 'gallery']
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function scalar(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function oneOf<T extends string>(value: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

/**
 * Reads the heatmap state from a route query, falling back to defaults for
 * missing or unknown values.
 *
 * @param query - The current route query.
 * @param basemaps - Basemap ids the map offers.
 * @returns The state to start from.
 */
export function heatmapStateFromQuery(
  query: LocationQuery,
  basemaps: readonly string[],
): HeatmapUrlState {
  const d = DEFAULT_HEATMAP_STATE
  const from = scalar(query.from)
  const to = scalar(query.to)
  return {
    sport: oneOf(scalar(query.sport), SPORTS, d.sport),
    type: scalar(query.type),
    range: oneOf(scalar(query.range), RANGES, d.range),
    from: ISO_DATE.test(from) ? from : '',
    to: ISO_DATE.test(to) ? to : '',
    mode: oneOf(scalar(query.mode), MODES, d.mode),
    globe: scalar(query.globe) === '1',
    basemap: oneOf(scalar(query.map), basemaps, d.basemap),
    ride: scalar(query.ride),
    view: oneOf(scalar(query.view), VIEWS, d.view),
  }
}

/**
 * Writes the heatmap state as a route query, leaving defaults out so a plain
 * visit keeps a clean URL.
 *
 * @param state - The current view state.
 * @returns Query parameters for the route.
 */
export function heatmapStateToQuery(state: HeatmapUrlState): LocationQueryRaw {
  const d = DEFAULT_HEATMAP_STATE
  const query: LocationQueryRaw = {}
  if (state.type) query.type = state.type
  else if (state.sport !== d.sport) query.sport = state.sport
  if (state.range !== d.range) query.range = state.range
  if (state.range === 'custom') {
    if (state.from) query.from = state.from
    if (state.to) query.to = state.to
  }
  if (state.mode !== d.mode) query.mode = state.mode
  if (state.globe) query.globe = '1'
  if (state.basemap !== d.basemap) query.map = state.basemap
  if (state.ride) query.ride = state.ride
  if (state.view !== d.view) query.view = state.view
  return query
}
