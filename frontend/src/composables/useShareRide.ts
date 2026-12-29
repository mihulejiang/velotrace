import { computed, reactive, watch, type Ref } from 'vue'
import { useCurrentUser } from '@/features/auth/composables/useCurrentUser'
import { useRoute, type LocationQuery } from 'vue-router'
import type { Activity, ActivityStream } from '@/features/activities/types'
import {
  maskSharedPoints,
  shareActivity,
  shareRadiusPreference,
  SHARE_RADII,
} from '@/features/activities/utils/sharePrivacy'
import { streamMetricVisibility } from '@/features/activities/utils/privacy'
import { visibleTrackStreams } from '@/features/activities/utils/streams'
import {
  buildAlignedTrack,
  buildChartTrack,
  type AlignedTrackPoint,
} from '@/features/activities/utils/trackTelemetry'
import {
  computeSegmentStats,
  withVisibleMetrics,
  segmentBounds,
} from '@/features/activities/utils/trackSegment'

/** Optional fields which can be hidden for this export. */
export const SHARE_FIELDS = [
  'hideLocation',
  'hideStartTime',
  'hideHr',
  'hidePower',
  'hideCadence',
  'hideElevation',
  'hideSpeed',
] as const
type ShareField = (typeof SHARE_FIELDS)[number]
type Limits = Record<ShareField, boolean> & { radius: number }
type Minimum = Limits & { radiusUnavailable: boolean }
/** Device and activity settings are a floor, never overwritten by export settings. */
export type SharePrivacy = Limits & { minimum: Minimum; memoryOnly?: boolean }

// A full or unavailable session store must not undo privacy choices on navigation.
const unsaved = new Map<string, Partial<Limits>>()

function defaults(ride: Activity | null | undefined): Minimum {
  const limits: Minimum = {
    ...shareRadiusPreference(),
    hideLocation: false,
    hideStartTime: false,
    hideHr: false,
    hidePower: false,
    hideCadence: false,
    hideElevation: false,
    hideSpeed: false,
  }
  for (const key of SHARE_FIELDS) limits[key] = !!ride?.privacy[key]
  return limits
}

function numeric(raw: LocationQuery[string] | undefined) {
  return typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
}

function segment(
  ride: Activity,
  points: AlignedTrackPoint[],
  streams: ActivityStream[],
  query: LocationQuery,
) {
  const bounds = segmentBounds(
    points,
    numeric(query.fromM),
    numeric(query.toM),
    'fromIndex' in query ? numeric(query.fromIndex) : undefined,
    'toIndex' in query ? numeric(query.toIndex) : undefined,
  )
  if (!bounds) return null
  const [lo, hi] = bounds
  const stats = computeSegmentStats(points, lo, hi, streams)
  if (!stats || stats.distanceM <= 0) return null
  const first = points[lo]!,
    last = points[hi]!
  const start = first.timestampMs,
    end = last.timestampMs
  const timed = start != null && end != null && end > start
  const track = points.slice(lo, hi + 1).map((p, index) => ({
    ...p,
    index,
    breakBefore: index > 0 && !!p.breakBefore,
    distanceM: p.distanceM - first.distanceM,
    timeS: p.timeS != null && first.timeS != null ? p.timeS - first.timeS : null,
  }))
  const activity: Activity = {
    ...ride,
    distance: stats.distanceM,
    elevationGain: stats.gainM,
    elevationLoss: stats.lossM,
    averageSpeed: stats.avgSpeedKmh === null ? null : stats.avgSpeedKmh / 3.6,
    maxSpeed: stats.maxSpeedKmh === null ? null : stats.maxSpeedKmh / 3.6,
    averageHr: stats.avgHr,
    maxHr: stats.maxHr,
    averagePower: stats.avgPower,
    maxPower: stats.maxPower,
    averageCadence: stats.avgCadence,
    maxCadence: stats.maxCadence,
    totalTimerTime: null,
    totalElapsedTime: timed ? (end - start) / 1000 : null,
    startTime:
      timed && ride.startTime && Number.isFinite(new Date(start).getTime())
        ? new Date(start).toISOString()
        : null,
    normalizedPower: null,
    pace: null,
    totalCycles: null,
    calories: null,
    mapThumbnailUrl: null,
  }
  return { activity, track, bounds: { fromM: first.distanceM, toM: last.distanceM } }
}

/**
 * Provides a shared, privacy-filtered snapshot for the studio, images and films.
 * @param source - Original recording, never mutated.
 * @param streams - Recorded sensor and GPS streams.
 * @param id - Activity identifier for local drafts.
 * @param chartAxis - Keep chart indices for picking highlights on an untrimmed ride.
 * @returns Reactive project data, limits, selection validity and isolated draft key.
 */
