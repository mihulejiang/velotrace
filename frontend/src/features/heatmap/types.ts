import type { ActivityType } from '@/features/activities/types'

export type HeatmapSportFilter = '' | 'bike' | 'run' | 'walk' | 'hike' | 'swim'

export interface HeatmapFilters {
  startDate: string | null
  endDate: string | null
  activityType: ActivityType | null
  sport: HeatmapSportFilter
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
