import { afterEach, describe, expect, it, vi } from 'vitest'

import { downloadProfileExport } from '@/features/profile/services/dataTransfer'
import { downloadBlob, getNativeFileBlobPath } from '@/lib/download'
import { LocalDatabase } from '@/local/db/database'
import {
  CapacitorLocalSqlDriver,
  type FileChunkWriter,
  getNativeLocalStoragePlugin,
  MemoryLocalSqlDriver,
  NATIVE_FILE_CHUNK_BYTES,
  type NativeLocalStoragePlugin,
} from '@/local/db/driver'
import { createProfileBackupToFile } from '@/local/handlers/profileBackup'
import { openZipArchive } from '@/local/parsers/zipReader'
import { writeStoredZipStream } from '@/local/parsers/zipWriter'
import { apiFetch } from '@/services/http'

vi.mock('@/services/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/http')>()),
  apiFetch: vi.fn<typeof apiFetch>(),
}))

const output = 'exports/profile-export.zip'
const chunkSize = NATIVE_FILE_CHUNK_BYTES

function nativeDriver(methods: Partial<NativeLocalStoragePlugin>) {
  vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: methods } })
  return new CapacitorLocalSqlDriver(getNativeLocalStoragePlugin()!)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('streaming profile ZIP', () => {
  it('flushes full native chunks before advancing the generator and writes a valid directory', async () => {
    const chunks: Buffer[] = []
    let size = 0
    const driver = nativeDriver({
      async writeFileChunk({ path, dataBase64, append }) {
        expect(path).toBe(output)
        expect(append).toBe(size > 0)
        const chunk = Buffer.from(dataBase64, 'base64')
        chunks.push(chunk)
        size += chunk.byteLength
        return { size }
      },
    })
    const first = new Uint8Array(chunkSize + 1).fill(99)
    const last = new Uint8Array(chunkSize - 1).fill(42)
    async function* entries() {
      yield { name: '骑行.fit', data: first }
      expect(size).toBe(chunkSize)
      yield { name: 'empty', data: new Uint8Array() }
      yield { name: 'media/a.jpg', data: last }
      expect(size).toBe(2 * chunkSize)
    }
    const result = await driver.writeFileStream(output, (write) =>
      writeStoredZipStream(entries(), write),
    )
    expect(result).toEqual({ size })
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([
      chunkSize,
      chunkSize,
      size % chunkSize,
    ])
    const archive = openZipArchive(Buffer.concat(chunks))
    expect(Buffer.compare((await archive.readEntry('骑行.fit'))!, first)).toBe(0)
    expect(await archive.readEntry('empty')).toEqual(new Uint8Array())
    expect(Buffer.compare((await archive.readEntry('media/a.jpg'))!, last)).toBe(0)
  })

  it('reserves the directory and end record before fetching each file or writing beyond the cap', async () => {
    const write = vi.fn<FileChunkWriter>().mockResolvedValue(undefined)
    const first = vi
      .fn<(limit: number) => Promise<Uint8Array>>()
      .mockResolvedValue(new Uint8Array([1, 2]))
    const second = vi
      .fn<(limit: number) => Promise<Uint8Array>>()
      .mockResolvedValue(new Uint8Array([3]))
    async function* entries() {
      yield { name: 'a', data: first }
      yield { name: 'b', data: second }
    }
    const firstZipSize = 30 + 1 + 2 + 46 + 1 + 22
    await expect(writeStoredZipStream(entries(), write, firstZipSize)).rejects.toMatchObject({
      code: 'too_large',
    })
    expect(first).toHaveBeenCalledExactlyOnceWith(2)
    expect(second).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    const exactSize = firstZipSize + 30 + 1 + 1 + 46 + 1
    await expect(writeStoredZipStream(entries(), write, exactSize - 1)).rejects.toMatchObject({
      code: 'too_large',
    })
    expect(second).toHaveBeenCalledExactlyOnceWith(0)
    expect(write).not.toHaveBeenCalled()
    await expect(writeStoredZipStream(entries(), write, exactSize)).resolves.toEqual({
      totalBytes: exactSize,
    })
  })

  it('bounds the native read and deletes a partial export if the next file cannot fit', async () => {
    const readFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['readFileChunk']>>()
      .mockResolvedValue({ exists: true, dataBase64: 'AQI=', totalSize: chunkSize, eof: false })
    const deleteFile = vi
      .fn<NativeLocalStoragePlugin['deleteFile']>()
      .mockResolvedValue({ deleted: true })
    const driver = nativeDriver({
      writeFileChunk: async () => ({ size: chunkSize }),
      readFileChunk,
      deleteFile,
    })
    async function* entries() {
      yield { name: 'a', data: new Uint8Array(chunkSize) }
      yield { name: 'b', data: (limit: number) => driver.readFile('b', limit) }
    }
    const cap = 22 + 2 * (30 + 1 + 46 + 1) + chunkSize + 2
    await expect(
      driver.writeFileStream(output, (write) => writeStoredZipStream(entries(), write, cap)),
    ).rejects.toThrow(/size/i)
    expect(readFileChunk).toHaveBeenCalledExactlyOnceWith({ path: 'b', offset: 0, length: 2 })
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: output })
  })

  it('only assembles the complete file for a legacy single-write bridge', async () => {
    const writeFile = vi.fn<NativeLocalStoragePlugin['writeFile']>().mockResolvedValue({ size: 4 })
    const driver = nativeDriver({ writeFile })
    const result = await driver.writeFileStream(output, async (write) => {
      await write(new Uint8Array([1, 2]), false)
      expect(writeFile).not.toHaveBeenCalled()
      await write(new Uint8Array([3, 4]), true)
    })
    expect(writeFile).toHaveBeenCalledExactlyOnceWith({ path: output, dataBase64: 'AQIDBA==' })
    expect(result).toEqual({ size: 4 })
  })

  it('streams the snapshot first and reads referenced profile files only as needed', async () => {
    const driver = new MemoryLocalSqlDriver()
    const db = new LocalDatabase(driver)
    await db.init()
    const avatar = 'media/avatar.jpg'
    const photo = 'media/ride.jpg'
    const now = new Date().toISOString()
    await db.execute('UPDATE user_profile SET photo_path = ?', [avatar])
    await db.execute(
      'INSERT INTO footprint_photos (id, content_hash, mime_type, file_path, latitude, longitude, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['1', 'ride', 'image/jpeg', photo, 35, 118, now, now],
    )
    await driver.writeFile(avatar, new Uint8Array(chunkSize).fill(73))
    await driver.writeFile(photo, new Uint8Array([1, 2, 3]))
    const events: string[] = []
    const stream = driver.writeFileStream.bind(driver)
    vi.spyOn(driver, 'writeFileStream').mockImplementation((path, produce) =>
      stream(path, (write) =>
        produce(async (chunk, append) => {
          events.push('write')
          await write(chunk, append)
        }),
      ),
    )
    const read = driver.readFile.bind(driver)
    vi.spyOn(driver, 'readFile').mockImplementation((path, limit) => {
      events.push(path)
      return read(path, limit)
    })
    const result = await createProfileBackupToFile(db, output)
    expect(events).toEqual([avatar, 'write', photo, 'write'])
    const bytes = (await read(output))!
    expect(result.size).toBe(bytes.byteLength)
    const archive = openZipArchive(bytes)
    expect(archive.entries.map(({ name }) => name)).toEqual([
      'velotrace-local-backup.json',
      avatar,
      photo,
    ])
    expect(await archive.readEntry(photo)).toEqual(new Uint8Array([1, 2, 3]))
  })
})

