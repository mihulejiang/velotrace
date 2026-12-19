import { deflateRawSync } from 'node:zlib'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ImportReport } from '@/features/upload/services/importFiles'
import type { ProfileImportStatus } from '@/features/profile/types'
import { uint8ToBase64 } from '@/local/db/crypto'
import { LocalDatabase } from '@/local/db/database'
import { MemoryLocalSqlDriver } from '@/local/db/driver'
import i18n from '@/i18n'
import { createProfileBackupToFile } from '@/local/handlers/profileBackup'
import {
  installIncomingFileListener,
  type NativeIncomingFilePayload,
  type NativeIncomingFilePlugin,
} from '@/local/incomingFiles'
import { queryClient } from '@/plugins/vueQuery'
import { queryKeys } from '@/services/queryKeys'
import { LocalApiEngine } from '@/local/router'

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

function makeZip(entries: Array<{ name: string; data: Uint8Array | string }>): Uint8Array {
  const enc = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name)
    const raw = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data
    const payload = new Uint8Array(deflateRawSync(raw))
    const checksum = crc32(raw)

    const lh = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(lh.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, 8, true)
    lv.setUint32(14, checksum, true)
    lv.setUint32(18, payload.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lh.set(nameBytes, 30)
    localParts.push(lh, payload)

    const ch = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(ch.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 8, true)
    cv.setUint32(16, checksum, true)
    cv.setUint32(20, payload.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    ch.set(nameBytes, 46)
    centralParts.push(ch)
    offset += lh.length + payload.length
  }
  const cdStart = offset
  const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdStart, true)

  const out = new Uint8Array(offset + cdSize + eocd.length)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

const SAMPLE_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <trk><name>Shared From WeChat</name><type>cycling</type><trkseg>
    <trkpt lat="31.2300" lon="121.4700"><ele>10</ele><time>2026-12-07T08:00:00Z</time></trkpt>
    <trkpt lat="31.2350" lon="121.4750"><ele>18</ele><time>2026-12-07T08:02:00Z</time></trkpt>
  </trkseg></trk>
