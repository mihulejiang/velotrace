import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue'
import { useQuery } from '@tanstack/vue-query'

import { queryKeys } from '@/services/queryKeys'

import { fetchRoutePlaces } from '../services/routePlaces'

/** Requests made while some places are still missing, before giving up for this visit. */
const MAX_ATTEMPTS = 12
const POLL_MS = 3000

/**
 * Places along the owner's activity route. The server resolves a few points per request, so the
 * query asks again every few seconds until every point is in (or it has asked enough times).
 *
 * @param activityId - The activity.
 * @param enabled - Whether to look places up (owner, and place cards wanted).
 */
export function useRoutePlaces(
  activityId: MaybeRefOrGetter<string | null>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  const attempts = ref(0)
  const query = useQuery({
    queryKey: computed(() => queryKeys.activities.routePlaces(toValue(activityId))),
    queryFn: async ({ signal }) => {
      attempts.value += 1
      return fetchRoutePlaces(toValue(activityId)!, signal)
    },
    enabled: computed(() => toValue(enabled) && !!toValue(activityId)),
    staleTime: 10 * 60_000,
    refetchInterval: (q) =>
      q.state.data && !q.state.data.complete && attempts.value < MAX_ATTEMPTS ? POLL_MS : false,
  })
  const places = computed(() => query.data.value?.places ?? [])
  const complete = computed(() => query.data.value?.complete ?? false)
  const pending = computed(
    () =>
      toValue(enabled) &&
      (query.isFetching.value || (!complete.value && attempts.value < MAX_ATTEMPTS)),
  )
  return { places, complete, pending, isError: query.isError }
}
