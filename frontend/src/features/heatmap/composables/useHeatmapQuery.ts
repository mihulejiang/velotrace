import { computed, type MaybeRefOrGetter, toValue } from 'vue'
import { useQuery } from '@tanstack/vue-query'

import { queryKeys } from '@/services/queryKeys'
import { fetchActivityHeatmap } from '../services/heatmap'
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
