import { crc32, deflateRawSync } from 'node:zlib'

interface ZipInputEntry {
  name: string | Uint8Array
  data: Uint8Array | string
  deflate?: boolean
}

/** Builds a valid standard ZIP buffer (Stored or Deflate) for synthetic tests. */
export function buildTestZip(entries: ZipInputEntry[]): Uint8Array<ArrayBuffer> {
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
