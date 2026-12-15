import { afterEach, describe, expect, it, vi } from 'vitest'

import { createNativeFileBlob, downloadBlob, getNativeFileBlobPath } from '@/lib/download'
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

describe('downloadBlob', () => {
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