export function useShareRide(
  source: Readonly<Ref<Activity | null | undefined>>,
  streams: Readonly<Ref<readonly ActivityStream[] | undefined>>,
  id: Readonly<Ref<string | null>>,
  chartAxis = false,
) {
  const route = useRoute()
  const query = computed(() => route.query ?? {})
  const isSegment = computed(() => 'fromM' in query.value || 'toM' in query.value)
  const from = computed(() => numeric(query.value.fromM))
  const to = computed(() => numeric(query.value.toM))
  const { data: user } = useCurrentUser()
  const range = computed(() => {
    if (!isSegment.value) return ''
    const indices = ['fromIndex', 'toIndex'].map((k) =>
      k in query.value ? String(numeric(query.value[k])) : '',
    )
    return `:${from.value}-${to.value}` + (indices.some(Boolean) ? ':' + indices.join('-') : '')
  })
  const preferenceKey = computed(() =>
    source.value && source.value.id === id.value
      ? 'velotrace.share.v1.' + (user.value?.id ?? 'guest') + '.' + id.value + range.value
      : null,
  )
  const minimum = computed(() => defaults(source.value))
  const privacy = reactive<SharePrivacy>({ ...minimum.value, minimum: minimum.value })
  // Only stricter choices travel between editors in this tab. Store no telemetry or titles.
  watch(
    [preferenceKey, minimum],
    ([key, floor]) => {
      let saved: Partial<Limits> = {}
      privacy.memoryOnly = !!key && unsaved.has(key)
      if (key && unsaved.has(key)) saved = unsaved.get(key)!
      else if (key)
        try {
          saved = JSON.parse(sessionStorage.getItem(key) ?? '{}') ?? {}
        } catch {
          privacy.memoryOnly = true
        }
      privacy.minimum = floor
      privacy.radius = Math.max(floor.radius, SHARE_RADII.find((r) => r === saved.radius) ?? 0)
      for (const field of SHARE_FIELDS) privacy[field] = floor[field] || saved[field] === true
    },
    { immediate: true, flush: 'sync' },
  )
  const overrides = computed(() => {
    const changes: Partial<Limits> = {}
    if (privacy.radius > minimum.value.radius) changes.radius = privacy.radius
    for (const key of SHARE_FIELDS) if (privacy[key] && !minimum.value[key]) changes[key] = true
    return changes
  })
  const adjusted = computed(() => Object.keys(overrides.value).length > 0)
  watch(overrides, (choices) => {
    const key = preferenceKey.value
    if (!key) return
    try {
      if (adjusted.value) sessionStorage.setItem(key, JSON.stringify(choices))
      else sessionStorage.removeItem(key)
      unsaved.delete(key)
      privacy.memoryOnly = false
    } catch {
      unsaved.set(key, choices)
      privacy.memoryOnly = true
    }
  })
  const radius = computed(() =>
    Math.max(minimum.value.radius, SHARE_RADII.find((r) => r === privacy.radius) ?? 0),
  )
  const hidden = computed(() => SHARE_FIELDS.filter((k) => minimum.value[k] || privacy[k]))
  const scopeKey = computed(() => {
    if (!id.value) return ''
    const mask =
      radius.value || hidden.value.length ? `:${radius.value}:${hidden.value.join('.')}` : ''
    const inherited = Object.entries(source.value?.privacy ?? {})
      .filter(([key, on]) => on && !hidden.value.some((field) => field === key))
      .map(([key]) => key)
      .sort()
    return id.value + range.value + mask + (inherited.length ? ':' + inherited.join('.') : '')
  })
  // Keep the analysis axis stable. A hidden sensor may have supplied the instant of an endpoint.
  const axis = computed(() => {
    if (!source.value || source.value.privacy.hideMap || !streams.value) return []
    const allowed = visibleTrackStreams(
      streams.value,
      streamMetricVisibility(source.value, user.value?.id ?? null),
    )
    const gps = buildAlignedTrack(allowed, source.value)
    return isSegment.value || chartAxis ? buildChartTrack(gps, allowed).points : gps
  })
  const snapshot = computed(() => {
    const sourceRide = source.value
    if (!sourceRide) return null
    const flags = { ...sourceRide.privacy }
    for (const key of hidden.value) flags[key] = true
    if (radius.value) flags.hideLocation = true
    if (flags.hideSpeed) flags.hidePace = true
    const ride = { ...sourceRide, privacy: flags, privateNotes: null }
    const available = visibleTrackStreams(streams.value ?? [], streamMetricVisibility(ride, null))
    const gps = withVisibleMetrics(axis.value, streamMetricVisibility(ride, null))
    const selected = isSegment.value
      ? segment(ride, gps, available, query.value)
      : { activity: ride, track: gps, bounds: null }
    if (!selected) return null
    const track = maskSharedPoints(selected.track, radius.value, gps)
    if (isSegment.value && !track.at(-1)?.distanceM) return null
    return {
      bounds: radius.value ? null : selected.bounds,
      activity: shareActivity(selected.activity, radius.value),
      track: flags.hideStartTime ? track.map((p) => ({ ...p, timestampMs: null })) : track,
    }
  })
  const rangePending = computed(
    () => isSegment.value && (!source.value || streams.value === undefined),
  )
  const invalidRange = computed(
    () => isSegment.value && !!source.value && streams.value !== undefined && !snapshot.value,
  )
  const activity = computed(() => {
    if (snapshot.value) return snapshot.value.activity
    if (!source.value) return undefined
    // Preserve view identity while the selection loads without flashing the full route or totals.
    return shareActivity({
      ...source.value,
      name: '',
      distance: 0,
      startTime: null,
      city: null,
      town: null,
      country: null,
      description: null,
      privateNotes: null,
      media: [],
      mapThumbnailUrl: null,
      calories: null,
      totalCycles: null,
      totalTimerTime: null,
      totalElapsedTime: null,
      pace: null,
      privacy: {
        ...source.value.privacy,
        hideMap: true,
        hideStartTime: true,
        hideLocation: true,
        hideHr: true,
        hidePower: true,
        hideCadence: true,
        hideSpeed: true,
        hideElevation: true,
      },
    })
  })
  const track = computed(() => snapshot.value?.track ?? [])
  const bounds = computed(() => snapshot.value?.bounds ?? null)
  return {
    activity,
    track,
    bounds,
    privacy,
    isSegment,
    invalidRange,
    rangePending,
    scopeKey,
    adjusted,
  }
}
