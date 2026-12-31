import { afterEach, describe, expect, it, vi } from 'vitest'

import { readBlobBytes } from '@/lib/blob'
import {
  createNativeFileBlob,
  disposeExportedBlob,
  downloadBlob,
  downloadImages,
  getNativeFileBlobPath,
} from '@/lib/download'
import { base64ToUint8 } from '@/local/db/crypto'
import type { NativeLocalStoragePlugin } from '@/local/db/driver'

function nativeShare(methods: Partial<NativeLocalStoragePlugin> = {}) {
  const shareFile = vi
    .fn<NonNullable<NativeLocalStoragePlugin['shareFile']>>()
    .mockResolvedValue({ shared: true })
  const deleteFile = vi.fn<NonNullable<NativeLocalStoragePlugin['deleteFile']>>()
  vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: { shareFile, deleteFile, ...methods } } })
  return { shareFile, deleteFile }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('disposeExportedBlob', () => {
  it('ignores synchronous native cleanup errors', async () => {
    const { deleteFile } = nativeShare()
    deleteFile.mockImplementationOnce(() => {
      throw new Error('plugin unavailable')
    })
    const handle = createNativeFileBlob('exports/film-test.mp4')
    await expect(disposeExportedBlob(handle)).resolves.toBeUndefined()
    expect(getNativeFileBlobPath(handle)).toBeUndefined()
  })

  it('forgets a native handle once even if deletion fails, ignoring other blobs', async () => {
    const { deleteFile } = nativeShare()
    deleteFile.mockRejectedValueOnce(new Error('already removed'))
    const handle = createNativeFileBlob('/exports/film-test.mp4', 'video/mp4')
    await Promise.all([handle, handle, new Blob(), null, undefined].map(disposeExportedBlob))
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith({ path: 'exports/film-test.mp4' })
    expect(getNativeFileBlobPath(handle)).toBeUndefined()
  })
})

describe('downloadImages', () => {
  const images = ['1.png', '2.png'].map((filename) => ({
    blob: new Blob(['x'], { type: 'image/png' }),
    filename,
  }))
  it.each([true, false])(
    'stages every image for a single chooser and preserves its receipt (%s)',
    async (shared) => {
      const writeFile = vi
        .fn<NativeLocalStoragePlugin['writeFile']>()
        .mockResolvedValue({ size: 1 })
      const { shareFile, deleteFile } = nativeShare({ writeFile })
      shareFile.mockResolvedValueOnce({ shared })
      await expect(downloadImages(images)).resolves.toEqual({ shared })
      const paths = ['exports/1.png', 'exports/2.png']
      expect(writeFile.mock.calls.map(([file]) => file.path)).toEqual(paths)
      expect(shareFile).toHaveBeenCalledExactlyOnceWith({ paths, mimeType: 'image/png' })
      expect(deleteFile.mock.calls.map(([file]) => file.path)).toEqual(paths)
    },
  )
  it.each([1, 2])(
    'cleans staged files and skips the native chooser on cancellation during write %i',
    async (cancelAt) => {
      const controller = new AbortController()
      let writes = 0
      const writeFile = vi
        .fn<NativeLocalStoragePlugin['writeFile']>()
        .mockImplementation(async () => {
          if (++writes === cancelAt) controller.abort()
          return { size: 1 }
        })
      const { shareFile, deleteFile } = nativeShare({ writeFile })
      await downloadImages(images, controller.signal)
      expect(writeFile).toHaveBeenCalledTimes(cancelAt)
      expect(shareFile).not.toHaveBeenCalled()
      expect(deleteFile.mock.calls.map(([file]) => file.path)).toEqual(
        writeFile.mock.calls.map(([file]) => file.path),
      )
    },
  )

  it('stops native staging mid-image when leaving an editor', async () => {
    const controller = new AbortController()
    const writeFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
      .mockImplementation(async () => {
        controller.abort()
        return { size: 512 * 1024 }
      })
    const { shareFile, deleteFile } = nativeShare({ writeFileChunk })
    await downloadBlob(new Blob([new Uint8Array(512 * 1024 + 2)]), 'poster.png', controller.signal)
    expect(writeFileChunk).toHaveBeenCalledOnce()
    expect(shareFile).not.toHaveBeenCalled()
    expect(deleteFile).toHaveBeenCalledOnce()
  })

  it('does not offer a partial set if staging fails', async () => {
    const writeFile = vi
      .fn<NativeLocalStoragePlugin['writeFile']>()
      .mockResolvedValueOnce({ size: 1 })
      .mockRejectedValueOnce(new Error('full'))
    const { shareFile, deleteFile } = nativeShare({ writeFile })
    await expect(downloadImages(images)).rejects.toThrow('full')
    expect(shareFile).not.toHaveBeenCalled()
    expect(deleteFile).toHaveBeenCalledTimes(2)
  })
})

