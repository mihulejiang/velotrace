import type { ActivityStream } from '@/features/activities/types'
import { haversineMeters } from '@/features/activities/utils/map3d'
import { buildHeatElevation } from '../utils/heatElevation'
import type { TracePoint, SampleData } from '@/utils/rideRibbon/geometry'
import { buildHeatTraces } from '../utils/heatLines3d'

/** Synthetic ride fixtures available in the standalone preview. */
export type Sample = 'repeat' | 'climb' | 'flat'

export type { TracePoint, SampleData } from '@/utils/rideRibbon/geometry'

/** One full Jinhai Lake loop, four rides of the last two thirds, fifteen of the last third. */
async function repeatPaths(): Promise<TracePoint[][]> {
  const { default: route } = await import('../../../../demo/fixtures/a952657f3b0f7f10.json')
  const loop = route.points as [number, number][]
  const third = Math.round(loop.length / 3)
  const rides = [
    loop,
    ...Array.from({ length: 4 }, () => loop.slice(third)),
    ...Array.from({ length: 15 }, () => loop.slice(2 * third)),
  ]
  const { lines } = buildHeatTraces(rides, 12)
  const paths: TracePoint[][] = []
  const end = loop[loop.length - 1]!
  let distanceM = 0
  // Runs are emitted in ride order. Stop after the full loop to avoid drawing shared roads twice.
  for (const { geometry, properties } of lines.features) {
    const path: TracePoint[] = []
    for (const [lng, lat] of geometry.coordinates) {
      const prev = path[path.length - 1]
      if (prev) distanceM += haversineMeters(prev.lat, prev.lng, lat!, lng!)
      path.push({ lng: lng!, lat: lat!, value: properties.count, distanceM })
    }
    paths.push(path)
    const last = path[path.length - 1]!
    if (last.lng === end[0] && last.lat === end[1]) break
  }
  return paths
}

/** Fanqi Road and Liangshui River include separate timestamped GPS and elevation streams. */
async function elevationPaths(sample: 'climb' | 'flat'): Promise<TracePoint[][]> {
  const { default: page } =
    sample === 'climb'
      ? await import('../../../../demo/fixtures/1f5b4d5e552a8099.json')
      : await import('../../../../demo/fixtures/104be78e0166e965.json')
  const streams: ActivityStream[] = []
  for (const { id, stream_type, stream_waypoints } of page.items) {
    if (stream_type === 'map' || stream_type === 'elevation') {
      streams.push({ id, streamType: stream_type, waypoints: stream_waypoints, hrZones: null })
    }
  }
  return buildHeatElevation(streams)?.paths ?? []
}

/**
 * Loads only the requested local preview fixture.
 * @param sample - Scenario to draw.
 * @returns The continuous paths and their unscaled measurement range.
 * @throws If the fixture cannot load or contains no drawable segments.
 */
export async function loadSample(sample: Sample): Promise<SampleData> {
  const paths = sample === 'repeat' ? await repeatPaths() : await elevationPaths(sample)
  const lastPath = paths[paths.length - 1]
  const last = lastPath?.[lastPath.length - 1]
  if (!last) throw new Error(`No drawable paths in ${sample} sample`)
  const values = paths.flatMap((path) => path.map((point) => point.value))
  return { paths, distanceM: last.distanceM, min: Math.min(...values), max: Math.max(...values) }
}
