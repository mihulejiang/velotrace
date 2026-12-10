import type { Schemas } from '@/types'
import { apiFetch } from '@/services/http'

import type { RoutePlace } from '../utils/routePlaces'

/**
 * Places along the owner's activity route. The server looks up missing points for a few seconds per
 * request through the configured reverse-geocoding service; `complete` is false while some are left.
 */
export async function fetchRoutePlaces(
  activityId: string,
  signal?: AbortSignal,
): Promise<{ places: RoutePlace[]; complete: boolean }> {
  const dto = await apiFetch<Schemas['RoutePlaceList']>(
    `/activities/${encodeURIComponent(activityId)}/route-places`,
    { signal, timeoutMs: 30_000 },
  )
  return {
    places: (dto.places ?? []).map((p) => ({
      distanceM: p.distance_m,
      latitude: p.latitude,
      longitude: p.longitude,
      locality: p.locality ?? null,
      sublocality: p.sublocality ?? null,
      region: p.region ?? null,
    })),
    complete: dto.complete,
  }
}
