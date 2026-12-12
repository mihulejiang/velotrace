import { computed, type ComputedRef } from 'vue'
import { useActivityStreamsQuery } from '@/features/activities/composables/useActivityDetail'
import { buildHeatElevation } from '../utils/heatElevation'

/**
 * Read the selected heatmap ride through the activity detail stream cache.
 * @param id - The selected ride in elevation mode, null otherwise.
 * @returns Unscaled elevation samples, request state and a selection-gated retry.
 */
export function useHeatElevation(id: ComputedRef<string | null>) {
  const query = useActivityStreamsQuery(id, () => !!id.value)
  const data = computed(() =>
    id.value && query.data.value ? buildHeatElevation(query.data.value) : null,
  )

  function retry() {
    if (id.value) void query.refetch()
  }

  return { data, loading: query.isLoading, failed: query.isError, retry }
}