describe('native profile download', () => {
  it('shares the existing sandbox ZIP without an API request, read or restaging', async () => {
    vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
    const existsFile = vi
      .fn<NativeLocalStoragePlugin['existsFile']>()
      .mockResolvedValue({ exists: true })
    const shareFile = vi
      .fn<NonNullable<NativeLocalStoragePlugin['shareFile']>>()
      .mockResolvedValue({ shared: true })
    const readFile = vi.fn<NativeLocalStoragePlugin['readFile']>()
    const writeFile = vi.fn<NativeLocalStoragePlugin['writeFile']>()
    nativeDriver({ existsFile, shareFile, readFile, writeFile })
    const blob = await downloadProfileExport()
    expect(existsFile).toHaveBeenCalledExactlyOnceWith({ path: output })
    expect(getNativeFileBlobPath(blob)).toBe(output)
    expect(blob.size).toBe(0)
    await downloadBlob(blob, 'export.zip')
    expect(shareFile).toHaveBeenCalledExactlyOnceWith({
      path: output,
      filename: 'export.zip',
      mimeType: 'application/zip',
    })
    expect(apiFetch).not.toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('reports a missing native download with the same 404 as the local API', async () => {
    vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
    nativeDriver({
      existsFile: async () => ({ exists: false }),
      shareFile: async () => ({ shared: false }),
    })
    await expect(downloadProfileExport()).rejects.toMatchObject({
      status: 404,
      type: 'urn:velotrace:error:not-found',
    })
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('keeps the ZIP response for local previews without a native share bridge', async () => {
    vi.stubEnv('VITE_LOCAL_MOBILE', 'true')
    nativeDriver({})
    const blob = new Blob(['zip'], { type: 'application/zip' })
    vi.mocked(apiFetch).mockResolvedValueOnce(blob)
    await expect(downloadProfileExport()).resolves.toBe(blob)
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith('/profile/export/download', {
      responseType: 'blob',
      timeoutMs: 0,
      signal: undefined,
    })
  })
})
