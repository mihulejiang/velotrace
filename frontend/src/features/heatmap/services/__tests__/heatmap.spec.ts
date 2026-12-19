import { describe, expect, it, vi } from 'vitest'

import { apiFetch } from '@/services/http'
import { fetchActivityHeatmap } from '../heatmap'
import { fetchFootprintPhotos } from '../footprintPhotos'

vi.mock('@/services/http', () => ({ apiFetch: vi.fn<typeof apiFetch>() }))

const filters = { startDate: null, endDate: null, sport: 'bike' as const, activityType: null }
describe('historical tracks', () => {
  it('keeps earlier photos past the 5000-photo page and respects legacy truncation', async () => {
    const photos = Array.from({ length: 5000 }, (_, i) => ({ id: String(i) }))
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ photos, next_offset: 5000, truncated: true })
      .mockResolvedValueOnce({ photos: [photos.at(-1), { id: 'earlier' }] })
      .mockResolvedValueOnce({ photos: [{ id: 'recent' }], truncated: true })
    const loaded = await fetchFootprintPhotos({ ...filters, startDate: '2026-01-01' })
    expect(loaded.photos.at(-1)?.id).toBe('earlier')
    expect(loaded.photos).toHaveLength(5001)
    expect(loaded.truncated).toBe(false)
    expect(vi.mocked(apiFetch).mock.calls.at(-1)?.[0]).toContain(
      'start_date=2026-01-01&offset=5000',
    )
    expect((await fetchFootprintPhotos(filters)).truncated).toBe(true)
  })
  it('advances past a page without tracks and loads matches beyond the first 500 activities', async () => {
    const progress = vi.fn<NonNullable<Parameters<typeof fetchActivityHeatmap>[2]>>()
    const tracks = Array.from({ length: 500 }, (_, i) => ({
      id: String(i),
      distance: 50,
      points: [
        [1, 2],
        [2, 3],
      ],
    }))
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ tracks: [], next_offset: 500, truncated: true })
      .mockResolvedValueOnce({ tracks, next_offset: 1000, truncated: true })
      .mockResolvedValueOnce({
        tracks: [
          {
            id: 'older',
            distance: 100,
            points: [
              [1, 2],
              [2, 3],
            ],
          },
        ],
      })
    const data = await fetchActivityHeatmap(
      { ...filters, compareDistance: 1000 },
      undefined,
      progress,
    )
    expect(data.tracks.at(-1)?.id).toBe('older')
    expect(data).toMatchObject({
      totalActivities: 501,
      totalDistance: 25100,
      totalPoints: 1002,
      truncated: false,
    })
    expect(progress.mock.calls.map(([p]) => p.tracks.length)).toEqual([0, 500])
    expect(vi.mocked(apiFetch).mock.calls.at(-1)?.[0]).toContain('offset=1000')
    expect(vi.mocked(apiFetch).mock.calls.at(-1)?.[0]).toContain('compare_distance=1000')
  })
  it('does not silently return a truncated archive when the next page cannot be read', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ tracks: [], truncated: true, next_offset: 500 })
      .mockRejectedValueOnce(new Error('Lost connection'))
    await expect(fetchActivityHeatmap(filters)).rejects.toThrow('Lost connection')
  })
})
