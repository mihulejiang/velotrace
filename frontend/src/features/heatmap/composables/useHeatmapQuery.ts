import { computed, type MaybeRefOrGetter, shallowRef, toValue, watch } from 'vue'
import { useQuery } from '@tanstack/vue-query'

import { queryKeys } from '@/services/queryKeys'
import { fetchActivityHeatmap, fetchRoutePreview } from '../services/heatmap'
import { fetchFootprintPhotos } from '../services/footprintPhotos'
import { fetchExplorer } from '../services/explorer'
import type { HeatmapData, HeatmapFilters } from '../types'

/**
 * Loads aggregated GPS tracks for the `/heatmap` view via TanStack Query.
 *
 * @param filters - Reactive heatmap filters.
 * @param purpose - Only the interactive map displays partial results.
 * @returns Tracks for the current filters and query status.
 */
export function useHeatmapQuery(
  filters: MaybeRefOrGetter<HeatmapFilters>,
  purpose: 'map' | 'recap' | 'compare' = 'map',
) {
  const normalized = computed(() => ({
    ...toValue(filters),
    maxPoints: purpose === 'map' ? undefined : 600,
  }))
  const partial = shallowRef<HeatmapData>()
  watch(
    normalized,
    () => {
      partial.value = undefined
    },
    { flush: 'sync' },
  )
  const query = useQuery({
    queryKey: computed(() => queryKeys.activities.heatmap(normalized.value)),
    queryFn: ({ signal }) =>
      fetchActivityHeatmap(
        normalized.value,
        signal,
        purpose === 'map'
          ? (page) => {
              if (!signal.aborted) partial.value = page
            }
          : undefined,
      ),
    enabled: computed(() => purpose !== 'compare' || (normalized.value.compareDistance ?? 0) > 0),
    staleTime: 2 * 60_000,
  })
  watch(query.data, () => {
    partial.value = undefined
  })
  return {
    ...query,
    data: computed(() => query.data.value ?? partial.value),
  }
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
