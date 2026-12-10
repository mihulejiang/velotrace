import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueries } from '@tanstack/vue-query'

import { fetchRoutePlaces } from '@/features/activities/services/routePlaces'
import { queryKeys } from '@/services/queryKeys'

import type { FootprintPhoto, HeatmapTrack } from '../types'
import {
  groupPhotos,
  nearestPlaceLabel,
  type PhotoGroup,
  type PhotoGrouping,
} from '../utils/photoGroups'

/** Cards shown at first, and added per "show more". Only shown places look their names up. */
const PAGE = 12
/** Requests per ride while the server is still resolving its route points. */
const MAX_PLACE_ATTEMPTS = 12
const PLACE_POLL_MS = 3000

/**
 * The heatmap's photo gallery: photos grouped by place, ride or month, the selected group, and
 * each group's title. Places are named after the nearest resolved point along the route of the
 * ride with most photos there (the ride film's route-places lookup), else after that ride.
 *
 * @param photos - Photos in the date window, newest first.
 * @param tracks - Rides matching the heatmap filters, for names and distances.
 * @param enabled - Whether the gallery is shown (place names are only looked up then).
 */
export function usePhotoGallery(
  photos: MaybeRefOrGetter<readonly FootprintPhoto[]>,
  tracks: MaybeRefOrGetter<readonly HeatmapTrack[]>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  const { t, locale } = useI18n()

  const grouping = ref<PhotoGrouping>('place')
  const selectedId = ref<string | null>(null)
  const shown = ref(PAGE)

  const places = computed(() => groupPhotos(toValue(photos), 'place'))
  const groups = computed(() =>
    grouping.value === 'place' ? places.value : groupPhotos(toValue(photos), grouping.value),
  )
  const visibleGroups = computed(() => groups.value.slice(0, shown.value))
  const selectedGroup = computed(() => groups.value.find((g) => g.id === selectedId.value) ?? null)

  watch(grouping, () => {
    selectedId.value = null
    shown.value = PAGE
  })
  // A new date window or import can drop the selected group.
  watch(groups, (next) => {
    if (selectedId.value && !next.some((g) => g.id === selectedId.value)) selectedId.value = null
  })

  const tracksById = computed(() => new Map(toValue(tracks).map((tr) => [tr.id, tr])))

  // --- Place names: one route-places lookup per ride, shared with the ride film's cache ---
  const namedPlaces = computed(() => {
    if (!toValue(enabled)) return []
    const list = grouping.value === 'place' ? visibleGroups.value : []
    const sel = selectedGroup.value
    return sel?.kind === 'place' && !list.includes(sel) ? [...list, sel] : list
  })
  const lookupRides = computed(() => [
    ...new Set(namedPlaces.value.map((g) => g.activityIds[0]).filter((id): id is string => !!id)),
  ])
  const placeQueries = useQueries({
    queries: computed(() =>
      lookupRides.value.map((id) => ({
        queryKey: queryKeys.activities.routePlaces(id),
        queryFn: ({ signal }: { signal: AbortSignal }) => fetchRoutePlaces(id, signal),
        staleTime: 10 * 60_000,
        retry: 1,
        refetchInterval: (q: {
          state: { data?: { complete: boolean }; dataUpdateCount: number }
        }) =>
          q.state.data && !q.state.data.complete && q.state.dataUpdateCount < MAX_PLACE_ATTEMPTS
            ? PLACE_POLL_MS
            : false,
      })),
    ),
  })
  const placeNames = computed(() => {
    const byRide = new Map(lookupRides.value.map((id, i) => [id, placeQueries.value[i]?.data]))
    const names = new Map<string, string>()
    for (const g of namedPlaces.value) {
      const route = g.activityIds[0] ? byRide.get(g.activityIds[0]) : undefined
      const name = route ? nearestPlaceLabel(route.places, g.center[1], g.center[0]) : null
      if (name) names.set(g.id, name)
    }
    return names
  })

  function rideName(activityId: string | null, fallback: FootprintPhoto | undefined): string {
    if (!activityId) return t('activities.heatmap.gallery.noRide')
    return (
      tracksById.value.get(activityId)?.name ||
      fallback?.activityName ||
      t('activities.heatmap.gallery.untitledRide')
    )
  }

  /** The card title of a group. */
  function titleOf(g: PhotoGroup): string {
    if (g.kind === 'place') {
      const name = placeNames.value.get(g.id)
      if (name) return name
      const top = g.activityIds[0]
      return top
        ? rideName(
            top,
            g.photos.find((p) => p.activityId === top),
          )
        : t('activities.heatmap.gallery.unnamedPlace')
    }
    if (g.kind === 'ride') {
      const id = g.id.slice('ride:'.length) || null
      return rideName(id, g.photos[0])
    }
    const month = g.id.slice('month:'.length)
    if (!month) return t('activities.heatmap.gallery.noTime')
    return new Intl.DateTimeFormat(locale.value, { year: 'numeric', month: 'long' }).format(
      new Date(`${month}-01T12:00:00`),
    )
  }

  /** Total distance of the group's rides that match the heatmap filters. */
  function distanceOf(g: PhotoGroup): number {
    return g.activityIds.reduce((sum, id) => sum + (tracksById.value.get(id)?.distance ?? 0), 0)
  }

  /** The group's capture dates as a range, e.g. `Oct 2026 – Nov 2026`; `null` without times. */
  function dateRangeOf(g: PhotoGroup, style: 'month' | 'day'): string | null {
    if (!g.firstTaken || !g.lastTaken) return null
    const fmt = new Intl.DateTimeFormat(
      locale.value,
      style === 'month' ? { year: 'numeric', month: 'short' } : { dateStyle: 'medium' },
    )
    const first = fmt.format(new Date(g.firstTaken))
    const last = fmt.format(new Date(g.lastTaken))
    return first === last ? first : `${first} – ${last}`
  }

  /** The group's photos per ride, in the group's ride order; photos outside a ride last. */
  function ridesOf(g: PhotoGroup): {
    id: string | null
    name: string
    track: HeatmapTrack | null
    photos: FootprintPhoto[]
  }[] {
    const ids: (string | null)[] = [...g.activityIds]
    if (g.photos.some((p) => !p.activityId)) ids.push(null)
    return ids.map((id) => {
      const list = g.photos.filter((p) => p.activityId === id)
      return {
        id,
        name: rideName(id, list[0]),
        track: id ? (tracksById.value.get(id) ?? null) : null,
        photos: list,
      }
    })
  }

  const totals = computed(() => {
    const all = toValue(photos)
    const rides = new Set(all.map((p) => p.activityId).filter((id): id is string => !!id))
    let distance = 0
    for (const id of rides) distance += tracksById.value.get(id)?.distance ?? 0
    return { photos: all.length, places: places.value.length, rides: rides.size, distance }
  })

  /** Photo count per ride, for the track list. */
  const photosPerRide = computed(() => {
    const counts = new Map<string, number>()
    for (const p of toValue(photos)) {
      if (p.activityId) counts.set(p.activityId, (counts.get(p.activityId) ?? 0) + 1)
    }
    return counts
  })

  /** Selects the group holding a photo, in the current grouping. */
  function selectByPhoto(photoId: string): void {
    const g = groups.value.find((x) => x.photos.some((p) => p.id === photoId))
    if (g) selectedId.value = g.id
  }

  return {
    grouping,
    groups,
    visibleGroups,
    hasMore: computed(() => groups.value.length > shown.value),
    showMore: () => {
      shown.value += PAGE
    },
    selectedId,
    selectedGroup,
    selectByPhoto,
    titleOf,
    distanceOf,
    dateRangeOf,
    ridesOf,
    totals,
    photosPerRide,
  }
}

export type PhotoGallery = ReturnType<typeof usePhotoGallery>
