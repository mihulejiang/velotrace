import { computed, type MaybeRefOrGetter, toValue } from 'vue'
import { useQuery } from '@tanstack/vue-query'

import { queryKeys } from '@/services/queryKeys'
import { fetchActivityHeatmap, fetchRoutePreview } from '../services/heatmap'
import { fetchFootprintPhotos } from '../services/footprintPhotos'
import { fetchExplorer } from '../services/explorer'
import type { HeatmapFilters } from '../types'

/**
 * Loads aggregated GPS tracks for the `/heatmap` view via TanStack Query.
 *
 * @param filters - Reactive heatmap filters.
 * @returns The TanStack Query result.
 */
export function useHeatmapQuery(filters: MaybeRefOrGetter<HeatmapFilters>) {
  const normalized = computed(() => {
    const f = toValue(filters)
    return {
      startDate: f.startDate,
      endDate: f.endDate,
      activityType: f.activityType,
      sport: f.sport,
    }
  })

  return useQuery({
    queryKey: computed(() => queryKeys.activities.heatmap(normalized.value)),
    queryFn: ({ signal }) => fetchActivityHeatmap(normalized.value, signal),
    staleTime: 2 * 60_000,
  })
}

/**
 * Loads one activity's simplified route for its card map preview. A route never
 * changes once recorded, so it is cached for the session.
 *
 * @param activityId - The activity id.
 * @param enabled - Whether the viewer may see the map (e.g. owner only).
 * @returns The TanStack Query result.
 */
export function useRoutePreviewQuery(
  activityId: MaybeRefOrGetter<string>,
  enabled: MaybeRefOrGetter<boolean> = true,
) {
  return useQuery({
    queryKey: computed(() => queryKeys.activities.routePreview(toValue(activityId))),
    queryFn: ({ signal }) => fetchRoutePreview(toValue(activityId), signal),
    enabled: computed(() => toValue(enabled)),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
  })
}

/**
 * Loads the user's geotagged photos for the heatmap's date window.
 *
 * @param range - Reactive inclusive local-date window.
 * @param enabled - Whether the photo layer is shown.
 */
export function useFootprintPhotosQuery(
  range: MaybeRefOrGetter<{ startDate: string | null; endDate: string | null }>,
  enabled: MaybeRefOrGetter<boolean> = true,
) {
  const normalized = computed(() => {
    const r = toValue(range)
    return { startDate: r.startDate, endDate: r.endDate }
  })
  return useQuery({
    queryKey: computed(() => queryKeys.activities.heatmapPhotos(normalized.value)),
    queryFn: ({ signal }) => fetchFootprintPhotos(normalized.value, signal),
    enabled: computed(() => toValue(enabled)),
    staleTime: 2 * 60_000,
  })
}

/**
 * Loads the explorer tiles and scores for the heatmap filters.
 *
 * @param filters - Reactive heatmap filters (date window and ride type).
 */
export function useExplorerQuery(filters: MaybeRefOrGetter<HeatmapFilters>) {
  const normalized = computed(() => {
    const f = toValue(filters)
    return { startDate: f.startDate, endDate: f.endDate, activityType: f.activityType }
  })
  return useQuery({
    queryKey: computed(() => queryKeys.activities.heatmapExplorer(normalized.value)),
    queryFn: ({ signal }) => fetchExplorer(normalized.value, signal),
    staleTime: 5 * 60_000,
  })
}
