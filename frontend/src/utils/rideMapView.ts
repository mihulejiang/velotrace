import { defineStore } from 'pinia'
import type { BasemapId } from '@/features/activities/utils/map3d'

/** Camera shared by a heatmap selection and the following ride detail. */
export interface RideMapView {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
  terrain: boolean
  basemap: BasemapId
  elevation: boolean
  relief: number
  photoTimes?: number[]
}

export interface MapOverview {
  regionId?: string
  mode: 'lines' | 'lines3d' | 'points'
  camera: Pick<RideMapView, 'center' | 'zoom' | 'bearing' | 'pitch'>
  padding: { top: number; right: number; bottom: number; left: number }
  width: number
  height: number
  globe: boolean
  terrain: boolean
  panelOpen: boolean
}

/** Heatmap controls that aren't already encoded in its URL. */
export interface HeatmapControls {
  overview?: MapOverview
  panelOpen: boolean
  sheetIndex: number
  heatHeight: number
  heatOpacity: number
  replayIndex: number | null
  replayFraction?: number | null
  immersive: boolean
  showExplorer: boolean
  showPhotos: boolean
  footprintMode: 'points' | 'lines'
  dotOpacity: number
  heatRadius: number
  padding?: { top: number; right: number; bottom: number; left: number }
  width?: number
  height?: number
}

interface Departure {
  token: number
  path: string
  rideId: string
  view: RideMapView
  controls: HeatmapControls
}

// Only a token goes into the browser history. GPS coordinates stay in this running app.
export const useRideViews = defineStore('rideMapViews', {
  state: () => ({
    lastOverview: null as { userId: string; view: MapOverview } | null,
    nextToken: 0,
    departures: {} as Record<number, Departure>,
  }),
})

/** Capture the exact view before Vue Router pushes the activity entry. */
export function rememberRideView(rideId: string, view: RideMapView, controls: HeatmapControls) {
  const state = window.history.state
  const store = useRideViews()
  const token = ++store.nextToken
  const position = state.position
  // Opening a new detail discards the forward history, just like router.push.
  for (const key of Object.keys(store.departures)) {
    if (Number(key) > position) delete store.departures[Number(key)]
  }
  store.departures[position] = { token, rideId, path: state.current, view, controls }
  window.history.replaceState({ ...state, rideMapToken: token }, '')
}

/** Restore only the same history entry and filters when the user navigates back. */
export function returnedRideView(): Departure | null {
  const state = window.history.state
  if (!state?.rideMapToken) return null
  const saved = useRideViews().departures[state.position]
  return saved && saved.token === state.rideMapToken && saved.path === state.current ? saved : null
}

/** A direct link or a ride opened from a list must use its own defaults. */
export function inheritedRideView(rideId: string | null): RideMapView | null {
  const state = window.history.state
  if (!rideId || !state?.back) return null
  const saved = useRideViews().departures[state.position - 1]
  return saved?.rideId === rideId && saved.path === state.back ? saved.view : null
}
