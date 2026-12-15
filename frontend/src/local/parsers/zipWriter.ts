import { type FileChunkWriter, NATIVE_FILE_CHUNK_BYTES, normalizeSandboxPath } from '../db/driver'
import {
  crc32,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES,
  ZipFormatError,
} from './zipReader'

const LOCAL_HEADER_BYTES = 30
const CENTRAL_HEADER_BYTES = 46
const END_RECORD_BYTES = 22

interface StoredEntry {
  name: string
  data: Uint8Array | ((maxBytes: number) => Promise<Uint8Array | null>)
}

/** Tracks the directory and offsets without retaining any entry payloads. */
class StoredZipDirectory {
  private readonly encoder = new TextEncoder()
  private readonly now = new Date()
  readonly headers = new Map<string, Uint8Array>()
  private centralOffset = 0
  private centralSize = 0

  constructor(private readonly maxTotalBytes: number) {
    if (maxTotalBytes < END_RECORD_BYTES) {
      throw new ZipFormatError('too_large', 'Backup exceeds ZIP limits')
    }
  }

  get totalBytes() {
    return this.centralOffset + this.centralSize + END_RECORD_BYTES
  }

  prepare(path: string) {
    if (this.headers.size >= MAX_ZIP_ENTRIES) {
      throw new ZipFormatError('too_large', 'Too many backup files')
    }
    if (normalizeSandboxPath(path) !== path || /^[A-Za-z]:/.test(path) || this.headers.has(path)) {
      throw new ZipFormatError('unsafe_entry', 'Invalid or duplicate backup path')
    }
    const name = this.encoder.encode(path)
    // Reserve both headers and both UTF-8 filenames before reading a sandbox file.
    const overhead = LOCAL_HEADER_BYTES + CENTRAL_HEADER_BYTES + 2 * name.length
    const maxBytes = Math.min(MAX_ZIP_ENTRY_BYTES, this.maxTotalBytes - this.totalBytes - overhead)
    if (name.length > 0xffff || maxBytes < 0) {
      throw new ZipFormatError('too_large', 'Backup exceeds ZIP limits')
    }
    return { path, name, maxBytes }
  }

  add(entry: ReturnType<StoredZipDirectory['prepare']>, data: Uint8Array) {
    const { name, path, maxBytes } = entry
    if (data.length > maxBytes) throw new ZipFormatError('too_large', 'Backup exceeds ZIP limits')

    const now = this.now
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
    const local = new Uint8Array(LOCAL_HEADER_BYTES + name.length)
    const view = new DataView(local.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 0x0800, true) // UTF-8, method 0 (Stored)
    view.setUint16(10, time, true)
    view.setUint16(12, date, true)
    view.setUint32(14, crc32(data), true)
    view.setUint32(18, data.length, true)
    view.setUint32(22, data.length, true)
    view.setUint16(26, name.length, true)
    local.set(name, LOCAL_HEADER_BYTES)

    const central = new Uint8Array(CENTRAL_HEADER_BYTES + name.length)
    const record = new DataView(central.buffer)
    record.setUint32(0, 0x02014b50, true)
    record.setUint16(4, 20, true)
    // Both headers use the same fields from version-needed through extra-field length.
    central.set(local.subarray(4, LOCAL_HEADER_BYTES), 6)
    record.setUint32(42, this.centralOffset, true)
    central.set(name, CENTRAL_HEADER_BYTES)
    this.headers.set(path, central)
    this.centralSize += central.length
    this.centralOffset += local.length + data.length
    return local
  }

  endRecord() {
    const end = new Uint8Array(END_RECORD_BYTES)
    const view = new DataView(end.buffer)
    view.setUint32(0, 0x06054b50, true)
    view.setUint16(8, this.headers.size, true)
    view.setUint16(10, this.headers.size, true)
    view.setUint32(12, this.centralSize, true)
    view.setUint32(16, this.centralOffset, true)
    return end
  }
}

/** Writes a standard, uncompressed UTF-8 ZIP within the local importer's size limits. */
export function createStoredZip(files: ReadonlyMap<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const directory = new StoredZipDirectory(MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES)
  const parts: Uint8Array[] = []
  for (const [path, data] of files) {
    parts.push(directory.add(directory.prepare(path), data), data)
  }
  const bytes = new Uint8Array(directory.totalBytes)
  let offset = 0
  for (const part of [...parts, ...directory.headers.values(), directory.endRecord()]) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

/**
 * Writes a Stored ZIP one entry at a time with backpressure from the sandbox driver.
 *
 * @param entries - Files in archive order. Lazy readers receive the remaining payload limit.
 * @param writeChunk - Receives each full bridge chunk followed by the remaining bytes.
 * @param maxTotalBytes - Maximum archive size including the central directory and end record.
 * @returns The number of archive bytes written.
 * @throws If an entry is missing, a limit is exceeded, or the driver fails.
 */
export async function writeStoredZipStream(
  entries: AsyncIterable<StoredEntry>,
  writeChunk: FileChunkWriter,
  maxTotalBytes = MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES,
): Promise<{ totalBytes: number }> {
  const directory = new StoredZipDirectory(
    Math.min(maxTotalBytes, MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES),
  )
  let chunk = new Uint8Array(NATIVE_FILE_CHUNK_BYTES)
  let used = 0
  let append = false

  async function push(bytes: Uint8Array) {
    let offset = 0
    while (offset < bytes.length) {
      const count = Math.min(chunk.length - used, bytes.length - offset)
      chunk.set(bytes.subarray(offset, offset + count), used)
      used += count
      offset += count
      if (used === chunk.length) {
        await writeChunk(chunk, append)
        append = true
        chunk = new Uint8Array(NATIVE_FILE_CHUNK_BYTES)
        used = 0
      }
    }
  }

  for await (const { name, data } of entries) {
    const entry = directory.prepare(name)
    const bytes = typeof data === 'function' ? await data(entry.maxBytes) : data
    if (!bytes) throw new Error('Missing file referenced by local profile')
    await push(directory.add(entry, bytes))
    await push(bytes)
  }
  for (const header of directory.headers.values()) await push(header)
  await push(directory.endRecord())
  if (used) await writeChunk(chunk.slice(0, used), append)
  return { totalBytes: directory.totalBytes }
}
