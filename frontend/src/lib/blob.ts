/** Reads a Blob or File in browsers and WebViews without Blob.arrayBuffer. */
export function readBlobBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result)
      } else {
        reject(new Error('Failed to read blob as ArrayBuffer'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'))
    reader.readAsArrayBuffer(blob)
  })
}

/**
 * Reads binary data in browsers and WebViews.
 *
 * @param blob - File or caller-selected slice.
 * @returns A byte view over the read buffer.
 * @throws If the underlying file cannot be read.
 */
export async function readBlobBytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await readBlobBuffer(blob))
}

/**
 * Isolates the exact bytes that can be transferred to another thread.
 *
 * @param bytes - A whole file or a view into a larger buffer.
 * @returns A view reusing the original ArrayBuffer when it holds exactly the requested bytes.
 * @throws If the input buffer is already detached.
 */
export function transferableBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const { buffer, byteOffset, byteLength } = bytes
  return buffer instanceof ArrayBuffer && byteOffset === 0 && byteLength === buffer.byteLength
    ? new Uint8Array(buffer)
    : new Uint8Array(bytes)
}