describe('downloadBlob', () => {
  it('preserves a native cancellation and a successful handoff as distinct receipts', async () => {
    const { shareFile } = nativeShare()
    const file = createNativeFileBlob('exports/film.mp4')
    shareFile.mockResolvedValueOnce({ shared: false })
    await expect(downloadBlob(file, 'film.mp4')).resolves.toEqual({ shared: false })
    await expect(downloadBlob(file, 'film.mp4')).resolves.toEqual({ shared: true })
  })

  it('reads native file handles before a browser download and rejects missing files', async () => {
    vi.useFakeTimers()
    const readFile = vi
      .fn<NativeLocalStoragePlugin['readFile']>()
      .mockResolvedValueOnce({ exists: true, dataBase64: 'AAH/' })
      .mockResolvedValueOnce({ exists: false, dataBase64: null })
    vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: { readFile } } })
    const createObjectURL = vi.fn<typeof URL.createObjectURL>().mockReturnValue('blob:film')
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn<typeof URL.revokeObjectURL>() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const handle = createNativeFileBlob('exports/film.mp4', 'video/mp4')
    await downloadBlob(handle, 'film.mp4')
    const blob = createObjectURL.mock.calls[0]![0] as Blob
    expect(blob).toMatchObject({ type: 'video/mp4', size: 3 })
    vi.useRealTimers()
    expect(await readBlobBytes(blob)).toEqual(new Uint8Array([0, 1, 255]))
    expect(readFile).toHaveBeenCalledExactlyOnceWith({ path: 'exports/film.mp4' })
    await expect(downloadBlob(handle, 'film.mp4')).rejects.toThrow(
      'Native export file not found: exports/film.mp4',
    )
    expect(createObjectURL).toHaveBeenCalledOnce()
  })

  it('clicks an attached link, removes it and keeps the browser URL alive for 60 seconds', async () => {
    vi.useFakeTimers()
    const blob = new Blob(['archive'])
    const createObjectURL = vi.fn<typeof URL.createObjectURL>().mockReturnValue('blob:archive')
    const revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    vi.stubGlobal('Capacitor', { Plugins: { LocalStorage: {} } })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.isConnected).toBe(true)
      expect(this.download).toBe('archive.zip')
      expect(this.href).toBe('blob:archive')
      expect(this.rel).toBe('noopener')
    })
    await downloadBlob(blob, 'archive.zip')
    expect(createObjectURL).toHaveBeenCalledWith(blob)
    expect(click).toHaveBeenCalledOnce()
    expect(document.querySelector('a[download]')).toBeNull()
    vi.advanceTimersByTime(59_999)
    expect(revokeObjectURL).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:archive')
  })

  it('shares a native file by its normalized path without reading or copying it', async () => {
    const writeFileChunk = vi.fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
    const { shareFile, deleteFile } = nativeShare({ writeFileChunk })
    const blob = createNativeFileBlob('/exports\\film.mp4', 'video/mp4')
    expect(blob.size).toBe(0)
    expect(getNativeFileBlobPath(blob)).toBe('exports/film.mp4')
    expect(getNativeFileBlobPath(new Blob())).toBeUndefined()
    expect(() => createNativeFileBlob('../unsafe')).toThrow('Invalid sandbox path')
    await downloadBlob(blob, 'a/b\\.. .video:\0<>|?*"\t.mp4')
    expect(shareFile).toHaveBeenCalledExactlyOnceWith({
      path: 'exports/film.mp4',
      filename: 'video_________.mp4',
      mimeType: 'video/mp4',
    })
    expect(writeFileChunk).not.toHaveBeenCalled()
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it('slices a normal blob and shares only after the final append, leaving the file available', async () => {
    const size = 512 * 1024
    const data = new Uint8Array(size + 2).fill(33)
    data.set([1, 2], size)
    const blob = new Blob([data], { type: 'application/zip' })
    const slice = vi.spyOn(blob, 'slice')
    const writeFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
      .mockResolvedValueOnce({ size })
      .mockResolvedValueOnce({ size: data.length })
    const { shareFile, deleteFile } = nativeShare({ writeFileChunk })
    await downloadBlob(blob, '../foo/archive.zip')
    expect(slice.mock.calls).toEqual([
      [0, size],
      [size, 2 * size],
    ])
    expect(writeFileChunk).toHaveBeenCalledTimes(2)
    const first = writeFileChunk.mock.calls[0]![0]
    expect(first).toMatchObject({ path: 'exports/archive.zip', append: false })
    expect(Buffer.compare(base64ToUint8(first.dataBase64), data.subarray(0, size))).toBe(0)
    expect(writeFileChunk).toHaveBeenLastCalledWith({
      path: 'exports/archive.zip',
      dataBase64: 'AQI=',
      append: true,
    })
    expect(shareFile).toHaveBeenCalledExactlyOnceWith({
      path: 'exports/archive.zip',
      filename: 'archive.zip',
      mimeType: 'application/zip',
    })
    expect(shareFile.mock.invocationCallOrder[0]).toBeGreaterThan(
      writeFileChunk.mock.invocationCallOrder[1]!,
    )
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it('truncates empty exports, uses a fallback basename, and propagates staging failures', async () => {
    const writeFileChunk = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFileChunk']>>()
      .mockResolvedValueOnce({ size: 0 })
      .mockRejectedValueOnce(new Error('full'))
    const { shareFile } = nativeShare({ writeFileChunk })
    await downloadBlob(new Blob(), '../.. ')
    expect(writeFileChunk).toHaveBeenCalledExactlyOnceWith({
      path: 'exports/export.bin',
      dataBase64: '',
      append: false,
    })
    await expect(downloadBlob(new Blob(['x']), 'file')).rejects.toThrow('full')
    expect(shareFile).toHaveBeenCalledExactlyOnceWith({
      path: 'exports/export.bin',
      filename: 'export.bin',
      mimeType: undefined,
    })
  })

  it('uses a whole-file write when only sharing is available and falls back to FileReader', async () => {
    const writeFile = vi
      .fn<NonNullable<NativeLocalStoragePlugin['writeFile']>>()
      .mockResolvedValue({ size: 1 })
    const { shareFile } = nativeShare({ writeFile })
    const blob = new Blob(['x'])
    Object.defineProperty(blob, 'arrayBuffer', { value: undefined })
    await downloadBlob(blob, 'x')
    expect(writeFile).toHaveBeenCalledExactlyOnceWith({ path: 'exports/x', dataBase64: 'eA==' })
    expect(shareFile).toHaveBeenCalledOnce()
  })
})
