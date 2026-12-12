import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  inheritedRideView,
  rememberRideView,
  returnedRideView,
  type RideMapView,
  type HeatmapControls,
} from '@/utils/rideMapView'

const view: RideMapView = {
  center: [116.3, 40.1],
  pitch: 52,
  bearing: -12,
  zoom: 12.8,
  terrain: false,
  basemap: 'dark',
  elevation: true,
  relief: 3,
}
const controls: HeatmapControls = {
  panelOpen: false,
  sheetIndex: 1,
  heatHeight: 1,
  heatOpacity: 0.6,
  replayIndex: 3,
  immersive: false,
  showExplorer: true,
  showPhotos: false,
  footprintMode: 'points',
  dotOpacity: 0.5,
  heatRadius: 1,
}
const current = '/heatmap?mode=elevation&ride=one'
const source = { current, position: 3, back: '/' }
const detail = { current: '/activity/one', position: 4, back: current }
const previous = history.state

describe('ride map history', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    history.replaceState(source, '')
  })
  afterEach(() => {
    history.replaceState(previous, '')
  })
  it('only lends the camera to the adjacent detail for the selected ride', () => {
    rememberRideView('one', view, controls)
    const saved = history.state
    expect(saved).toMatchObject(source)
    expect(JSON.stringify(saved)).not.toContain('116.3')
    history.replaceState(detail, '')
    expect(inheritedRideView('one')).toEqual(view)
    expect(inheritedRideView('other')).toBeNull()
    expect(returnedRideView()).toBeNull()
    history.replaceState({ ...detail, back: '/activities' }, '')
    expect(inheritedRideView('one')).toBeNull()
    history.replaceState({ ...saved, forward: detail.current }, '')
    expect(returnedRideView()).toMatchObject({ rideId: 'one', view, controls })
  })
  it('does not apply a saved camera to a changed filter, a new history entry or a new session', () => {
    rememberRideView('one', view, controls)
    const saved = history.state
    history.replaceState({ ...saved, current: current + '&range=30d' }, '')
    expect(returnedRideView()).toBeNull()
    history.replaceState({ ...saved, position: 4 }, '')
    expect(returnedRideView()).toBeNull()
    history.replaceState(source, '')
    expect(returnedRideView()).toBeNull()
    history.replaceState(saved, '')
    setActivePinia(createPinia())
    expect(returnedRideView()).toBeNull()
  })
  it('retains distinct visits and updates the most recent departure point', () => {
    rememberRideView('one', view, controls)
    const first = history.state
    rememberRideView('one', { ...view, zoom: 14 }, controls)
    const latest = history.state
    history.replaceState({ ...source, position: 5 }, '')
    rememberRideView('one', { ...view, zoom: 16 }, controls)
    expect(returnedRideView()?.view.zoom).toBe(16)
    history.replaceState(first, '')
    expect(returnedRideView()).toBeNull()
    history.replaceState(latest, '')
    expect(returnedRideView()?.view.zoom).toBe(14)
  })
})
