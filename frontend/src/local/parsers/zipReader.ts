/**
 * Pure TypeScript zero-dependency ZIP archive reader for on-device bulk imports.
 *
 * Parses the ZIP Central Directory (including ZIP64 extensions), validates against
 * zip-slip paths, symlinks, entry-count caps and decompression bombs, supports
 * Stored (method 0) and Deflate (method 8 via `DecompressionStream('deflate-raw')`),
 * and transparently unwraps a single top-level directory when an export was re-zipped.
 */

export const MAX_ZIP_ENTRIES = 20_000
export const MAX_ZIP_ENTRY_BYTES = 200 * 1024 * 1024
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024

const SIG_LOCAL_FILE_HEADER = 0x04034b50
const SIG_CENTRAL_DIR_HEADER = 0x02014b50
const SIG_EOCD = 0x06054b50
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50
const SIG_ZIP64_EOCD = 0x06064b50

const METHOD_STORED = 0
const METHOD_DEFLATE = 8

export class ZipFormatError extends Error {
  constructor(
    readonly code: 'invalid_zip' | 'unsafe_entry' | 'too_large' | 'unsupported_compression',
    message: string,
  ) {
    super(message)
    this.name = 'ZipFormatError'
  }
}

export interface ZipEntry {
  /** Raw normalized POSIX path inside the archive (forward slashes). */
  readonly name: string
  /** Path with an optional single top-level wrapper folder stripped. */
  readonly normalizedName: string
  readonly compressionMethod: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly localHeaderOffset: number
  readonly isEncrypted: boolean
}

export interface ZipArchive {
  readonly entries: readonly ZipEntry[]
  readonly wrapperPrefix: string | null
  has(relativePath: string): boolean
  getEntry(relativePath: string): ZipEntry | null
  readEntry(entryOrPath: ZipEntry | string, maxBytes?: number): Promise<Uint8Array | null>
}

/** Checks whether raw bytes begin with a standard ZIP signature. */
export function isZipBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false
  const b0 = bytes[0]
  const b1 = bytes[1]
  const b2 = bytes[2]
  const b3 = bytes[3]
  return (
    b0 === 0x50 &&
    b1 === 0x4b &&
    ((b2 === 0x03 && b3 === 0x04) || (b2 === 0x05 && b3 === 0x06) || (b2 === 0x07 && b3 === 0x08))
  )
}

function readUint64AsSafeNumber(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true)
  const hi = view.getUint32(offset + 4, true)
  const value = hi * 0x100000000 + lo
  if (!Number.isSafeInteger(value)) {
    throw new ZipFormatError('too_large', 'ZIP64 offset or size exceeds safe integer range')
  }
  return value
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65_557)
  for (let pos = bytes.byteLength - 22; pos >= minOffset; pos -= 1) {
    if (view.getUint32(pos, true) === SIG_EOCD) {
      const commentLen = view.getUint16(pos + 20, true)
      if (pos + 22 + commentLen === bytes.byteLength) {
        return pos
      }
    }
  }
  throw new ZipFormatError('invalid_zip', 'Invalid ZIP archive: End of Central Directory not found')
}

function validateAndNormalizePath(rawName: string): string {
  const normalized = rawName.replace(/\\/g, '/')
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0')) {
    throw new ZipFormatError('unsafe_entry', `Archive contains an unsafe entry name: ${rawName}`)
  }
  if (/^[A-Za-z]:/.test(normalized)) {
    throw new ZipFormatError('unsafe_entry', `Archive contains a drive-qualified path: ${rawName}`)
  }
  const parts = normalized.split('/')
  if (parts.some((p) => p === '..')) {
    throw new ZipFormatError('unsafe_entry', `Archive contains a path traversal entry: ${rawName}`)
  }
  return normalized
}

