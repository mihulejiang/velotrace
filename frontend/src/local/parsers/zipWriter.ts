import { normalizeSandboxPath } from '../db/driver'
import {
  crc32,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES,
  ZipFormatError,
} from './zipReader'

/** Writes a standard, uncompressed UTF-8 ZIP within the local importer's size limits. */
export function createStoredZip(files: ReadonlyMap<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  const entries = []
  let dataSize = 0
  let centralOffset = 0
  let centralSize = 0
  if (files.size > MAX_ZIP_ENTRIES) throw new ZipFormatError('too_large', 'Too many backup files')
  for (const [path, data] of files) {
    if (normalizeSandboxPath(path) !== path || /^[A-Za-z]:/.test(path)) {
      throw new ZipFormatError('unsafe_entry', 'Invalid backup path')
    }
    const name = encoder.encode(path)
    dataSize += data.length
    if (
      name.length > 0xffff ||
      data.length > MAX_ZIP_ENTRY_BYTES ||
      dataSize > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES
    ) {
      throw new ZipFormatError('too_large', 'Backup exceeds ZIP limits')
    }
    entries.push({ name, data })
    centralOffset += 30 + name.length + data.length
    centralSize += 46 + name.length
  }

  const bytes = new Uint8Array(centralOffset + centralSize + 22)
  const view = new DataView(bytes.buffer)
  const now = new Date()
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  let offset = 0
  let central = centralOffset
  for (const { name, data } of entries) {
    view.setUint32(offset, 0x04034b50, true)
    view.setUint16(offset + 4, 20, true)
    view.setUint16(offset + 6, 0x0800, true) // UTF-8, method 0 (Stored)
    view.setUint16(offset + 10, time, true)
    view.setUint16(offset + 12, date, true)
    view.setUint32(offset + 14, crc32(data), true)
    view.setUint32(offset + 18, data.length, true)
    view.setUint32(offset + 22, data.length, true)
    view.setUint16(offset + 26, name.length, true)
    bytes.set(name, offset + 30)
    bytes.set(data, offset + 30 + name.length)

    view.setUint32(central, 0x02014b50, true)
    view.setUint16(central + 4, 20, true)
    // Both headers use the same fields from version-needed through extra-field length.
    bytes.set(bytes.subarray(offset + 4, offset + 30), central + 6)
    view.setUint32(central + 42, offset, true)
    bytes.set(name, central + 46)
    central += 46 + name.length
    offset += 30 + name.length + data.length
  }

  view.setUint32(central, 0x06054b50, true)
  view.setUint16(central + 8, entries.length, true)
  view.setUint16(central + 10, entries.length, true)
  view.setUint32(central + 12, centralSize, true)
  view.setUint32(central + 16, centralOffset, true)
  return bytes
}
