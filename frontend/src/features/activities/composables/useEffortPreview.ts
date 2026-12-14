import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { useQuery } from '@tanstack/vue-query'

import { queryKeys } from '@/services/queryKeys'

import { fetchEffortPreview } from '../services/activities'

/**
 * The owner's power and heart-rate outline for an activity card. A recorded ride never changes its
 * samples, so the outline is cached for the session like the route preview.
 *
 * @param activityId - The activity.
 * @param enabled - Whether the card needs the outline (owner, no route to draw, near the viewport).
 */
export function useEffortPreviewQuery(
  activityId: MaybeRefOrGetter<string>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  return useQuery({
    queryKey: computed(() => queryKeys.activities.effortPreview(toValue(activityId))),
    queryFn: ({ signal }) => fetchEffortPreview(toValue(activityId), signal),
    enabled: computed(() => toValue(enabled)),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
  })
}
