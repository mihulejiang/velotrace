import { deflateRawSync, gzipSync } from 'node:zlib'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { gzipCompress, gzipDecompress } from '@/local/db/crypto'
import { LocalDatabase } from '@/local/db/database'
import { MemoryLocalSqlDriver } from '@/local/db/driver'
import { parseFieldClocks } from '@/local/db/hlc'
import { buildLocalRequest } from '@/local/handlers/httpHelpers'
import {
  importStravaGearCsvBytes,
  normalizeStravaSportName,
  parseStravaActivitiesCsv,
  parseStravaCsvDateMs,
  resolveStravaActivityType,
  STRAVA_ZH_SPORT_TO_EN,
} from '@/local/handlers/bulkImport'
import { checkIfMatch, resolveLocalMediaUrl } from '@/local/handlers/httpHelpers'
import { installLocalMobile, uninstallLocalMobile } from '@/local/install'
import { isZipBlob, openZipArchive, openZipBlob, ZipFormatError } from '@/local/parsers/zipReader'
import { LocalApiEngine } from '@/local/router'
import * as parser from '@/local/workers/parseClient'
import { toLocalDateTimeString } from '@/local/compute/metrics'

import { NodeSqliteDriver } from './nodeSqliteDriver'

interface ZipInputEntry {
  name: string | Uint8Array
  data: Uint8Array | string
  deflate?: boolean
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]!
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Builds a valid standard ZIP buffer (Stored or Deflate) for synthetic tests. */
function buildTestZip(entries: ZipInputEntry[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = typeof entry.name === 'string' ? enc.encode(entry.name) : entry.name
    const flags = typeof entry.name === 'string' ? 0x0800 : 0
    const raw = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data
    const method = entry.deflate ? 8 : 0
    const payload = entry.deflate ? new Uint8Array(deflateRawSync(raw)) : raw
    const checksum = crc32(raw)

    const localHeader = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(localHeader.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, method, true)
    lv.setUint32(14, checksum, true)
    lv.setUint32(18, payload.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, nameBytes.length, true)
    localHeader.set(nameBytes, 30)

    localParts.push(localHeader, payload)

    const centralHeader = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(centralHeader.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, method, true)
    cv.setUint32(16, checksum, true)
    cv.setUint32(20, payload.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    centralHeader.set(nameBytes, 46)
    centralParts.push(centralHeader)

    offset += localHeader.length + payload.length
  }

  const cdStart = offset
  let cdSize = 0
  for (const part of centralParts) cdSize += part.length

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdStart, true)

  const totalLen = offset + cdSize + eocd.length
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

function sampleGpxXml(name: string, startIso: string, type = 'cycling', latBase = 31.23): string {
  const baseMs = Date.parse(startIso)
  const pts = Array.from({ length: 12 }, (_, i) => {
    const iso = new Date(baseMs + i * 5000).toISOString()
    return `<trkpt lat="${(latBase + i * 0.0005).toFixed(6)}" lon="${(121.47 + i * 0.0005).toFixed(6)}"><ele>${(20 + i).toFixed(1)}</ele><time>${iso}</time></trkpt>`
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <trk><name>${name}</name><type>${type}</type><trkseg>${pts}</trkseg></trk>
</gpx>`
}

// Minimal valid JPEG magic bytes header + EOI marker.
const SYNTHETIC_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
])
// Minimal synthetic MP4 ftyp box (must be ignored by image validator).
const SYNTHETIC_MP4 = new Uint8Array([
  0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
])

async function apiJson<T>(
  engine: LocalApiEngine,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
  const res = await engine.handleRequest(
    buildLocalRequest(`http://local.velotrace/api/v1${path}`, init),
  )
  const text = await res.text()
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T }
}

interface BulkJobDto {
  id: string
  kind: string
  status: string
  import_source: string
  files_total: number
  files_done: number
  files_failed: number
  activity_ids: string[]
}

async function waitForBulkJob(engine: LocalApiEngine, jobId: string): Promise<BulkJobDto> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const res = await apiJson<BulkJobDto>(engine, `/jobs/${jobId}`)
    if (res.data.status === 'succeeded' || res.data.status === 'failed') {
      return res.data
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Bulk import job ${jobId} did not complete in time`)
}

describe('zipReader', () => {
  it('reads only the signature, tail, directory, and requested local headers and payloads', async () => {
    const zip = buildTestZip([
      { name: 'padding', data: new Uint8Array(80_000) },
      { name: 'sample.txt', data: 'hello' },
      { name: 'compressed.txt', data: 'world', deflate: true },
    ])
    const blob = new Blob([zip])
    const slice = vi.spyOn(blob, 'slice')
    const fullRead = vi.fn<Blob['arrayBuffer']>(() => {
      throw new Error('Whole archive read')
    })
    Object.defineProperty(blob, 'arrayBuffer', { value: fullRead })
    expect(await isZipBlob(blob)).toBe(true)
    expect(await isZipBlob(new Blob(['GPX']))).toBe(false)
    const archive = await openZipBlob(blob)
    expect(archive.entries).toEqual(openZipArchive(zip).entries)
    expect(await archive.readEntry('missing')).toBeNull()
    await expect(archive.readEntry('sample.txt', 4)).rejects.toMatchObject({ code: 'too_large' })
    expect(new TextDecoder().decode((await archive.readEntry('sample.txt'))!)).toBe('hello')
    const deflated = archive.entries[2]!
    expect(new TextDecoder().decode((await archive.readEntry(deflated))!)).toBe('world')
    expect(fullRead).not.toHaveBeenCalled()
    const storedOffset = 30 + 'padding'.length + 80_000
    const storedStart = storedOffset + 30 + 'sample.txt'.length
    const compressedStart = deflated.localHeaderOffset + 30 + deflated.name.length
    const cdOffset = new DataView(zip.buffer).getUint32(zip.length - 6, true)
    expect(slice.mock.calls).toEqual([
      [0, 4],
      [blob.size - 65_577, blob.size],
      [cdOffset, zip.length - 22],
      [storedOffset, storedOffset + 30],
      [storedStart, storedStart + 5],
      [deflated.localHeaderOffset, deflated.localHeaderOffset + 30],
      [compressedStart, compressedStart + deflated.compressedSize],
    ])
  })

  it.each([0, 65_535])(
    'opens ZIP64 with a %i-byte comment, reading the 56-byte record separately only outside the tail',
    async (commentSize) => {
      const zip = buildTestZip([{ name: 'test', data: 'ok' }])
      const offset = zip.length - 22
      const zip64 = new Uint8Array(offset + 56 + 20 + 22 + commentSize)
      zip64.set(zip.subarray(0, offset))
      const view = new DataView(zip64.buffer, offset)
      const original = new DataView(zip.buffer, offset)
      view.setUint32(0, 0x06064b50, true)
      view.setUint32(4, 44, true)
      view.setUint32(24, 1, true)
      view.setUint32(32, 1, true)
      view.setUint32(40, original.getUint32(12, true), true)
      view.setUint32(48, original.getUint32(16, true), true)
      view.setUint32(56, 0x07064b50, true)
      view.setUint32(64, offset, true)
      view.setUint32(72, 1, true)
      view.setUint32(76, 0x06054b50, true)
      zip64.fill(0xff, offset + 84, offset + 96)
      view.setUint16(96, commentSize, true)
      const blob = new Blob([zip64])
      const slice = vi.spyOn(blob, 'slice')
      const archive = await openZipBlob(blob)
      expect(archive.entries).toEqual(openZipArchive(zip64).entries)
      expect(slice.mock.calls).toHaveLength(commentSize ? 3 : 2)
      const recordReads = slice.mock.calls.filter(([start]) => start === offset)
      expect(recordReads).toEqual(commentSize ? [[offset, offset + 56]] : [])
      expect(Array.from((await archive.readEntry('test'))!)).toEqual([111, 107])
    },
  )

  it('enforces the same entry validation and CRC on the Blob path before returning any data', async () => {
    const zip = buildTestZip([{ name: 'test', data: 'ok' }])
    await expect(openZipBlob(new Blob([zip]), { maxEntries: 0 })).rejects.toMatchObject({
      code: 'too_large',
    })
    await expect(openZipBlob(new Blob([zip]), { maxEntryBytes: 1 })).rejects.toMatchObject({
      code: 'too_large',
    })
    await expect(
      openZipBlob(new Blob([zip]), { maxTotalUncompressedBytes: 1 }),
    ).rejects.toMatchObject({ code: 'too_large' })
    await expect(
      openZipBlob(new Blob([buildTestZip([{ name: '../bad', data: 'x' }])])),
    ).rejects.toMatchObject({ code: 'unsafe_entry' })
    zip[34] = 0
    const archive = await openZipBlob(new Blob([zip]))
    await expect(archive.readEntry('test')).rejects.toThrow(/Corrupt ZIP entry/)
    new DataView(zip.buffer).setUint32(zip.length - 6, zip.length, true)
    await expect(openZipBlob(new Blob([zip]))).rejects.toMatchObject({ code: 'invalid_zip' })
  })

  it('can transfer a stored entry without detaching the input archive or subsequent entries', async () => {
    const zip = buildTestZip([
      { name: 'first', data: 'first' },
      { name: 'second', data: 'second' },
    ])
    const reader = openZipArchive(zip)
    const first = (await reader.readEntry('first'))!
    expect(first.buffer.byteLength).toBe(first.byteLength)
    structuredClone(first, { transfer: [first.buffer] })
    expect(first.byteLength).toBe(0)
    expect(zip.byteLength).toBeGreaterThan(0)
    expect(new TextDecoder().decode((await reader.readEntry('second'))!)).toBe('second')
  })

  it('reads Stored and Deflate entries and unwraps a single top-level wrapper folder ignoring hidden dirs', async () => {
    const zip = buildTestZip([
      { name: 'export_demo/activities.csv', data: 'a,b\n1,2\n', deflate: true },
      { name: 'export_demo/activities/ride.gpx', data: '<gpx/>', deflate: false },
      { name: '__MACOSX/export_demo/._activities.csv', data: 'meta', deflate: false },
      { name: '.Spotlight-V100/Store-V2/index.dat', data: 'os-meta', deflate: false },
    ])

    const archive = openZipArchive(zip)
    expect(archive.wrapperPrefix).toBe('export_demo/')
    expect(archive.has('activities.csv')).toBe(true)
    expect(archive.has('activities/ride.gpx')).toBe(true)

    const csv = await archive.readEntry('activities.csv')
    expect(new TextDecoder().decode(csv!)).toBe('a,b\n1,2\n')
    const gpx = await archive.readEntry('activities/ride.gpx')
    expect(new TextDecoder().decode(gpx!)).toBe('<gpx/>')
  })

  it('decodes Info-ZIP 0x7075 Unicode Path extra field and CP437 filenames', () => {
    // Build a single-entry ZIP without UTF-8 flag, using CP437 byte 0x82 ('é') + 0x7075 Unicode override.
    const rawNameBytes = new Uint8Array([0x63, 0x61, 0x66, 0x82, 0x2e, 0x74, 0x78, 0x74]) // "café.txt" in CP437
    const payload = new TextEncoder().encode('ok')
    const dataCrc = crc32(payload)
    const unicodeBytes = new TextEncoder().encode('中文路径/骑行.txt')
    const extra = new Uint8Array(4 + 1 + 4 + unicodeBytes.length)
    const ev = new DataView(extra.buffer)
    ev.setUint16(0, 0x7075, true)
    ev.setUint16(2, 1 + 4 + unicodeBytes.length, true)
    extra[4] = 1
    ev.setUint32(5, crc32(rawNameBytes), true)
    extra.set(unicodeBytes, 9)

    const lh = new Uint8Array(30 + rawNameBytes.length)
    const lv = new DataView(lh.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint32(14, dataCrc, true)
    lv.setUint32(18, payload.length, true)
    lv.setUint32(22, payload.length, true)
    lv.setUint16(26, rawNameBytes.length, true)
    lh.set(rawNameBytes, 30)

    const chWithUnicode = new Uint8Array(46 + rawNameBytes.length + extra.length)
    const cv = new DataView(chWithUnicode.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint32(16, dataCrc, true)
    cv.setUint32(20, payload.length, true)
    cv.setUint32(24, payload.length, true)
    cv.setUint16(28, rawNameBytes.length, true)
    cv.setUint16(30, extra.length, true)
    cv.setUint32(42, 0, true)
    chWithUnicode.set(rawNameBytes, 46)
    chWithUnicode.set(extra, 46 + rawNameBytes.length)

    const cdStart = lh.length + payload.length
    const eocd = new Uint8Array(22)
    const eov = new DataView(eocd.buffer)
    eov.setUint32(0, 0x06054b50, true)
    eov.setUint16(8, 1, true)
    eov.setUint16(10, 1, true)
    eov.setUint32(12, chWithUnicode.length, true)
    eov.setUint32(16, cdStart, true)

    const zipWithUnicode = new Uint8Array(cdStart + chWithUnicode.length + eocd.length)
    zipWithUnicode.set(lh, 0)
    zipWithUnicode.set(payload, lh.length)
    zipWithUnicode.set(chWithUnicode, cdStart)
    zipWithUnicode.set(eocd, cdStart + chWithUnicode.length)

    expect(openZipArchive(zipWithUnicode).has('中文路径/骑行.txt')).toBe(true)

    // Without 0x7075 extra field, invalid UTF-8 byte 0x82 falls back cleanly to CP437 ('é').
    const chCp437 = new Uint8Array(46 + rawNameBytes.length)
    chCp437.set(chWithUnicode.subarray(0, 46 + rawNameBytes.length))
    new DataView(chCp437.buffer).setUint16(30, 0, true)
    const eocd2 = new Uint8Array(eocd)
    new DataView(eocd2.buffer).setUint32(12, chCp437.length, true)
    const zipCp437 = new Uint8Array(cdStart + chCp437.length + eocd2.length)
    zipCp437.set(lh, 0)
    zipCp437.set(payload, lh.length)
    zipCp437.set(chCp437, cdStart)
    zipCp437.set(eocd2, cdStart + chCp437.length)
    expect(openZipArchive(zipCp437).has('café.txt')).toBe(true)
  })

  it('rejects zip-slip path traversal and size bombs', () => {
    const traversalZip = buildTestZip([{ name: '../outside.txt', data: 'bad' }])
    expect(() => openZipArchive(traversalZip)).toThrow(ZipFormatError)

    const hugeLimitZip = buildTestZip([{ name: 'a.txt', data: '0123456789' }])
    expect(() => openZipArchive(hugeLimitZip, { maxEntryBytes: 5 })).toThrow(ZipFormatError)
    expect(() => openZipArchive(hugeLimitZip, { maxEntries: 0 })).toThrow(ZipFormatError)
  })

  it('compresses and decompresses large (>256 KiB) stream payloads without backpressure deadlock', async () => {
    const payload = new Uint8Array(300 * 1024)
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = (i * 31) & 0xff
    }
    const compressed = await gzipCompress(payload)
    const roundTripped = await gzipDecompress(compressed)
    expect(roundTripped.byteLength).toBe(payload.byteLength)
    expect(roundTripped[0]).toBe(payload[0])
    expect(roundTripped[payload.length - 1]).toBe(payload[payload.length - 1])
  })
})

describe('Strava localization helpers', () => {
  it('parses English, Chinese 24h/12h (including comma variants), and ISO dates', () => {
    expect(parseStravaCsvDateMs('Oct 21, 2023, 7:41:47 AM')).toBe(Date.UTC(2023, 9, 21, 7, 41, 47))
    expect(parseStravaCsvDateMs('2026年12月10日 12:20:14')).toBe(Date.UTC(2026, 11, 10, 12, 20, 14))
    expect(parseStravaCsvDateMs('2026年3月8日 下午 2:05:09')).toBe(Date.UTC(2026, 2, 8, 14, 5, 9))
    expect(parseStravaCsvDateMs('2026年3月8日, 上午9:13:52')).toBe(Date.UTC(2026, 2, 8, 9, 13, 52))
    expect(parseStravaCsvDateMs('2026年3月8日，下午 2:05:09')).toBe(Date.UTC(2026, 2, 8, 14, 5, 9))
    expect(parseStravaCsvDateMs('2026年3月8日 上午12:05:09')).toBe(Date.UTC(2026, 2, 8, 0, 5, 9))
    expect(parseStravaCsvDateMs('2026-03-08T09:13:52Z')).toBe(Date.UTC(2026, 2, 8, 9, 13, 52))
    expect(parseStravaCsvDateMs('not a date')).toBeNull()
  })

  it('normalizes every Chinese and spaced English Strava sport name to a valid ActivityType', () => {
    for (const [zhName, canonicalEn] of Object.entries(STRAVA_ZH_SPORT_TO_EN)) {
      expect(normalizeStravaSportName(zhName)).toBe(canonicalEn)
      expect(
        resolveStravaActivityType(zhName),
        `Expected ${zhName} (${canonicalEn}) to resolve`,
      ).not.toBeNull()
    }

    const spacedEnglishCases: Array<[string, string]> = [
      ['Mountain Bike Ride', 'mtb_ride'],
      ['Gravel Ride', 'gravel_ride'],
      ['Virtual Ride', 'virtual_ride'],
      ['E-Bike Ride', 'ebike_ride'],
      ['E-Mountain Bike Ride', 'ebike_mountain_ride'],
      ['Indoor Ride', 'indoor_ride'],
      ['Commuting Ride', 'commuting_ride'],
      ['Trail Run', 'trail_run'],
      ['Virtual Run', 'virtual_run'],
      ['Weight Training', 'strength_training'],
      ['Inline Skate', 'inline_skating'],
      ['Table Tennis', 'table_tennis'],
      ['High Intensity Interval Training', 'hiit'],
      ['Stand Up Paddling', 'stand_up_paddling'],
      ['Alpine Ski', 'alpine_ski'],
      ['Nordic Ski', 'nordic_ski'],
      ['Jump Rope', 'jump_rope'],
      ['Ice Skate', 'ice_skate'],
      ['Elliptical', 'cardio_training'],
      ['Stair Stepper', 'cardio_training'],
    ]
    for (const [label, expected] of spacedEnglishCases) {
      expect(resolveStravaActivityType(label)).toBe(expected)
    }

    // Truncated single row skips that row instead of aborting valid rows.
    const partialCsv = new TextEncoder().encode(
      'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Activity Gear,Filename\n' +
        '1,Oct 21 2023,BadShortRow\n' +
        '2,"Oct 21, 2023, 7:41:47 AM",Good Ride,Mountain Bike Ride,,Bike,activities/good.fit\n',
    )
    const parsed = parseStravaActivitiesCsv(partialCsv)
    expect(parsed).not.toBeNull()
    expect(Array.from(parsed!.keys())).toEqual(['good.fit'])
  })
})

describe('LocalApiEngine Strava & Generic bulk import', () => {
  const drivers: NodeSqliteDriver[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const d of drivers) d.cleanup()
    drivers.length = 0
  })

  it('joins GB18030 filenames and manifest data to GBK gear CSV data, preserving the Strava id and clock', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)
    const enc = new TextEncoder()
    const ride = [0xc6, 0xef, 0xd0, 0xd0] // 骑行 in GBK
    const title = [0x95, 0x34, 0xb2, 0x35, ...ride] // 𠮷骑行 uses four-byte GB18030 and two-byte GBK
    const name = new Uint8Array([...enc.encode('activities/'), ...title, ...enc.encode('.gpx')])
    const manifest = new Uint8Array([
      ...enc.encode(
        'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Activity Gear,Filename\n98765432101234567,2026-12-10T00:00:00Z,',
      ),
      ...title,
      ...enc.encode(','),
      ...ride,
      ...enc.encode(',,'),
      ...ride,
      ...enc.encode(','),
      ...name,
    ])
    const bike = new Uint8Array([
      ...enc.encode('Bike Name,Bike Brand,Bike Model\n'),
      ...ride,
      ...enc.encode(',Trek,FX3'),
    ])
    expect(parseStravaActivitiesCsv(manifest)?.get('𠮷骑行.gpx')?.activityType).toBe('Ride')
    const zip = buildTestZip([
      { name: 'activities.csv', data: manifest },
      { name: 'bikes.csv', data: bike },
      { name, data: sampleGpxXml('raw', '2026-12-10T00:00:00Z') },
    ])
    expect(openZipArchive(zip).has('activities/𠮷骑行.gpx')).toBe(true)
    const result = await engine.ingestArchive(new Blob([zip]), 'rides.zip')
    expect(result.createdCount).toBe(1)
    const fromBytes = await engine.ingestArchive(zip, 'rides.zip')
    expect(fromBytes).toMatchObject({ createdCount: 0, duplicateCount: 1, gearsCreated: 0 })
    const row = await db.queryOne<{
      strava_activity_id: string
      name: string
      nickname: string
      field_clocks_json: string
    }>(
      'SELECT a.name, a.strava_activity_id, a.field_clocks_json, g.nickname FROM activities a JOIN gears g ON g.id = a.gear_id',
    )
    expect(row).toMatchObject({
      name: '𠮷骑行',
      nickname: '骑行',
      strava_activity_id: '98765432101234567',
    })
    expect(parseFieldClocks(row!.field_clocks_json).strava_activity_id).toBeDefined()
  })

  it('uses bounded Blob reads for multipart ZIPs and transfers only per-file byte buffers on upload', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const engine = new LocalApiEngine(db)
    const parse = vi.spyOn(parser, 'parseActivityFileInWorker')
    const gpx = sampleGpxXml('Raw', '2026-12-10T00:00:00Z')
    const file = new File([buildTestZip([{ name: 'ride.gpx', data: gpx }])], 'rides.zip')
    const fullRead = vi.fn<Blob['arrayBuffer']>(() => {
      throw new Error('Read entire ZIP')
    })
    Object.defineProperty(file, 'arrayBuffer', { value: fullRead })
    const form = new FormData()
    form.append('file', file)
    const bulk = await apiJson<BulkJobDto>(engine, '/activities/bulk-import', {
      method: 'POST',
      body: form,
    })
    expect(fullRead).not.toHaveBeenCalled()
    expect(bulk.status).toBe(202)
    expect((await waitForBulkJob(engine, bulk.data.id)).files_done).toBe(1)
    const single = new FormData()
    single.append('file', new File([gpx], 'single.gpx'))
    const upload = await apiJson<BulkJobDto>(engine, '/activities/upload', {
      method: 'POST',
      body: single,
    })
    expect(upload.data.status).toBe('succeeded')
    expect(parse.mock.calls.map(([, name, options]) => [name, options?.transferBytes])).toEqual([
      ['ride.gpx', true],
      ['single.gpx', true],
    ])
  })

  it('imports a Chinese Strava ZIP end-to-end (gear, gzipped activities, photos, ignores routes) idempotently', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)

    const gpxRide = sampleGpxXml('Device Raw Name', '2026-12-10T04:20:14Z', 'cycling', 31.2)
    const gpxGravelGz = new Uint8Array(
      gzipSync(
        new TextEncoder().encode(
          sampleGpxXml('Device Gravel', '2026-12-09T05:39:47Z', 'cycling', 31.3),
        ),
      ),
    )
    const routeGpx = sampleGpxXml('Planned Route Only', '2026-12-01T00:00:00Z', 'cycling', 31.4)

    const activitiesCsv =
      '\uFEFF' +
      [
        '活动 ID,活动日期,活动名称,活动类型,活动描述,活动装备,文件名,媒体',
        '1001,2026年12月10日 12:20:14,周末绕圈拉练,骑行,"迎风巡航,状态极佳",公路车一号,activities/1001.gpx,||media/shot1.jpg|media/clip.mp4|',
        '1002,2026年12月9日 13:39:47,河堤碎石探索,砾石骑行,轻度越野,公路车一号,activities/1002.gpx.gz,',
      ].join('\n')

    const bikesCsv =
      '\uFEFF自行车名,自行车品牌,自行车型号,自行车默认的运动类型\n公路车一号,BrandAlpha,RoadPro,骑行\n'
    const shoesCsv = '\uFEFF鞋名,鞋品牌,鞋型号\n'

    const zipBytes = buildTestZip([
      { name: 'activities.csv', data: activitiesCsv, deflate: true },
      { name: 'bikes.csv', data: bikesCsv, deflate: true },
      { name: 'shoes.csv', data: shoesCsv, deflate: true },
      { name: 'activities/1001.gpx', data: gpxRide, deflate: true },
      { name: 'activities/1002.gpx.gz', data: gpxGravelGz, deflate: false },
      { name: 'routes/planned.gpx', data: routeGpx, deflate: true },
      { name: 'media/shot1.jpg', data: SYNTHETIC_JPEG, deflate: false },
      { name: 'media/clip.mp4', data: SYNTHETIC_MP4, deflate: false },
    ])

    const form = new FormData()
    form.append('file', new File([zipBytes], 'strava_export_zh.zip', { type: 'application/zip' }))

    const res = await apiJson<BulkJobDto>(engine, '/activities/bulk-import?source=strava', {
      method: 'POST',
      body: form,
    })

    expect(res.status).toBe(202)
    expect(res.data.kind).toBe('activity_bulk_import')
    expect(res.data.status).toBe('running')
    expect(res.data.import_source).toBe('strava')
    expect(res.data.files_total).toBe(2)

    const completedJob = await waitForBulkJob(engine, res.data.id)
    expect(completedJob.status).toBe('succeeded')
    expect(completedJob.files_done).toBe(2)
    expect(completedJob.files_failed).toBe(0)
    expect(completedJob.activity_ids).toHaveLength(2)

    // Verify GET /jobs and GET /jobs/{id}
    const jobsList = await apiJson<{ items: Array<{ id: string; kind: string }> }>(
      engine,
      '/jobs?kind=activity_bulk_import&num_records=1',
    )
    expect(jobsList.status).toBe(200)
    expect(jobsList.data.items).toHaveLength(1)
    expect(jobsList.data.items[0]!.id).toBe(res.data.id)

    const jobSingle = await apiJson<{ id: string; files_done: number }>(
      engine,
      `/jobs/${res.data.id}`,
    )
    expect(jobSingle.status).toBe(200)
    expect(jobSingle.data.files_done).toBe(2)

    // Verify auto-imported bike gear
    const gears = await apiJson<{
      total: number
      items: Array<{ id: string; nickname: string; brand: string; model: string }>
    }>(engine, '/gears')
    expect(gears.data.total).toBe(1)
    const bike = gears.data.items[0]!
    expect(bike.nickname).toBe('公路车一号')
    expect(bike.brand).toBe('BrandAlpha')
    expect(bike.model).toBe('RoadPro')

    // Verify imported activities (routes/planned.gpx was ignored!)
    const list = await apiJson<{
      total: number
      items: Array<{
        id: string
        name: string
        description: string | null
        activity_type: string
        gear_id: string | null
        media: Array<{ id: string; media_type: string; url: string }>
      }>
    }>(engine, '/activities')
    expect(list.data.total).toBe(2)

    const roadRide = list.data.items.find((a) => a.name === '周末绕圈拉练')!
    const gravelRide = list.data.items.find((a) => a.name === '河堤碎石探索')!
    expect(roadRide).toBeDefined()
    expect(roadRide.description).toBe('迎风巡航,状态极佳')
    expect(roadRide.activity_type).toBe('ride')
    expect(roadRide.gear_id).toBe(bike.id)
    // Valid JPEG attached, MP4 skipped
    expect(roadRide.media).toHaveLength(1)

    expect(gravelRide).toBeDefined()
    expect(gravelRide.activity_type).toBe('gravel_ride')
    expect(gravelRide.gear_id).toBe(bike.id)

    // Re-importing the exact same ZIP must not duplicate gears, activities, or media
    const form2 = new FormData()
    form2.append('file', new File([zipBytes], 'strava_export_zh.zip', { type: 'application/zip' }))
    const res2 = await apiJson<BulkJobDto>(engine, '/activities/bulk-import?source=strava', {
      method: 'POST',
      body: form2,
    })
    expect(res2.status).toBe(202)
    const completed2 = await waitForBulkJob(engine, res2.data.id)
    expect(completed2.files_done).toBe(2)
    expect(completed2.activity_ids).toHaveLength(0)

    const gearsAfter = await apiJson<{ total: number }>(engine, '/gears')
    const actsAfter = await apiJson<{
      total: number
      items: Array<{ id: string; media: unknown[] }>
    }>(engine, '/activities')
    expect(gearsAfter.data.total).toBe(1)
    expect(actsAfter.data.total).toBe(2)
    expect(actsAfter.data.items.find((a) => a.id === roadRide.id)!.media).toHaveLength(1)
  })

  it('supports single-wrapper English/Traditional Strava ZIP without Media column and generic ZIPs', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const engine = new LocalApiEngine(db)

    const enCsv = [
      'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Activity Gear,Filename',
      '2001,"Oct 21, 2023, 7:41:47 AM",Morning Commute,Ride,Sunny,City Bike,activities/2001.gpx',
    ].join('\n')
    const enBikes = 'Bike Name,Bike Brand,Bike Model\nCity Bike,Trek,FX3\n'
    const wrappedZip = buildTestZip([
      { name: 'export_en_wrap/activities.csv', data: enCsv, deflate: true },
      { name: 'export_en_wrap/bikes.csv', data: enBikes, deflate: true },
      {
        name: 'export_en_wrap/activities/2001.gpx',
        data: sampleGpxXml('Raw', '2023-10-21T07:41:47Z'),
        deflate: true,
      },
    ])

    const formStrava = new FormData()
    formStrava.append('file', new File([wrappedZip], 'export_en.zip', { type: 'application/zip' }))
    const stravaRes = await apiJson<BulkJobDto>(engine, '/activities/bulk-import?source=strava', {
      method: 'POST',
      body: formStrava,
    })
    expect(stravaRes.status).toBe(202)
    const stravaDone = await waitForBulkJob(engine, stravaRes.data.id)
    expect(stravaDone.files_done).toBe(1)
    expect(stravaDone.activity_ids).toHaveLength(1)

    // Generic ZIP import
    const genericZip = buildTestZip([
      {
        name: 'folder/generic-ride.gpx',
        data: sampleGpxXml('Generic Ride', '2026-08-01T06:00:00Z', 'cycling', 32.1),
        deflate: true,
      },
    ])
    const formGeneric = new FormData()
    formGeneric.append('file', new File([genericZip], 'rides.zip', { type: 'application/zip' }))
    const genericRes = await apiJson<BulkJobDto>(engine, '/activities/bulk-import?source=generic', {
      method: 'POST',
      body: formGeneric,
    })
    expect(genericRes.status).toBe(202)
    const genericDone = await waitForBulkJob(engine, genericRes.data.id)
    expect(genericDone.import_source).toBe('generic')
    expect(genericDone.files_done).toBe(1)
    expect(genericDone.activity_ids).toHaveLength(1)
  })

  it('supports standalone Chinese/English Strava gear CSV endpoints idempotently', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const engine = new LocalApiEngine(db)

    const bikesForm = new FormData()
    bikesForm.append(
      'file',
      new File(['自行车名,自行车品牌,自行车型号\n爬坡车,Specialized,Aethos\n'], 'bikes.csv', {
        type: 'text/csv',
      }),
    )
    const bikesRes = await apiJson<{ imported: number }>(engine, '/strava/import/bikes', {
      method: 'POST',
      body: bikesForm,
    })
    expect(bikesRes.status).toBe(200)
    expect(bikesRes.data.imported).toBe(1)

    // Second upload via /strava/import/gear?gear_type=bike skips duplicate
    const bikesForm2 = new FormData()
    bikesForm2.append(
      'file',
      new File(['自行车名,自行车品牌,自行车型号\n爬坡车,Specialized,Aethos\n'], 'bikes.csv', {
        type: 'text/csv',
      }),
    )
    const bikesRes2 = await apiJson<{ imported: number }>(
      engine,
      '/strava/import/gear?gear_type=bike',
      { method: 'POST', body: bikesForm2 },
    )
    expect(bikesRes2.status).toBe(200)
    expect(bikesRes2.data.imported).toBe(0)

    const shoesForm = new FormData()
    shoesForm.append(
      'file',
      new File(['Shoe Name,Shoe Brand,Shoe Model\nTempo,Nike,Pegasus\n'], 'shoes.csv', {
        type: 'text/csv',
      }),
    )
    const shoesRes = await apiJson<{ imported: number }>(engine, '/strava/import/shoes', {
      method: 'POST',
      body: shoesForm,
    })
    expect(shoesRes.status).toBe(200)
    expect(shoesRes.data.imported).toBe(1)

    // P0-4 regression: unnamed shoes in shoes.csv are 100% idempotent on re-import
    const unnamedShoesCsv = '鞋名,鞋品牌,鞋型号\n,BrandRun,Alpha\n,BrandRun,Beta\n'
    const formUnnamed1 = new FormData()
    formUnnamed1.append('file', new File([unnamedShoesCsv], 'shoes.csv', { type: 'text/csv' }))
    const resUnnamed1 = await apiJson<{ imported: number }>(engine, '/strava/import/shoes', {
      method: 'POST',
      body: formUnnamed1,
    })
    expect(resUnnamed1.status).toBe(200)
    expect(resUnnamed1.data.imported).toBe(2)

    const formUnnamed2 = new FormData()
    formUnnamed2.append('file', new File([unnamedShoesCsv], 'shoes.csv', { type: 'text/csv' }))
    const resUnnamed2 = await apiJson<{ imported: number }>(engine, '/strava/import/shoes', {
      method: 'POST',
      body: formUnnamed2,
    })
    expect(resUnnamed2.status).toBe(200)
    expect(resUnnamed2.data.imported).toBe(0)
  })

  it('checks existing gear and creates rows atomically across simultaneous imports', async () => {
    const driver = new NodeSqliteDriver()
    drivers.push(driver)
    const db = new LocalDatabase(driver)
    await db.init()
    const { context } = new LocalApiEngine(db)
    const bytes = new TextEncoder().encode('Bike Name,Bike Brand,Bike Model\nMy Bike,Trek,FX3')
    expect(
      await Promise.all([
        importStravaGearCsvBytes(context, 'bike', bytes),
        importStravaGearCsvBytes(context, 'bike', bytes),
      ]),
    ).toEqual([
      { created: 1, skipped: 0 },
      { created: 0, skipped: 1 },
    ])
  })

  it('admits only one of two simultaneous requests for the same bulk import slot', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const engine = new LocalApiEngine(db)
    const zip = buildTestZip([
      { name: 'ride.gpx', data: sampleGpxXml('Ride', '2026-12-10T00:00:00Z') },
    ])
    function submit() {
      const form = new FormData()
      form.append('file', new File([zip], 'rides.zip'))
      return apiJson<BulkJobDto>(engine, '/activities/bulk-import', { method: 'POST', body: form })
    }
    const responses = await Promise.all([submit(), submit()])
    for (const response of responses) {
      if (response.status === 202) await waitForBulkJob(engine, response.data.id)
    }
    expect(responses.map(({ status }) => status)).toEqual([202, 409])
  })

  it('handles Chinese raw file downloads (RFC 5987), strict If-Match/version CAS, orphan cleanup, /profile/api-keys, ride-windows timezone, and same-origin fetch boundary', async () => {
    const driver = new MemoryLocalSqlDriver({ persistKey: null })
    const db = new LocalDatabase(driver)
    await db.init()
    const engine = new LocalApiEngine(db)

    // P0-7: upload activity with Chinese filename and download via GET /activities/{id}/file
    const gpxBytes = new TextEncoder().encode(
      sampleGpxXml('中文活动', '2026-12-10T01:00:00Z', 'cycling', 31.23),
    )
    const ingested = await engine.ingestFile(gpxBytes, '2026年午间骑行.gpx')
    const actId = ingested.activityIds[0]!

    const fileRes = await engine.handleRequest(
      buildLocalRequest(`http://local.velotrace/api/v1/activities/${actId}/file`),
    )
    expect(fileRes.status).toBe(200)
    const disposition = fileRes.headers.get('content-disposition') ?? ''
    expect(disposition).toContain("filename*=UTF-8''")
    expect(disposition).toContain(encodeURIComponent('2026年午间骑行.gpx'))

    // P1-2: ride-windows converts UTC to local wall-clock time using activity timezone
    await db.execute('UPDATE activities SET timezone = ? WHERE id = ?', ['Asia/Shanghai', actId])
    const windowsRes = await apiJson<{
      windows: Array<{ start_time: string; start_local: string; end_local: string }>
    }>(engine, '/activities/heatmap/photos/ride-windows')
    expect(windowsRes.status).toBe(200)
    expect(windowsRes.data.windows[0]!.start_local).toBe(
      toLocalDateTimeString('2026-12-10T01:00:00Z', 'Asia/Shanghai'),
    )
    expect(windowsRes.data.windows[0]!.start_local).toBe('2026-12-10T09:00:00')

    // P1-5: /profile/api-keys returns empty page (not 404)
    const apiKeysRes = await apiJson<{ total: number; items: unknown[] }>(
      engine,
      '/profile/api-keys',
    )
    expect(apiKeysRes.status).toBe(200)
    expect(apiKeysRes.data.items).toEqual([])

    // P1-11: strict checkIfMatch rejects malformed "1abc" and stale versions
    expect(checkIfMatch(new Headers({ 'if-match': '"1abc"' }), 1)?.status).toBe(412)
    expect(checkIfMatch(new Headers({ 'if-match': '"1"' }), 1)).toBeNull()

    // P1-3: replacing profile photo deletes old file; deleting activity deletes unreferenced raw + media files
    const photoForm1 = new FormData()
    photoForm1.append('file', new File([SYNTHETIC_JPEG], 'avatar1.jpg', { type: 'image/jpeg' }))
    const photoRes1 = await apiJson<{ photo_path: string }>(engine, '/profile/photo', {
      method: 'PUT',
      body: photoForm1,
    })
    expect(photoRes1.status).toBe(200)
    const profileRow1 = await db.queryOne<{ photo_path: string | null }>(
      'SELECT photo_path FROM user_profile',
    )
    const firstAvatarPath = profileRow1!.photo_path!
    expect(await driver.existsFile(firstAvatarPath)).toBe(true)

    const altJpeg = new Uint8Array([...SYNTHETIC_JPEG, 0x00, 0x01])
    const photoForm2 = new FormData()
    photoForm2.append('file', new File([altJpeg], 'avatar2.jpg', { type: 'image/jpeg' }))
    await apiJson(engine, '/profile/photo', { method: 'PUT', body: photoForm2 })
    expect(await driver.existsFile(firstAvatarPath)).toBe(false)

    // Attach media to activity, cache URL, then delete activity and verify raw + media cleaned up
    const actMediaForm = new FormData()
    actMediaForm.append('file', new File([SYNTHETIC_JPEG], 'shot.jpg', { type: 'image/jpeg' }))
    const actMediaRes = await apiJson<{ id: string }>(engine, `/activities/${actId}/media`, {
      method: 'POST',
      body: actMediaForm,
    })
    expect(actMediaRes.status).toBe(201)
    const mediaRow = await db.queryOne<{ file_path: string }>(
      'SELECT file_path FROM activity_media',
    )
    const actRow = await db.queryOne<{ raw_file_hash: string; raw_file_ext: string }>(
      'SELECT raw_file_hash, raw_file_ext FROM activities WHERE id = ?',
      [actId],
    )
    await resolveLocalMediaUrl(engine.context, mediaRow!.file_path, 'image/jpeg')
    expect(engine.context.mediaUrls.has(mediaRow!.file_path)).toBe(true)

    const delAct = await engine.handleRequest(
      buildLocalRequest(`http://local.velotrace/api/v1/activities/${actId}`, {
        method: 'DELETE',
        headers: { 'If-Match': '"1"' },
      }),
    )
    expect(delAct.status).toBe(204)
    expect(await driver.existsFile(mediaRow!.file_path)).toBe(false)
    expect(await driver.existsFile(`raw/${actRow!.raw_file_hash}.${actRow!.raw_file_ext}`)).toBe(
      false,
    )
    expect(engine.context.mediaUrls.has(mediaRow!.file_path)).toBe(false)

    // P1-4: installLocalMobile intercepts same-origin /api/v1/* but passes through external HTTPS /api/v1/*
    const realFetchCalls: string[] = []
    const origFetch = window.fetch
    window.fetch = (async (input: RequestInfo | URL) => {
      realFetchCalls.push(input instanceof Request ? input.url : String(input))
      return new Response(JSON.stringify({ external: true }), { status: 200 })
    }) as typeof fetch
    try {
      await installLocalMobile({ driver: new MemoryLocalSqlDriver({ persistKey: null }) })
      const localRes = await window.fetch('/api/v1/profile/api-keys')
      expect(localRes.status).toBe(200)
      expect(realFetchCalls).toHaveLength(0)

      const extRes = await window.fetch('https://third-party.example/api/v1/ping')
      expect(extRes.status).toBe(200)
      expect(realFetchCalls).toEqual(['https://third-party.example/api/v1/ping'])
    } finally {
      uninstallLocalMobile()
      window.fetch = origFetch
    }
  })
})
