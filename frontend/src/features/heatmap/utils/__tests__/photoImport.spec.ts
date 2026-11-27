import { describe, expect, it } from 'vitest'

import {
  exifDateToIso,
  fallbackFingerprint,
  fitWithin,
  isAcceptedPhoto,
  isHeicFile,
  isInImportRange,
  isTakenDuringRide,
  isValidPosition,
  normalizeOffset,
  resolveImportRange,
} from '../photoImport'
import { photosToGeoJson } from '../photoMarkers'

describe('photo import helpers', () => {
  it('accepts phone photo formats by extension or MIME type', () => {
    expect(isAcceptedPhoto({ name: 'IMG_0001.HEIC', type: '' })).toBe(true)
    expect(isAcceptedPhoto({ name: 'a.jpeg', type: 'image/jpeg' })).toBe(true)
    expect(isAcceptedPhoto({ name: 'clip.mov', type: 'video/quicktime' })).toBe(false)
    expect(isAcceptedPhoto({ name: 'notes.txt', type: 'text/plain' })).toBe(false)
    expect(isHeicFile({ name: 'x.jpg', type: 'image/heif' })).toBe(true)
    expect(isHeicFile({ name: 'x.jpg', type: 'image/jpeg' })).toBe(false)
  })

  it('converts EXIF dates to ISO wall-clock time', () => {
    expect(exifDateToIso('2026:11:23 14:21:05')).toBe('2026-11-23T14:21:05')
    expect(exifDateToIso('0000:00:00 00:00:00')).toBeNull()
    expect(exifDateToIso(undefined)).toBeNull()
  })

  it('normalizes camera UTC offsets', () => {
    expect(normalizeOffset('+08:00')).toBe('+08:00')
    expect(normalizeOffset('-0530')).toBe('-05:30')
    expect(normalizeOffset('8')).toBeNull()
  })

  it('treats redacted GPS (NaN or 0/0) as no position', () => {
    expect(isValidPosition(39.99, 116.2)).toBe(true)
    expect(isValidPosition(0, 0)).toBe(false)
    expect(isValidPosition(Number.NaN, 116.2)).toBe(false)
    expect(isValidPosition(91, 0)).toBe(false)
    expect(isValidPosition(undefined, 1)).toBe(false)
  })

  it('fits a photo inside the upload size without upscaling', () => {
    expect(fitWithin(4032, 3024, 2048)).toEqual([2048, 1536])
    expect(fitWithin(800, 600, 2048)).toEqual([800, 600])
  })

  it('produces a stable 64-hex fingerprint without Web Crypto', () => {
    const a = fallbackFingerprint(new Uint8Array([1, 2, 3]), 3)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(fallbackFingerprint(new Uint8Array([1, 2, 3]), 3)).toBe(a)
    expect(fallbackFingerprint(new Uint8Array([1, 2, 4]), 3)).not.toBe(a)
  })

  it('turns photos into GeoJSON points at [longitude, latitude]', () => {
    const geo = photosToGeoJson([
      {
        id: 'p1',
        latitude: 39.99,
        longitude: 116.2,
        takenAt: null,
        takenLocal: null,
        activityId: null,
        activityName: null,
        url: '/u',
        thumbUrl: '/t',
        width: null,
        height: null,
      },
    ])
    expect(geo.features[0]?.geometry.coordinates).toEqual([116.2, 39.99])
    expect(geo.features[0]?.properties).toEqual({ id: 'p1', thumb: '/t' })
  })

  it('resolves import ranges in calendar months, clamped to month ends', () => {
    expect(resolveImportRange('3m', '', '', '2026-11-27')).toEqual({
      startDate: '2026-08-27',
      endDate: '2026-11-27',
    })
    expect(resolveImportRange('1m', '', '', '2026-03-31').startDate).toBe('2026-02-28')
    expect(resolveImportRange('6m', '', '', '2026-02-15').startDate).toBe('2025-08-15')
    expect(resolveImportRange('all', '', '', '2026-11-27')).toEqual({
      startDate: null,
      endDate: null,
    })
    expect(resolveImportRange('custom', '2026-01-01', '', '2026-11-27')).toEqual({
      startDate: '2026-01-01',
      endDate: null,
    })
  })

  it('keeps photos whose capture day is inside the range', () => {
    const range = { startDate: '2026-08-27', endDate: '2026-11-27' }
    expect(isInImportRange('2026-11-27T23:59:59', range)).toBe(true)
    expect(isInImportRange('2026-08-26T23:59:59', range)).toBe(false)
    expect(isInImportRange('2020-01-01T00:00:00', { startDate: null, endDate: null })).toBe(true)
  })

  it('matches a photo to a ride by instant, or by the ride wall clock without an offset', () => {
    const windows = [
      {
        startTime: '2026-11-22T23:07:00Z',
        endTime: '2026-11-23T00:08:46Z',
        startLocal: '2026-11-23T07:07:00',
        endLocal: '2026-11-23T08:08:46',
      },
    ]
    expect(isTakenDuringRide('2026-11-23T07:30:00', '+08:00', windows)).toBe(true)
    // Same wall clock in another zone is a different instant: not during the ride.
    expect(isTakenDuringRide('2026-11-23T07:30:00', '+01:00', windows)).toBe(false)
    expect(isTakenDuringRide('2026-11-23T07:45:00', null, windows)).toBe(true)
    expect(isTakenDuringRide('2026-11-23T09:00:00', null, windows)).toBe(false)
    expect(isTakenDuringRide('2026-11-23T07:30:00', null, [])).toBe(false)
  })
})
