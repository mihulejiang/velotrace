type Dimensions = { width: number | null; height: number | null }

const unknownSize = { width: null, height: null }

function dimensions(width: number, height: number): Dimensions {
  return width && height ? { width, height } : unknownSize
}

function jpegDimensions(view: DataView): Dimensions {
  let pos = 2
  while (pos + 3 < view.byteLength && view.getUint8(pos) === 0xff) {
    pos++
    while (pos < view.byteLength && view.getUint8(pos) === 0xff) pos++
    if (pos + 2 >= view.byteLength) break
    const marker = view.getUint8(pos++)
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    const size = view.getUint16(pos)
    if (size < 2) break
    // Only SOF markers carry dimensions. Skip Huffman, extension and arithmetic tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 7 || pos + 7 > view.byteLength) break
      return dimensions(view.getUint16(pos + 5), view.getUint16(pos + 3))
    }
    pos += size
  }
  return unknownSize
}

/**
 * Read the image size from the header without decoding the pixel data.
 * @param bytes - A PNG, GIF, JPEG or WebP file.
 * @returns Pixel dimensions, both null for missing or unrecognized headers.
 */
export function imageDimensions(bytes: Uint8Array): Dimensions {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (start: number, size = 4) =>
    String.fromCharCode(...bytes.subarray(start, start + size))

  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegDimensions(view)
  if (bytes.length >= 24 && tag(0, 8) === '\x89PNG\r\n\x1a\n' && tag(12) === 'IHDR') {
    return dimensions(view.getUint32(16), view.getUint32(20))
  }
  if (bytes.length >= 10 && (tag(0, 6) === 'GIF87a' || tag(0, 6) === 'GIF89a')) {
    return dimensions(view.getUint16(6, true), view.getUint16(8, true))
  }
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return unknownSize
  switch (tag(12)) {
    case 'VP8X': {
      if (bytes.length < 30) return unknownSize
      // Extended WebP stores each canvas dimension minus one in a little-endian uint24.
      const uint24 = (pos: number) => view.getUint16(pos, true) + view.getUint8(pos + 2) * 65536
      return dimensions(uint24(24) + 1, uint24(27) + 1)
    }
    case 'VP8L': {
      if (bytes.length < 25 || bytes[20] !== 0x2f) return unknownSize
      const packed = view.getUint32(21, true)
      return dimensions((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1)
    }
    case 'VP8 ':
      if (bytes.length < 30 || tag(23, 3) !== '\x9d\x01\x2a') return unknownSize
      return dimensions(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
    default:
      return unknownSize
  }
}