function detectSingleWrapperPrefix(names: readonly string[]): string | null {
  let candidate: string | null = null
  for (const name of names) {
    const parts = name.split('/')
    if (parts[0] === '__MACOSX' || parts.some((p) => !p || p.startsWith('.'))) {
      continue
    }
    if (parts.length < 2) {
      return null
    }
    const top = `${parts[0]!}/`
    if (candidate === null) {
      candidate = top
    } else if (candidate !== top) {
      return null
    }
  }
  return candidate
}

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌' +
  '█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0'

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function decodeCp437(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!
    out += b < 0x80 ? String.fromCharCode(b) : (CP437_HIGH[b - 0x80] ?? '\ufffd')
  }
  return out
}

function decodeZipEntryName(
  nameBytes: Uint8Array,
  flags: number,
  unicodeExtraName: string | null,
  utf8Decoder: TextDecoder,
  utf8StrictDecoder: TextDecoder,
): string {
  if (unicodeExtraName !== null) {
    return unicodeExtraName
  }
  if ((flags & 0x0800) !== 0) {
    return utf8Decoder.decode(nameBytes)
  }
  try {
    return utf8StrictDecoder.decode(nameBytes)
  } catch {
    return decodeCp437(nameBytes)
  }
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new ZipFormatError(
      'unsupported_compression',
      'DecompressionStream is not available to inflate ZIP entries',
    )
  }

  const ds = new DecompressionStream('deflate-raw')
  const writer = ds.writable.getWriter()
  const copy = new Uint8Array(compressed.byteLength)
  copy.set(compressed)
  const writePromise = writer
    .write(copy)
    .then(() => writer.close())
    .catch(() => {})

  const reader = ds.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          await Promise.allSettled([
            writer.abort(
              new Error(`ZIP entry exceeds maximum allowed uncompressed size (${maxBytes} bytes)`),
            ),
            reader.cancel(),
          ])
          throw new ZipFormatError(
            'too_large',
            `ZIP entry exceeds maximum allowed uncompressed size (${maxBytes} bytes)`,
          )
        }
        chunks.push(value)
      }
    }
  } finally {
    await writePromise
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/**
 * Parses a ZIP archive buffer and returns a random-access {@link ZipArchive} reader.
 */
export function openZipArchive(
  bytes: Uint8Array,
  options: {
    maxEntries?: number
    maxEntryBytes?: number
    maxTotalUncompressedBytes?: number
  } = {},
): ZipArchive {
  const maxEntries = options.maxEntries ?? MAX_ZIP_ENTRIES
  const maxEntryBytes = options.maxEntryBytes ?? MAX_ZIP_ENTRY_BYTES
  const maxTotalBytes = options.maxTotalUncompressedBytes ?? MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES

  if (bytes.byteLength < 22) {
    throw new ZipFormatError('invalid_zip', 'Archive is too small to be a valid ZIP file')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findEocdOffset(bytes, view)

  let entryCount = view.getUint16(eocdOffset + 10, true)
  let cdSize = view.getUint32(eocdOffset + 12, true)
  let cdOffset = view.getUint32(eocdOffset + 16, true)

  // Handle ZIP64 EOCD when standard 16/32-bit fields overflow.
  if (
    (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdOffset >= 20 &&
    view.getUint32(eocdOffset - 20, true) === SIG_ZIP64_EOCD_LOCATOR
  ) {
    const zip64EocdOffset = readUint64AsSafeNumber(view, eocdOffset - 12)
    if (
      zip64EocdOffset + 56 > bytes.byteLength ||
      view.getUint32(zip64EocdOffset, true) !== SIG_ZIP64_EOCD
    ) {
      throw new ZipFormatError('invalid_zip', 'Corrupt ZIP64 End of Central Directory')
    }
    entryCount = readUint64AsSafeNumber(view, zip64EocdOffset + 32)
    cdSize = readUint64AsSafeNumber(view, zip64EocdOffset + 40)
    cdOffset = readUint64AsSafeNumber(view, zip64EocdOffset + 48)
  }

  if (entryCount > maxEntries) {
    throw new ZipFormatError(
      'too_large',
      `Archive contains ${entryCount} entries; maximum allowed is ${maxEntries}`,
    )
  }
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new ZipFormatError('invalid_zip', 'ZIP Central Directory extends past end of file')
  }

  const utf8Decoder = new TextDecoder('utf-8', { fatal: false })
  const utf8StrictDecoder = new TextDecoder('utf-8', { fatal: true })
  const rawEntries: Array<{
    name: string
    compressionMethod: number
    compressedSize: number
    uncompressedSize: number
    localHeaderOffset: number
    isEncrypted: boolean
  }> = []
  const seenNames = new Set<string>()
  let totalUncompressed = 0
  let cursor = cdOffset

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new ZipFormatError('invalid_zip', 'Truncated ZIP Central Directory entry')
    }
    if (view.getUint32(cursor, true) !== SIG_CENTRAL_DIR_HEADER) {
      throw new ZipFormatError('invalid_zip', 'Invalid ZIP Central Directory signature')
    }

    const flags = view.getUint16(cursor + 8, true)
    const compressionMethod = view.getUint16(cursor + 10, true)
    let compressedSize = view.getUint32(cursor + 20, true)
    let uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const externalAttrs = view.getUint32(cursor + 38, true)
    let localHeaderOffset = view.getUint32(cursor + 42, true)

    const nameStart = cursor + 46
    const extraStart = nameStart + nameLen
    const nextCursor = extraStart + extraLen + commentLen
    if (nextCursor > cdOffset + cdSize || nextCursor > bytes.byteLength) {
      throw new ZipFormatError('invalid_zip', 'ZIP Central Directory entry extends past archive')
    }

    const nameBytes = bytes.subarray(nameStart, nameStart + nameLen)
    let unicodeExtraName: string | null = null

    // Parse extra fields: ZIP64 (0x0001) and Info-ZIP Unicode Path Extra Field (0x7075).
    const needZip64 =
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    if (extraLen > 0) {
      let exPos = extraStart
      const exEnd = extraStart + extraLen
      while (exPos + 4 <= exEnd) {
        const headerId = view.getUint16(exPos, true)
        const dataSize = view.getUint16(exPos + 2, true)
        exPos += 4
        if (exPos + dataSize > exEnd) {
          break
        }
        if (headerId === 0x0001 && needZip64) {
          let fieldPos = exPos
          if (uncompressedSize === 0xffffffff && fieldPos + 8 <= exPos + dataSize) {
            uncompressedSize = readUint64AsSafeNumber(view, fieldPos)
            fieldPos += 8
          }
          if (compressedSize === 0xffffffff && fieldPos + 8 <= exPos + dataSize) {
            compressedSize = readUint64AsSafeNumber(view, fieldPos)
            fieldPos += 8
          }
          if (localHeaderOffset === 0xffffffff && fieldPos + 8 <= exPos + dataSize) {
            localHeaderOffset = readUint64AsSafeNumber(view, fieldPos)
          }
        } else if (headerId === 0x7075 && dataSize > 5) {
          const version = bytes[exPos]
          const expectedCrc = view.getUint32(exPos + 1, true)
          if (version === 1 && expectedCrc === crc32(nameBytes)) {
            unicodeExtraName = utf8Decoder.decode(bytes.subarray(exPos + 5, exPos + dataSize))
          }
        }
        exPos += dataSize
      }
    }

    const rawName = decodeZipEntryName(
      nameBytes,
      flags,
      unicodeExtraName,
      utf8Decoder,
      utf8StrictDecoder,
    )
    cursor = nextCursor

    // Skip explicit directory records.
    if (rawName.endsWith('/') || rawName.endsWith('\\')) {
      continue
    }

    const unixMode = (externalAttrs >>> 16) & 0xffff
    if (unixMode !== 0 && (unixMode & 0o170000) === 0o120000) {
      throw new ZipFormatError('unsafe_entry', 'Archive contains a symlink entry')
    }

    const cleanName = validateAndNormalizePath(rawName)
    if (seenNames.has(cleanName)) {
      throw new ZipFormatError('unsafe_entry', `Archive contains a duplicate entry: ${cleanName}`)
    }
    seenNames.add(cleanName)

    if (uncompressedSize > maxEntryBytes) {
      throw new ZipFormatError('too_large', `Archive entry exceeds maximum size: ${cleanName}`)
    }
    totalUncompressed += uncompressedSize
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipFormatError('too_large', 'Archive total uncompressed size exceeds maximum limit')
    }

    rawEntries.push({
      name: cleanName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isEncrypted: (flags & 0x01) !== 0,
    })
  }

  const wrapperPrefix = detectSingleWrapperPrefix(rawEntries.map((e) => e.name))
  const entries: ZipEntry[] = rawEntries.map((entry) => ({
    ...entry,
    normalizedName:
      wrapperPrefix && entry.name.startsWith(wrapperPrefix)
        ? entry.name.slice(wrapperPrefix.length)
        : entry.name,
  }))

  const byRawName = new Map<string, ZipEntry>()
  const byNormalizedName = new Map<string, ZipEntry>()
  for (const entry of entries) {
    byRawName.set(entry.name, entry)
    byNormalizedName.set(entry.normalizedName, entry)
  }

  function getEntry(relativePath: string): ZipEntry | null {
    const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
    return byRawName.get(cleaned) ?? byNormalizedName.get(cleaned) ?? null
  }

  async function readEntry(
    entryOrPath: ZipEntry | string,
    entryMaxBytes = maxEntryBytes,
  ): Promise<Uint8Array | null> {
    const entry = typeof entryOrPath === 'string' ? getEntry(entryOrPath) : entryOrPath
    if (!entry) return null
    if (entry.isEncrypted) {
      throw new ZipFormatError(
        'unsupported_compression',
        `Encrypted ZIP entry is not supported: ${entry.name}`,
      )
    }
    if (entry.uncompressedSize > entryMaxBytes) {
      throw new ZipFormatError('too_large', `Archive entry exceeds read limit: ${entry.name}`)
    }

    const offset = entry.localHeaderOffset
    if (offset + 30 > bytes.byteLength) {
      throw new ZipFormatError('invalid_zip', `Truncated local file header for ${entry.name}`)
    }
    if (view.getUint32(offset, true) !== SIG_LOCAL_FILE_HEADER) {
      throw new ZipFormatError(
        'invalid_zip',
        `Invalid local file header signature for ${entry.name}`,
      )
    }

    const localNameLen = view.getUint16(offset + 26, true)
    const localExtraLen = view.getUint16(offset + 28, true)
    const dataStart = offset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + entry.compressedSize
    if (dataEnd > bytes.byteLength) {
      throw new ZipFormatError('invalid_zip', `Truncated payload for ${entry.name}`)
    }

    const slice = bytes.subarray(dataStart, dataEnd)
    if (entry.compressionMethod === METHOD_STORED) {
      if (slice.byteLength > entryMaxBytes) {
        throw new ZipFormatError('too_large', `Archive entry exceeds read limit: ${entry.name}`)
      }
      const copy = new Uint8Array(slice.byteLength)
      copy.set(slice)
      return copy
    }
    if (entry.compressionMethod === METHOD_DEFLATE) {
      return inflateRawBounded(slice, entryMaxBytes)
    }

    throw new ZipFormatError(
      'unsupported_compression',
      `Unsupported ZIP compression method ${entry.compressionMethod} for ${entry.name}`,
    )
  }

  return {
    entries,
    wrapperPrefix,
    has(relativePath: string): boolean {
      return getEntry(relativePath) !== null
    },
    getEntry,
    readEntry,
  }
}
