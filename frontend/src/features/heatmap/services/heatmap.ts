import type { Schemas } from '@/types'
import { apiFetch } from '@/services/http'

import type { HeatmapData, HeatmapFilters } from '../types'

type HeatmapResponseDto = Schemas['HeatmapResponse']

/**
 * Fetches simplified GPS tracks and summary totals for the authenticated user's
 * heatmap view.
 *
 * @param filters - Optional date range, sport group, or single activity type.
 * @param signal - Optional abort signal from TanStack Query.
 * @returns Mapped heatmap payload.
 */
export async function fetchActivityHeatmap(
  filters: HeatmapFilters,
  signal?: AbortSignal,
): Promise<HeatmapData> {
  const params = new URLSearchParams()
  if (filters.startDate) params.set('start_date', filters.startDate)
  if (filters.endDate) params.set('end_date', filters.endDate)
  if (filters.activityType) {
    params.set('activity_type', filters.activityType)
  } else if (filters.sport) {
    params.set('sport', filters.sport)
  }
  const qs = params.toString()
  const path = qs ? `/activities/heatmap?${qs}` : '/activities/heatmap'

  const dto = await apiFetch<HeatmapResponseDto>(path, { signal })
  return {
    tracks: (dto.tracks ?? []).map((item) => ({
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
    })),
    totalActivities: dto.total_activities ?? 0,
    totalDistance: dto.total_distance ?? 0,
    totalElevationGain: dto.total_elevation_gain ?? 0,
    totalDuration: dto.total_duration ?? 0,
    totalPoints: dto.total_points ?? 0,
    truncated: dto.truncated ?? false,
  }
}

/**
 * Fetches one activity's simplified route (at most 150 points) for its card
 * map preview. Owner-only on the backend.
 *
 * @param activityId - The activity id.
 * @param signal - Optional abort signal from TanStack Query.
 * @returns `[longitude, latitude]` pairs; empty when the activity has no GPS track.
 */
export async function fetchRoutePreview(
  activityId: string,
  signal?: AbortSignal,
): Promise<[number, number][]> {
  const dto = await apiFetch<Schemas['RoutePreviewResponse']>(
    `/activities/heatmap/previews/${encodeURIComponent(activityId)}`,
    { signal },
  )
  return (dto.points ?? []).map(([lon, lat]) => [lon, lat])
}
