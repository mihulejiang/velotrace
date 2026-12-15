import { afterEach, describe, expect, it, vi } from 'vitest'

import { base64ToUint8, uint8ToBase64 } from '@/local/db/crypto'
import { LocalDatabase } from '@/local/db/database'
import {
  CapacitorLocalSqlDriver,
  getNativeLocalStoragePlugin,
  NATIVE_FILE_CHUNK_BYTES,
  type NativeLocalStoragePlugin,
} from '@/local/db/driver'

const chunkSize = 512 * 1024

function nativeDriver(methods: Partial<NativeLocalStoragePlugin>) {
  vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: methods } })
  return new CapacitorLocalSqlDriver(getNativeLocalStoragePlugin()!)
}

function failSecondChunk(files = new Map<string, Buffer>()) {
  let writes = 0
  return nativeDriver({
    async existsFile({ path }) {
      return { exists: files.has(path) }
    },
    async readFile({ path }) {
      return { exists: files.has(path), dataBase64: files.get(path)?.toString('base64') ?? null }
    },
    async writeFileChunk({ path, dataBase64, append }) {
      if (++writes === 2) throw new Error('Disk full')
      const bytes = Buffer.from(dataBase64, 'base64')
      const file = append ? Buffer.concat([files.get(path)!, bytes]) : bytes
      files.set(path, file)
      return { size: file.length }
    },
    async deleteFile({ path }) {
      return { deleted: files.delete(path) }
    },
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('Capacitor sandbox files', () => {
  it('truncates then appends sequential 512 KiB writes and returns the native size', async () => {
    expect(NATIVE_FILE_CHUNK_BYTES).toBe(chunkSize)
    const data = new Uint8Array(chunkSize * 2 + 3)
    data.set([1, 2, 3], chunkSize - 1)
    data.set([4, 5, 6], chunkSize * 2)
    let written = 0
    const writeFileChunk = vi.fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>(
      async ({ path, dataBase64, append }) => {
        expect(path).toBe('raw/file.fit')
        expect(append).toBe(written > 0)
        const bytes = base64ToUint8(dataBase64)
        expect(bytes.length).toBe(Math.min(chunkSize, data.length - written))
        expect(Buffer.compare(bytes, data.subarray(written, written + bytes.length))).toBe(0)
        await Promise.resolve()
        written += bytes.length
        return { size: written }
      },
    )
    const driver = nativeDriver({ writeFileChunk, existsFile: async () => ({ exists: false }) })
    await expect(driver.writeFile('/raw\\file.fit', data)).resolves.toEqual({ size: data.length })
    expect(writeFileChunk).toHaveBeenCalledTimes(3)
    await expect(driver.writeFile('raw/../bad', data)).rejects.toThrow('Invalid sandbox path')
  })

  it('rewrites the full 1 MiB media file on retry after the second chunk fails', async () => {
    const db = new LocalDatabase(failSecondChunk())
    const photo = new Uint8Array(1024 * 1024).fill(23)
    photo.fill(42, chunkSize)
    await expect(db.writeMediaFile(photo, 'jpg')).rejects.toThrow('Disk full')
    const retry = await db.writeMediaFile(photo, 'jpg')
    const saved = await db.readMediaFile(retry.path)
    expect(saved?.length).toBe(photo.length)
    expect(Buffer.compare(saved!, photo)).toBe(0)
    expect(retry.created).toBe(true)
  })

  it('restores all original bytes after a failed chunked overwrite', async () => {
    const path = 'streams/ride.json.gz'
    const original = Buffer.alloc(chunkSize + 9, 37)
    const driver = failSecondChunk(new Map([[path, original]]))
    await expect(driver.writeFile(path, new Uint8Array(chunkSize + 1))).rejects.toThrow('Disk full')
    expect(Buffer.compare((await driver.readFile(path))!, original)).toBe(0)
  })

  it('preserves the write error if removing a partial first chunk fails', async () => {
    const error = new Error('Write failed')
    const deleteFile = vi
      .fn<NativeLocalStoragePlugin['deleteFile']>()
      .mockRejectedValue(new Error('Delete failed'))
    const driver = nativeDriver({
      existsFile: async () => ({ exists: false }),
      writeFileChunk: async () => {
        throw error
      },
      deleteFile,
    })
    await expect(driver.writeFile('raw/file.fit', new Uint8Array([1]))).rejects.toBe(error)
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: 'raw/file.fit' })
  })

  it('reads short chunks by byte offset and stops at total size even without eof', async () => {
    const data = new Uint8Array(chunkSize + 9).fill(13)
    data[chunkSize] = 99
    const offsets: number[] = []
    const driver = nativeDriver({
      async readFileChunk({ path, offset, length }) {
        expect(path).toBe('raw/file.fit')
        expect(length).toBe(chunkSize)
        offsets.push(offset)
        const part = data.subarray(offset, offset + (offset === 0 ? 4 : length))
        return { exists: true, dataBase64: uint8ToBase64(part), totalSize: data.length, eof: false }
      },
    })
    const result = await driver.readFile('/raw/file.fit')
    expect(Buffer.compare(result!, data)).toBe(0)
    expect(offsets).toEqual([0, 4, chunkSize + 4])
    await expect(driver.readFile('../file.fit')).rejects.toThrow('Invalid sandbox path')
  })

  it('truncates empty files once, distinguishes missing files and rejects stalled reads', async () => {
    const writeFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
      .mockResolvedValue({ size: 0 })
    const readFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['readFileChunk']>>()
      .mockResolvedValueOnce({ exists: true, totalSize: 0, dataBase64: '', eof: true })
      .mockResolvedValueOnce({ exists: false, totalSize: 0, dataBase64: null, eof: true })
      .mockResolvedValueOnce({ exists: true, totalSize: 10, dataBase64: '', eof: false })
      .mockResolvedValueOnce({ exists: true, totalSize: 10, dataBase64: 'AQ==', eof: false })
      .mockResolvedValueOnce({ exists: false, totalSize: 0, dataBase64: null, eof: true })
    const driver = nativeDriver({
      writeFileChunk,
      readFileChunk,
      existsFile: async () => ({ exists: false }),
    })
    await expect(driver.writeFile('zero', new Uint8Array())).resolves.toEqual({ size: 0 })
    expect(writeFileChunk).toHaveBeenCalledExactlyOnceWith({
      path: 'zero',
      dataBase64: '',
      append: false,
    })
    await expect(driver.readFile('zero')).resolves.toEqual(new Uint8Array())
    await expect(driver.readFile('missing')).resolves.toBeNull()
    await expect(driver.readFile('stalled')).rejects.toThrow(/empty/i)
    await expect(driver.readFile('removed')).rejects.toThrow('File disappeared during native read')
    expect(readFileChunk).toHaveBeenCalledTimes(5)
  })

  it('retains whole-file IO on earlier versions of the bridge', async () => {
    const writeFile = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFile']>>()
      .mockResolvedValue({ size: 2 })
    const readFile = vi
      .fn<NonNullable<NativeLocalStoragePlugin['readFile']>>()
      .mockResolvedValueOnce({ exists: true, dataBase64: 'AQI=' })
      .mockResolvedValueOnce({ exists: false, dataBase64: null })
    const driver = nativeDriver({ writeFile, readFile })
    const data = new Uint8Array([1, 2])
    await expect(driver.writeFile('/file', data)).resolves.toEqual({ size: 2 })
    expect(writeFile).toHaveBeenCalledWith({ path: 'file', dataBase64: 'AQI=' })
    await expect(driver.readFile('/file')).resolves.toEqual(data)
    expect(readFile).toHaveBeenCalledWith({ path: 'file' })
    await expect(driver.readFile('missing')).resolves.toBeNull()
  })
})