</gpx>`

function makeMockIncomingPlugin(initial: NativeIncomingFilePayload[] = []) {
  const queue = [...initial]
  const deletedIds: string[] = []
  let listener: ((event: { count: number }) => void) | null = null

  const plugin: NativeIncomingFilePlugin = {
    async getPending() {
      return { files: [...queue] }
    },
    async deletePending({ id }) {
      const idx = queue.findIndex((f) => f.id === id)
      if (idx >= 0) queue.splice(idx, 1)
      deletedIds.push(id)
      return { deleted: idx >= 0 }
    },
    async addListener(_event, cb) {
      listener = cb
      return {
        async remove() {
          listener = null
        },
      }
    },
  }

  return {
    plugin,
    deletedIds,
    pushFile(item: NativeIncomingFilePayload) {
      queue.push(item)
      listener?.({ count: queue.length })
    },
  }
}

describe('installIncomingFileListener', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('combines multiple archives, duplicates and failed files and retains only failed members for retry', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const bytes = new TextEncoder().encode(SAMPLE_GPX)
    const one = makeZip([
      { name: 'ride.gpx', data: bytes },
      { name: 'bad.fit', data: 'broken' },
    ])
    const two = makeZip([{ name: 'other.fit', data: 'not fit' }])
    const pending = (id: string, data: Uint8Array) => ({
      id,
      name: id,
      size: data.length,
      mimeType: 'application/octet-stream',
      dataBase64: uint8ToBase64(data),
    })
    const mock = makeMockIncomingPlugin([
      pending('a.zip', one),
      pending('b.zip', two),
      pending('copy.gpx', bytes),
    ])
    const onReport = vi.fn<(result: ImportReport) => void>()
    const push = vi.fn<() => Promise<void>>()
    const handle = installIncomingFileListener({
      engine: new LocalApiEngine(db),
      plugin: mock.plugin,
      router: { push },
      onReport,
    })!
    await handle.drainNow()
    handle.dispose()
    expect(mock.deletedIds).toEqual(['a.zip', 'b.zip', 'copy.gpx'])
    expect(onReport).toHaveBeenCalledTimes(1)
    const report = onReport.mock.calls[0]![0]
    expect(report.created).toBe(1)
    expect(report.duplicates).toBe(1)
    expect(report.issues.map((x) => x.name)).toEqual(['a.zip / bad.fit', 'b.zip / other.fit'])
    expect(report.issues.every((x) => x.reason.length > 0)).toBe(true)
    expect((await report.issues[0]!.retry!.read()).name).toBe('bad.fit')
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'home' })
  })

  it('reports files the device refused to stage instead of staying silent', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const mock = makeMockIncomingPlugin()
    const rejected = [{ name: 'export_123.zip', reason: 'tooLarge' as const }]
    mock.plugin.getPending = async () => ({ files: [], rejected: rejected.splice(0) })
    const onReport = vi.fn<(report: ImportReport) => void>()

    const handle = installIncomingFileListener({
      engine: new LocalApiEngine(db),
      plugin: mock.plugin,
      router: { async push() {} },
      onReport,
    })
    await handle!.drainNow()
    await handle!.drainNow()

    expect(onReport).toHaveBeenCalledTimes(1)
    expect(onReport.mock.calls[0]![0].issues).toEqual([
      {
        name: 'export_123.zip',
        reason: i18n.global.t('settings.import.incomingTooLarge'),
        count: 1,
      },
    ])
    handle!.dispose()
  })

  it('imports cold-start and warm-resume files into SQLite, deletes staged copy, toasts, and navigates', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const engine = new LocalApiEngine(db)

    const bytes = new TextEncoder().encode(SAMPLE_GPX)
    const ingest = vi.spyOn(engine, 'ingestFile')
    const mock = makeMockIncomingPlugin([
      {
        id: 'cold-1',
        name: 'wechat-ride.gpx',
        mimeType: 'application/gpx+xml',
        size: bytes.byteLength,
        dataBase64: uint8ToBase64(bytes),
      },
    ])

    const pushedRoutes: Array<{ name: string; params?: { id: string } }> = []
    const onReport = vi.fn<(report: ImportReport) => void>()
    const onError = vi.fn<(error: unknown, filename: string) => void>()

    const handle = installIncomingFileListener({
      engine,
      plugin: mock.plugin,
      router: {
        async push(to) {
          pushedRoutes.push(to)
        },
      },
      onReport,
      onError,
    })

    expect(handle).not.toBeNull()
    await handle!.drainNow()

    expect(onError).not.toHaveBeenCalled()
    expect(ingest).toHaveBeenCalledWith(expect.any(Uint8Array), 'wechat-ride.gpx', {
      transferBytes: true,
    })
    expect(onReport).toHaveBeenCalledTimes(1)
    expect(mock.deletedIds).toEqual(['cold-1'])
    expect(pushedRoutes).toHaveLength(1)
    expect(pushedRoutes[0]!.name).toBe('activity')

    const importedId = pushedRoutes[0]!.params!.id
    const res = await engine.handleRequest(
      new Request(`http://local.velotrace/api/v1/activities/${importedId}`),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { name: string }
    expect(body.name).toBe('Shared From WeChat')

    // Warm-resume event with an invalid file reports error and cleans up staged copy.
    mock.pushFile({
      id: 'bad-2',
      name: 'corrupt.fit',
      mimeType: 'application/octet-stream',
      size: 4,
      dataBase64: uint8ToBase64(new Uint8Array([1, 2, 3, 4])),
    })
    await handle!.drainNow()
    expect(onReport).toHaveBeenCalledTimes(2)
    const failure = onReport.mock.calls[1]![0].issues[0]!
    expect(failure.name).toBe('corrupt.fit')
    expect(failure.reason).toBe(i18n.global.t('home.upload.failed.unsupported_format'))
    expect((await failure.retry!.read()).size).toBe(4)
    expect(mock.deletedIds).toContain('bad-2')

    handle!.dispose()
  })

  it('reads large .zip archives via nativePath binary fetch and auto-routes Strava vs generic ZIPs', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const engine = new LocalApiEngine(db)

    const stravaZip = makeZip([
      {
        name: 'activities.csv',
        data:
          '\uFEFF活动 ID,活动日期,活动名称,活动类型,活动描述,活动装备,文件名,媒体\n' +
          '501,2026年12月7日 08:00:00,微信分享Strava包,骑行,测试描述,公路车Z,activities/501.gpx,\n',
      },
      {
        name: 'bikes.csv',
        data: '\uFEFF自行车名,自行车品牌,自行车型号\n公路车Z,BrandZ,ModelZ\n',
      },
      { name: 'activities/501.gpx', data: SAMPLE_GPX },
    ])

    const genericZip = makeZip([
      {
        name: 'generic-ride.gpx',
        data: SAMPLE_GPX.replace('2026-12-07T08:00:00Z', '2026-12-08T08:00:00Z').replace(
          '2026-12-07T08:02:00Z',
          '2026-12-08T08:02:00Z',
        ),
      },
    ])

    const nativeFiles = new Map<string, Uint8Array>([
      ['capacitor://localhost/_capacitor_file_/sandbox/strava.zip', stravaZip],
      ['capacitor://localhost/_capacitor_file_/sandbox/generic.zip', genericZip],
    ])

    const mock = makeMockIncomingPlugin([
      {
        id: 'zip-strava-1',
        name: 'export_demo.zip',
        mimeType: 'application/zip',
        size: stravaZip.byteLength,
        nativePath: '/sandbox/strava.zip',
      },
    ])

    const pushedRoutes: Array<{ name: string; params?: { id: string } }> = []
    const archiveResults: ImportReport[] = []
    const onError = vi.fn<(error: unknown, filename: string) => void>()
    const ingest = vi.spyOn(engine, 'ingestArchive')

    const handle = installIncomingFileListener({
      engine,
      plugin: mock.plugin,
      convertFileSrc: (path) => `capacitor://localhost/_capacitor_file_${path}`,
      fetchBinary: (async (input: RequestInfo | URL) => {
        const key = String(input)
        const payload = nativeFiles.get(key)
        if (!payload) return new Response(null, { status: 404 })
        const copy = new Uint8Array(payload.byteLength)
        copy.set(payload)
        const response = new Response(copy, { status: 200 })
        vi.spyOn(response, 'arrayBuffer').mockRejectedValue(new Error('Read entire archive'))
        return response
      }) as typeof fetch,
      router: {
        async push(to) {
          pushedRoutes.push(to)
        },
      },
      onReport: (res) => archiveResults.push(res),
      onError,
    })

    await handle!.drainNow()

    expect(onError).not.toHaveBeenCalled()
    expect(mock.deletedIds).toEqual(['zip-strava-1'])
    expect(ingest).toHaveBeenCalledWith(
      expect.objectContaining({ size: stravaZip.length }),
      'export_demo.zip',
      'auto',
    )
    expect(archiveResults).toHaveLength(1)
    expect((await ingest.mock.results[0]!.value).source).toBe('strava')
    expect(archiveResults[0]!.created).toBe(1)
    expect(archiveResults[0]!.gears).toBe(1)
    expect(pushedRoutes[0]!.name).toBe('home')

    // The magic bytes must also identify an archive when a sharing app drops its extension.
    mock.pushFile({
      id: 'zip-generic-2',
      name: 'batch-tracks',
      mimeType: 'application/zip',
      size: genericZip.byteLength,
      nativePath: '/sandbox/generic.zip',
    })
    await handle!.drainNow()

    expect(onError).not.toHaveBeenCalled()
    expect(mock.deletedIds).toEqual(['zip-strava-1', 'zip-generic-2'])
    expect(archiveResults).toHaveLength(2)
    expect((await ingest.mock.results[1]!.value).source).toBe('generic')
    expect(archiveResults[1]!.created).toBe(1)

    handle!.dispose()
  })

  it.each(['inline', 'native'])(
    'restores a %s profile ZIP after explicit approval, seeds the job and opens the privacy tab',
    async (source) => {
      const db = new LocalDatabase(new MemoryLocalSqlDriver())
      await db.init()
      const engine = new LocalApiEngine(db)
      const generic = vi.spyOn(engine, 'ingestArchive')
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
      const zip = makeZip([
        {
          name: 'data/health_weight_001.json',
          data: JSON.stringify([{ id: 'w', date: '2026-12-12', weight_kg: 75 }]),
        },
      ])
      const pending = makeMockIncomingPlugin([
        {
          id: 'backup',
          name: 'restore.zip',
          size: zip.length,
          mimeType: 'application/zip',
          ...(source === 'inline'
            ? { dataBase64: uint8ToBase64(zip) }
            : { nativePath: '/restore.zip' }),
        },
      ])
      const push = vi.fn<() => Promise<void>>()
      const onError = vi.fn<(error: unknown, filename: string) => void>()
      const onProfileImport = vi.fn<(job: ProfileImportStatus) => void>()
      const confirmProfileRestore = vi.fn<(filename: string) => Promise<boolean>>(async () => true)
      const handle = installIncomingFileListener({
        engine,
        plugin: pending.plugin,
        router: { push },
        onError,
        onProfileImport,
        confirmProfileRestore,
        fetchBinary: async () => new Response(new Uint8Array(zip)),
      })!
      await handle.drainNow()
      handle.dispose()
      expect(generic).not.toHaveBeenCalled()
      expect(confirm).not.toHaveBeenCalled()
      expect(confirmProfileRestore).toHaveBeenCalledExactlyOnceWith('restore.zip')
      expect(onError).not.toHaveBeenCalled()
      const job = [...engine.context.jobs.values()][0]!
      expect(job).toMatchObject({
        kind: 'profile_import',
        status: 'succeeded',
        imported: { activities: 0, gears: 0 },
      })
      expect(queryClient.getQueryData(queryKeys.jobs.latest('profile_import'))).toEqual(job)
      expect(onProfileImport).toHaveBeenCalledWith(job)
      for (const queryKey of [
        queryKeys.profile.detail(),
        queryKeys.profile.defaultGear(),
        queryKeys.gears.all(),
        queryKeys.activities.all(),
        queryKeys.goals.all(),
        queryKeys.health.all(),
        queryKeys.currentUser(),
      ]) {
        expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey }))
      }
      expect(await db.query('SELECT weight_kg FROM health_weight')).toEqual([{ weight_kg: 75 }])
      expect(push).toHaveBeenCalledWith({ name: 'settings-profile', query: { tab: 'privacy' } })
      expect(pending.deletedIds).toEqual(['backup'])
      queryClient.clear()
    },
  )

  it('refreshes a ride shared after a local backup and keeps the profile job in view', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver())
    await db.init()
    const engine = new LocalApiEngine(db)
    await createProfileBackupToFile(db, 'backup.zip')
    const zip = (await db.driver.readFile('backup.zip'))!
    const ride = new TextEncoder().encode(SAMPLE_GPX)
    const pending = makeMockIncomingPlugin([
      {
        id: 'backup',
        name: 'backup.zip',
        size: zip.length,
        mimeType: 'application/zip',
        dataBase64: uint8ToBase64(zip),
      },
      {
        id: 'ride',
        name: 'ride.gpx',
        size: ride.length,
        mimeType: 'application/gpx+xml',
        dataBase64: uint8ToBase64(ride),
      },
    ])
    const push = vi.fn<() => Promise<void>>()
    const onReport = vi.fn<(report: ImportReport) => void>()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const handle = installIncomingFileListener({
      engine,
      plugin: pending.plugin,
      router: { push },
      onReport,
      confirmProfileRestore: () => true,
      onProfileImport: () => invalidate.mockClear(),
    })!
    await handle.drainNow()
    handle.dispose()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.activities.all() })
    expect(onReport).toHaveBeenCalledWith({ created: 1, duplicates: 0, issues: [] })
    expect(push).toHaveBeenCalledExactlyOnceWith({
      name: 'settings-profile',
      query: { tab: 'privacy' },
    })
    expect(pending.deletedIds).toEqual(['backup', 'ride'])
  })

  it('reports a damaged deflated entry without discarding readable profile data', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver())
    await db.init()
    const engine = new LocalApiEngine(db)
    const name = 'data/health_sleep.json'
    const zip = makeZip([
      { name, data: '[]' },
      { name: 'data/user.json', data: '[{"name":"Restored"}]' },
    ])
    zip[30 + name.length] = 0xff
    const job = await engine.importProfileBackup(zip, 'broken.zip')
    expect(job).toMatchObject({
      kind: 'profile_import',
      status: 'failed',
      error_code: 'files_incomplete',
    })
    expect(engine.context.jobs.get(job.id)).toEqual(job)
    expect(await db.query('SELECT name FROM user_profile')).toEqual([{ name: 'Restored' }])
  })

  it('recognizes a local backup before bulk ingestion and honors an explicit restore decision', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver())
    await db.init()
    const engine = new LocalApiEngine(db)
    const generic = vi.spyOn(engine, 'ingestArchive')
    const zip = makeZip([{ name: 'velotrace-local-backup.json', data: '{}' }])
    const pending = makeMockIncomingPlugin([
      {
        id: 'local',
        name: 'local.zip',
        size: zip.length,
        mimeType: 'application/zip',
        dataBase64: uint8ToBase64(zip),
      },
    ])
    const confirmProfileRestore = vi.fn<(filename: string) => Promise<boolean>>(async () => false)
    const push = vi.fn<() => Promise<void>>()
    const handle = installIncomingFileListener({
      engine,
      plugin: pending.plugin,
      router: { push },
      confirmProfileRestore,
    })!
    await handle.drainNow()
    handle.dispose()
    expect(confirmProfileRestore).toHaveBeenCalledWith('local.zip')
    expect(generic).not.toHaveBeenCalled()
    expect(engine.context.jobs.size).toBe(0)
    expect(push).not.toHaveBeenCalled()
    expect(pending.deletedIds).toEqual(['local'])
  })

  it('re-drains concurrent warm-resume files without dropping them and aborts crash-looping pending ids', async () => {
    const db = new LocalDatabase(new MemoryLocalSqlDriver({ persistKey: null }))
    await db.init()
    const engine = new LocalApiEngine(db)

    // 1. Crash-loop guard: pre-seed crash marker matching pending id -> deleted immediately, never parsed.
    const crashStoreMap = new Map<string, string>([
      ['velotrace_incoming_in_flight_id', 'oom-crash-zip'],
    ])
    const crashStorage = {
      getItem: (k: string) => crashStoreMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        crashStoreMap.set(k, v)
      },
      removeItem: (k: string) => {
        crashStoreMap.delete(k)
      },
    }
    const fetchSpy = vi.fn<typeof fetch>()
    const onError = vi.fn<(error: unknown, filename: string) => void>()

    const crashMock = makeMockIncomingPlugin([
      {
        id: 'oom-crash-zip',
        name: 'huge-bad.zip',
        mimeType: 'application/zip',
        size: 500_000_000,
        nativePath: '/sandbox/huge-bad.zip',
      },
    ])

    const handleCrash = installIncomingFileListener({
      engine,
      plugin: crashMock.plugin,
      crashStorage,
      fetchBinary: fetchSpy,
      router: { async push() {} },
      onError,
    })
    await handleCrash!.drainNow()

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(crashMock.deletedIds).toEqual(['oom-crash-zip'])
    expect(onError).toHaveBeenCalledTimes(1)
    expect(crashStoreMap.size).toBe(0)
    handleCrash!.dispose()

    // 2. Concurrent arrival during an in-flight drain triggers rerunRequested instead of being dropped.
    const gpx1 = new TextEncoder().encode(SAMPLE_GPX)
    const gpx2 = new TextEncoder().encode(
      SAMPLE_GPX.replace('2026-12-07T08:00:00Z', '2026-12-09T08:00:00Z').replace(
        '2026-12-07T08:02:00Z',
        '2026-12-09T08:02:00Z',
      ),
    )

    let releaseFirstFetch!: () => void
    const firstFetchGate = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve
    })
    const concurrentMock = makeMockIncomingPlugin([
      {
        id: 'concurrent-1',
        name: 'first.gpx',
        mimeType: 'application/gpx+xml',
        size: gpx1.byteLength,
        nativePath: '/sandbox/first.gpx',
      },
    ])

    const onReport = vi.fn<(report: ImportReport) => void>()
    const handleConcurrent = installIncomingFileListener({
      engine,
      plugin: concurrentMock.plugin,
      crashStorage,
      convertFileSrc: (p) => p,
      fetchBinary: (async (input: RequestInfo | URL) => {
        const key = String(input)
        if (key === '/sandbox/first.gpx') {
          await firstFetchGate
          return new Response(gpx1, { status: 200 })
        }
        return new Response(gpx2, { status: 200 })
      }) as typeof fetch,
      router: { async push() {} },
      onReport,
      onError,
    })

    // While first.gpx is blocked in-flight, arrive second.gpx via warm-resume event.
    await new Promise((resolve) => setTimeout(resolve, 10))
    concurrentMock.pushFile({
      id: 'concurrent-2',
      name: 'second.gpx',
      mimeType: 'application/gpx+xml',
      size: gpx2.byteLength,
      nativePath: '/sandbox/second.gpx',
    })
    releaseFirstFetch()
    await handleConcurrent!.drainNow()

    expect(concurrentMock.deletedIds).toEqual(['concurrent-1', 'concurrent-2'])
    expect(onReport).toHaveBeenCalledTimes(2)
    handleConcurrent!.dispose()
  })
})
