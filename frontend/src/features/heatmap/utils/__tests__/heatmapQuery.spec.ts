import { describe, expect, it } from 'vitest'

import {
  DEFAULT_HEATMAP_STATE,
  heatmapStateFromQuery,
  heatmapStateToQuery,
} from '@/features/heatmap/utils/heatmapQuery'

const BASEMAPS = ['satellite', 'osm', 'dark']

describe('heatmap URL state', () => {
  it('keeps a plain visit on a clean URL', () => {
    expect(heatmapStateToQuery(DEFAULT_HEATMAP_STATE)).toEqual({})
    expect(heatmapStateFromQuery({}, BASEMAPS)).toEqual(DEFAULT_HEATMAP_STATE)
  })

  it('round-trips a filtered view', () => {
    const state = {
      ...DEFAULT_HEATMAP_STATE,
      sport: 'bike' as const,
      range: 'custom' as const,
      from: '2026-07-01',
      to: '2026-09-30',
      mode: 'lines' as const,
      basemap: 'satellite',
    }
    const query = heatmapStateToQuery(state)
    expect(query).toEqual({
      sport: 'bike',
      range: 'custom',
      from: '2026-07-01',
      to: '2026-09-30',
      mode: 'lines',
      map: 'satellite',
    })
    expect(heatmapStateFromQuery(query as Record<string, string>, BASEMAPS)).toEqual(state)
  })

  it('lets a single activity type stand in for the sport', () => {
    expect(
      heatmapStateToQuery({ ...DEFAULT_HEATMAP_STATE, sport: 'bike', type: 'gravel_ride' }),
    ).toEqual({
      type: 'gravel_ride',
    })
  })

  it('keeps the 3D lines mode in the URL', () => {
    const state = { ...DEFAULT_HEATMAP_STATE, mode: 'lines3d' as const }
    expect(heatmapStateToQuery(state)).toEqual({ mode: 'lines3d' })
    expect(heatmapStateFromQuery({ mode: 'lines3d' }, BASEMAPS)).toEqual(state)
  })

  it('keeps an elevation selection through a panel switch and link reopen', () => {
    const state = {
      ...DEFAULT_HEATMAP_STATE,
      mode: 'elevation' as const,
      view: 'gallery' as const,
      ride: 'ride-2',
    }
    const query = { mode: 'elevation', ride: 'ride-2', view: 'gallery' }
    expect(heatmapStateFromQuery(query, BASEMAPS)).toEqual(state)
    expect(heatmapStateToQuery(state)).toEqual(query)
    expect(heatmapStateFromQuery({ ride: ['1', '2'] }, BASEMAPS)).toEqual(DEFAULT_HEATMAP_STATE)
  })

  it('keeps the photo gallery view in the URL', () => {
    const state = { ...DEFAULT_HEATMAP_STATE, view: 'gallery' as const }
    expect(heatmapStateToQuery(state)).toEqual({ view: 'gallery' })
    expect(heatmapStateFromQuery({ view: 'gallery' }, BASEMAPS)).toEqual(state)
  })

  it('ignores unknown or malformed values', () => {
    expect(
      heatmapStateFromQuery(
        { sport: 'ski', range: 'decade', from: 'yesterday', mode: '3d', map: 'mars', view: 'x' },
        BASEMAPS,
      ),
    ).toEqual(DEFAULT_HEATMAP_STATE)
  })
})

it('shares a globe view without changing the local basemap or rendering mode', () => {
  const query = { globe: '1', mode: 'lines3d', map: 'osm' }
  expect(heatmapStateToQuery(heatmapStateFromQuery(query, BASEMAPS))).toEqual(query)
})
