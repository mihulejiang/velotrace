import { uint8ToBase64 } from '@/local/db/crypto'
import {
  createDefaultLocalDriver,
  getNativeLocalStoragePlugin,
  NATIVE_FILE_CHUNK_BYTES,
  normalizeSandboxPath,
  type NativeLocalStoragePlugin,
} from '@/local/db/driver'

import { readBlobBuffer, transferableBytes } from './blob'

const nativeBlobPaths = new WeakMap<Blob, string>()

/** Creates a handle to a finished sandbox file without loading its contents into the WebView. */
export function createNativeFileBlob(
  sandboxPath: string,
  mimeType = 'application/octet-stream',
): Blob {
  const safePath = normalizeSandboxPath(sandboxPath)
  const blob = new Blob([], { type: mimeType })
  nativeBlobPaths.set(blob, safePath)
  return blob
}

/** Returns the sandbox path associated with a native file handle, if any. */
export function getNativeFileBlobPath(blob: Blob): string | undefined {
  return nativeBlobPaths.get(blob)
}

/**
 * Removes a temporary export without masking an encoding or sharing error.
 *
 * @param path - Sandbox-relative path of the file.
 * @returns Resolves after the best-effort cleanup.
 * @throws Never.
 */
export async function deleteNativeExport(path: string): Promise<void> {
  try {
    await getNativeLocalStoragePlugin()?.deleteFile({ path: normalizeSandboxPath(path) })
  } catch {
    // The native bridge may already have removed the file or closed.
  }
}

/**
 * Releases the sandbox file owned by an exported native handle.
 *
 * @param blob - A native handle, browser blob or absent export.
 * @returns Resolves after the best-effort cleanup.
 * @throws Never.
 */
export async function disposeExportedBlob(blob: Blob | null | undefined): Promise<void> {
  if (!blob) return
  const path = nativeBlobPaths.get(blob)
  if (path === undefined) return
  nativeBlobPaths.delete(blob)
  await deleteNativeExport(path)
}

/**
 * Resolves a sandbox handle for a consumer that needs the file contents.
 *
 * @param blob - Browser contents or a native file handle.
 * @returns The original browser blob or the bytes of the native export.
 * @throws If the native file is missing or unreadable.
 */
export async function materializeBlob(blob: Blob): Promise<Blob> {
  const sandboxPath = getNativeFileBlobPath(blob)
  if (sandboxPath === undefined) return blob
  const bytes = await createDefaultLocalDriver().readFile(sandboxPath)
  if (bytes === null) throw new Error(`Native export file not found: ${sandboxPath}`)
  return new Blob([transferableBytes(bytes)], { type: blob.type || 'application/octet-stream' })
}

async function stageExport(
  plugin: NativeLocalStoragePlugin,
  blob: Blob,
  path: string,
  signal?: AbortSignal,
): Promise<void> {
  if (typeof plugin.writeFileChunk !== 'function') {
    const bytes = new Uint8Array(await readBlobBuffer(blob))
    await plugin.writeFile({ path, dataBase64: uint8ToBase64(bytes) })
    return
  }
  if (blob.size === 0) {
    await plugin.writeFileChunk({ path, dataBase64: '', append: false })
    return
  }
  for (let offset = 0; offset < blob.size; offset += NATIVE_FILE_CHUNK_BYTES) {
    if (signal?.aborted) return
    const part = blob.slice(offset, offset + NATIVE_FILE_CHUNK_BYTES)
    const bytes = new Uint8Array(await readBlobBuffer(part))
    await plugin.writeFileChunk({ path, dataBase64: uint8ToBase64(bytes), append: offset > 0 })
  }
}

function exportFilename(filename: string): string {
  return (
    filename
      .split(/[/\\]/)
      .pop()!
      .replace(/[:<>|?*"\p{Cc}]/gu, '_')
      .replace(/^[. ]+/, '') || 'export.bin'
  )
}

// Browsers may drop simultaneous downloads. Editing a set ends the wait immediately.
function betweenImages(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    function finish() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, 400)
    signal?.addEventListener('abort', finish)
  })
}

/**
 * Offers a PNG set in one native chooser, or sequential browser downloads.
 *
 * @param images - The previewed images in page order.
 * @param signal - Stop pending downloads or staging before the native chooser opens.
 * @returns One receipt for the whole set on native platforms.
 * @throws If any image cannot be staged or handed off.
 */
export async function downloadImages(
  images: { blob: Blob; filename: string }[],
  signal?: AbortSignal,
): Promise<{ shared: boolean } | void> {
  if (signal?.aborted) return
  const plugin = getNativeLocalStoragePlugin()
  if (typeof plugin?.shareFile === 'function') {
    const paths: string[] = []
    try {
      for (const { blob, filename } of images) {
        const path = normalizeSandboxPath(`exports/${exportFilename(filename)}`)
        paths.push(path)
        await stageExport(plugin, blob, path, signal)
        if (signal?.aborted) return
      }
      return await plugin.shareFile({ paths, mimeType: 'image/png' })
    } finally {
      // Both native choosers own a staged copy by the time they return.
      await Promise.all(paths.map(deleteNativeExport))
    }
  }
  for (const [i, { blob, filename }] of images.entries()) {
    if (signal?.aborted) return
    if (i) await betweenImages(signal)
    await downloadBlob(blob, filename, signal)
  }
}

/**
 * Shares a sandbox file on mobile or starts a browser download.
 *
 * @param blob - Export contents or a handle created by createNativeFileBlob.
 * @param filename - Suggested download name.
 * @param signal - Cancel before a file is handed off to the browser or native chooser.
 * @returns The native chooser receipt, or nothing for a browser download.
 * A native handoff does not guarantee the recipient saved the file.
 * @throws If reading, staging or sharing the export fails.
 */
export async function downloadBlob(
  blob: Blob,
  filename: string,
  signal?: AbortSignal,
): Promise<{ shared: boolean } | void> {
  if (signal?.aborted) return
  const plugin = getNativeLocalStoragePlugin()
  if (plugin && typeof plugin.shareFile === 'function') {
    const safeFilename = exportFilename(filename)
    const existingPath = nativeBlobPaths.get(blob)
    const path = existingPath ?? normalizeSandboxPath(`exports/${safeFilename}`)
    if (!existingPath) {
      try {
        await stageExport(plugin, blob, path, signal)
      } finally {
        if (signal?.aborted) await deleteNativeExport(path)
      }
      if (signal?.aborted) return
    }
    // Android recipients open the FileProvider URI asynchronously. Reuse the path on the next export.
    return plugin.shareFile({ path, filename: safeFilename, mimeType: blob.type || undefined })
  }

  const resolvedBlob = await materializeBlob(blob)
  if (signal?.aborted) return
  const url = URL.createObjectURL(resolvedBlob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    // WebKit may not start reading the URL until after the click handler returns.
    const timer = setTimeout(() => URL.revokeObjectURL(url), 60_000)
    ;(timer as { unref?: () => void }).unref?.()
  }
}
