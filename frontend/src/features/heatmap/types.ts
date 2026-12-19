import type { ActivityType } from '@/features/activities/types'

export type HeatmapSportFilter = '' | 'bike' | 'run' | 'walk' | 'hike' | 'swim'

export interface HeatmapFilters {
  startDate: string | null
  endDate: string | null
  activityType: ActivityType | null
  sport: HeatmapSportFilter
  compareDistance?: number
  maxPoints?: number
}

export interface HeatmapTrack {
  id: string
  name: string
  activityType: ActivityType
  startTime: string | null
  timezone: string | null
  distance: number
  elevationGain: number | null
  totalTimerTime: number | null
  averageSpeed: number | null
  averageHr: number | null
  averagePower: number | null
  /** Ordered `[lng, lat]` WGS-84 coordinates. */
  points: [number, number][]
  breaks?: number[]
  hiddenFields?: string[]
}

export interface HeatmapData {
  tracks: HeatmapTrack[]
  totalActivities: number
  totalDistance: number
  totalElevationGain: number
  totalDuration: number
  totalPoints: number
  /** More activities matched than the server returned. */
  truncated: boolean
}

/** A geotagged photo drawn on the heatmap where it was taken. */
export interface FootprintPhoto {
  id: string
  latitude: number
  longitude: number
  /** Capture instant (ISO, UTC) when known. */
  takenAt: string | null
  /** Camera wall-clock capture time (ISO, no offset) when known. */
  takenLocal: string | null
  /** The ride in progress when it was taken, if any. */
  activityId: string | null
  activityName: string | null
  url: string
  thumbUrl: string
  width: number | null
  height: number | null
}

/** What the client read from a photo's EXIF, sent alongside the resized upload. */
export interface FootprintPhotoMeta {
  latitude: number
  longitude: number
  takenLocal: string | null
  offset: string | null
  sourceHash: string
}

/** Outcome of one import batch. */
export interface FootprintPhotoImportResult {
  imported: number
  duplicates: number
  /** Index within the batch and machine-readable reason. */
  failed: { index: number; reason: string }[]
}

/** Explorer tiles: zoom-14 map tiles the user's rides passed through. */
export interface ExplorerData {
  zoom: number
  rides: number
  tileCount: number
  clusterSize: number
  squareSize: number
  square: { x: number; y: number; size: number } | null
  tiles: [number, number][]
  clusterTiles: [number, number][]
  truncated: boolean
}
