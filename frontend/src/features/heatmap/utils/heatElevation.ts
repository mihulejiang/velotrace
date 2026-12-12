import type { ActivityStream } from '@/features/activities/types'
import { buildAlignedTrack } from '@/features/activities/utils/trackTelemetry'
import { elevationSamples } from '@/utils/rideRibbon/elevation'
import type { SampleData } from '@/utils/rideRibbon/geometry'

/**
 * Align the selected ride's elevation with its GPS samples without bridging missing stretches.
 * @param streams - Activity streams for a single ride.
 * @returns Drawable paths with original heights in metres, or null if no segment has relief data.
 */
export function buildHeatElevation(streams: readonly ActivityStream[]): SampleData | null {
  const inputs = streams.filter((s) => s.streamType === 'map' || s.streamType === 'elevation')
  return elevationSamples(buildAlignedTrack(inputs))
}
