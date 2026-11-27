import type { Schemas } from '@/types'
import { apiFetch } from '@/services/http'

import type { ExplorerData, HeatmapFilters } from '../types'

/** Fetches the explorer tiles and scores of the user's rides for the heatmap filters. */
export async function fetchExplorer(
  filters: Pick<HeatmapFilters, 'startDate' | 'endDate' | 'activityType'>,
  signal?: AbortSignal,
): Promise<ExplorerData> {
  const params = new URLSearchParams()
  if (filters.startDate) params.set('start_date', filters.startDate)
  if (filters.endDate) params.set('end_date', filters.endDate)
  if (filters.activityType) params.set('type', filters.activityType)
  const qs = params.toString()
  const dto = await apiFetch<Schemas['ExplorerResponse']>(
    qs ? `/activities/heatmap/explorer?${qs}` : '/activities/heatmap/explorer',
    { signal },
  )
  return {
    zoom: dto.zoom,
    rides: dto.rides ?? 0,
    tileCount: dto.tile_count ?? 0,
    clusterSize: dto.cluster_size ?? 0,
    squareSize: dto.square_size ?? 0,
    square: dto.square ?? null,
    tiles: (dto.tiles ?? []).map(([x, y]) => [x, y]),
    clusterTiles: (dto.cluster_tiles ?? []).map(([x, y]) => [x, y]),
    truncated: dto.truncated ?? false,
  }
}
