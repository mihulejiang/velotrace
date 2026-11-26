import { computed, type MaybeRefOrGetter, toValue } from 'vue'
import { useQuery } from '@tanstack/vue-query'

import { queryKeys } from '@/services/queryKeys'
import { fetchActivityHeatmap, fetchRoutePreview } from '../services/heatmap'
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
