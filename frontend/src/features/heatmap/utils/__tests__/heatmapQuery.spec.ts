import { describe, expect, it } from 'vitest'

import {
  DEFAULT_HEATMAP_STATE,
  heatmapStateFromQuery,
  heatmapStateToQuery,
} from '@/features/heatmap/utils/heatmapQuery'

const BASEMAPS = ['cyclosm', 'osm', 'dark', 'satellite']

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
      mode: 'heatmap' as const,
      basemap: 'satellite',
    }
    const query = heatmapStateToQuery(state)
    expect(query).toEqual({
      sport: 'bike',
      range: 'custom',
      from: '2026-07-01',
      to: '2026-09-30',
      mode: 'heatmap',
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

  it('ignores unknown or malformed values', () => {
    expect(
      heatmapStateFromQuery(
        { sport: 'ski', range: 'decade', from: 'yesterday', mode: '3d', map: 'mars' },
        BASEMAPS,
      ),
    ).toEqual(DEFAULT_HEATMAP_STATE)
  })
})
