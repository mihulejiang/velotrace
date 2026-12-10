import { describe, expect, it } from 'vitest'

import type { RoutePlace } from '@/features/activities/utils/routePlaces'

import type { FootprintPhoto } from '../../types'
import { groupPhotos, nearestPlaceLabel } from '../photoGroups'

function photo(
  id: string,
  latitude: number,
  longitude: number,
  taken: string | null,
  activityId: string | null,
): FootprintPhoto {
  return {
    id,
    latitude,
    longitude,
    takenAt: null,
    takenLocal: taken,
    activityId,
    activityName: activityId ? `Ride ${activityId}` : null,
    url: `/p/${id}.jpg`,
    thumbUrl: `/p/${id}-t.jpg`,
    width: null,
    height: null,
  }
}

// Newest first, as the photos API lists them. a/b/c lie within a few hundred metres;
// d is about 20 km away.
const PHOTOS = [
  photo('a', 40.0, 116.3, '2026-11-20T10:00:00', 'r2'),
  photo('d', 40.18, 116.3, '2026-11-02T09:00:00', 'r1'),
  photo('b', 40.002, 116.301, '2026-10-05T08:00:00', 'r1'),
  photo('c', 40.001, 116.299, '2026-10-05T07:30:00', 'r1'),
  photo('e', 40.18, 116.301, null, null),
]

describe('groupPhotos', () => {
  it('puts photos taken close together in one place, biggest place first', () => {
    const groups = groupPhotos(PHOTOS, 'place')
    expect(groups.map((g) => g.photos.map((p) => p.id))).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ])
    // Rides ordered by how many of the place's photos they hold.
    expect(groups[0]!.activityIds).toEqual(['r1', 'r2'])
    expect(groups[0]!.firstTaken).toBe('2026-10-05T07:30:00')
    expect(groups[0]!.lastTaken).toBe('2026-11-20T10:00:00')
    expect(groups[1]!.activityIds).toEqual(['r1'])
    const [lng, lat] = groups[0]!.center
    expect(lat).toBeCloseTo(40.001, 3)
    expect(lng).toBeCloseTo(116.3, 3)
  })

  it('keeps place ids stable when photos are added', () => {
    const before = groupPhotos(PHOTOS, 'place').map((g) => g.id)
    const after = groupPhotos(
      [photo('z', 40.0005, 116.3, '2026-12-01T10:00:00', 'r3'), ...PHOTOS],
      'place',
    )
    expect(after.map((g) => g.id)).toEqual(before)
  })

  it('groups by ride, latest ride first, photos outside a ride last', () => {
    const groups = groupPhotos(PHOTOS, 'ride')
    expect(groups.map((g) => [g.id, g.photos.length])).toEqual([
      ['ride:r2', 1],
      ['ride:r1', 3],
      ['ride:', 1],
    ])
  })

  it('groups by month, latest first, photos without a time last', () => {
    const groups = groupPhotos(PHOTOS, 'month')
    expect(groups.map((g) => [g.id, g.photos.length])).toEqual([
      ['month:2026-11', 2],
      ['month:2026-10', 2],
      ['month:', 1],
    ])
  })

  it('returns nothing for no photos', () => {
    expect(groupPhotos([], 'place')).toEqual([])
  })
})

describe('nearestPlaceLabel', () => {
  const place = (lat: number, sub: string | null): RoutePlace => ({
    distanceM: 0,
    latitude: lat,
    longitude: 116.3,
    locality: '北京市',
    sublocality: sub,
    region: null,
  })

  it('names a spot after the nearest route point that has a name', () => {
    const places = [place(40.0, '海淀区'), place(40.1, null), place(40.3, '昌平区')]
    expect(nearestPlaceLabel(places, 40.02, 116.3)).toBe('北京市 · 海淀区')
    // The point at 40.1 is nearer but unnamed past the district level: its town still names it.
    expect(nearestPlaceLabel(places, 40.11, 116.3)).toBe('北京市')
    expect(nearestPlaceLabel(places, 40.29, 116.3)).toBe('北京市 · 昌平区')
  })

  it('has no name when no point resolved', () => {
    const blank: RoutePlace = { ...place(40, null), locality: null }
    expect(nearestPlaceLabel([blank], 40, 116.3)).toBeNull()
    expect(nearestPlaceLabel([], 40, 116.3)).toBeNull()
  })
})
