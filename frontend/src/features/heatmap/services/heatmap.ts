import type { Schemas } from '@/types'
import { apiFetch } from '@/services/http'

import type { HeatmapData, HeatmapFilters, HeatmapTrack } from '../types'

type HeatmapResponseDto = Schemas['HeatmapResponse']

/**
 * Fetches all recorded GPS positions and summary totals for the authenticated user's
 * heatmap view.
 *
 * @param filters - Optional date range, sport group, or single activity type.
 * @param signal - Optional abort signal from TanStack Query.
 * @param progress - Optional partial map update while older tracks load.
 * @returns All pages, with totals counted once per ride.
 */
export async function fetchActivityHeatmap(
  filters: HeatmapFilters,
  signal?: AbortSignal,
  progress?: (data: HeatmapData) => void,
): Promise<HeatmapData> {
  const params = new URLSearchParams()
  if (filters.startDate) params.set('start_date', filters.startDate)
  if (filters.endDate) params.set('end_date', filters.endDate)
  if (filters.activityType) {
    params.set('type', filters.activityType)
  } else if (filters.sport) {
    params.set('sport', filters.sport)
  }
  if (filters.compareDistance && filters.compareDistance > 0)
    params.set('compare_distance', String(filters.compareDistance))
  if (filters.maxPoints) params.set('max_points_per_track', String(filters.maxPoints))
  const tracks: HeatmapTrack[] = []
  const seen = new Set<string>()
  const totals = { totalDistance: 0, totalElevationGain: 0, totalDuration: 0, totalPoints: 0 }
  let offset = 0
  while (true) {
    signal?.throwIfAborted()
    if (offset) params.set('offset', String(offset))
    const path = '/activities/heatmap' + (params.size ? '?' + params.toString() : '')
    const dto = await apiFetch<HeatmapResponseDto>(path, { signal })
    for (const item of dto.tracks ?? []) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      tracks.push({
        id: item.id,
        name: item.name,
        activityType: item.activity_type,
        startTime: item.start_time ?? null,
        timezone: item.timezone ?? null,
        distance: item.distance ?? 0,
        elevationGain: item.elevation_gain ?? null,
        totalTimerTime: item.total_timer_time ?? null,
        averageSpeed: item.average_speed ?? null,
        averageHr: item.average_hr ?? null,
        averagePower: item.average_power ?? null,
        points: item.points ?? [],
        breaks: item.breaks ?? [],
        hiddenFields: item.hidden_fields ?? [],
      })
      totals.totalDistance += item.distance ?? 0
      totals.totalElevationGain += item.elevation_gain ?? 0
      totals.totalDuration += item.total_timer_time ?? 0
      totals.totalPoints += item.points?.length ?? 0
    }
    const data = {
      ...totals,
      totalActivities: tracks.length,
      tracks,
      truncated: dto.truncated ?? false,
    }
    if (!dto.truncated) return data
    if (!dto.next_offset || dto.next_offset <= offset)
      throw new Error('Incomplete heatmap response')
    offset = dto.next_offset
    if (progress) progress({ ...data, tracks: tracks.slice() })
  }
}

/**
 * Fetches one activity's simplified route (at most 150 points) for its card
 * map preview. Owner-only on the backend.
 *
 * @param activityId - The activity id.
 * @param signal - Optional abort signal from TanStack Query.
 * @returns Coordinates with a third flag on segment starts, empty without a GPS track.
 */
export async function fetchRoutePreview(
  activityId: string,
  signal?: AbortSignal,
): Promise<[number, number, breakBefore?: boolean][]> {
  const dto = await apiFetch<Schemas['RoutePreviewResponse']>(
    `/activities/heatmap/previews/${encodeURIComponent(activityId)}`,
    { signal },
  )
  const breaks = new Set(dto.breaks)
  return (dto.points ?? []).map(([lon, lat], i) => (breaks.has(i) ? [lon, lat, true] : [lon, lat]))
}
