import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LocalDatabase } from '@/local/db/database'
import { MemoryLocalSqlDriver } from '@/local/db/driver'
import {
  type LocalEngineContext,
  resolveLocalMediaUrl,
  revokeLocalMediaUrl,
  withLocalWrite,
} from '@/local/handlers/httpHelpers'

const path = 'media/avatar.jpg'

function mediaContext(): LocalEngineContext {
  const db = new LocalDatabase(new MemoryLocalSqlDriver())
  return { db, jobs: new Map(), mediaUrls: new Map() }
}

describe('resolveLocalMediaUrl', () => {
  const createObjectURL = vi.fn<typeof URL.createObjectURL>()
  const revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>()

  beforeEach(() => {
    let id = 0
    createObjectURL.mockClear().mockImplementation(() => 'blob:' + ++id)
    revokeObjectURL.mockClear()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shares one read and object URL until the cached URL is revoked', async () => {
    const ctx = mediaContext()
    await ctx.db.driver.writeFile(path, new Uint8Array([42]))
    const read = vi.spyOn(ctx.db, 'readMediaFile')
    const resolve = () => resolveLocalMediaUrl(ctx, path, 'image/jpeg')

    expect(await Promise.all([resolve(), resolve(), resolve()])).toEqual([
      'blob:1',
      'blob:1',
      'blob:1',
    ])
    expect(await resolve()).toBe('blob:1')
    expect(read).toHaveBeenCalledExactlyOnceWith(path)
    expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'image/jpeg', size: 1 }),
    )
    revokeLocalMediaUrl(ctx, path)
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:1')
    expect(await resolve()).toBe('blob:2')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('isolates engines and paths, and clears pending entries after misses and errors', async () => {
    const ctx = mediaContext()
    const other = mediaContext()
    const read = vi.spyOn(ctx.db, 'readMediaFile').mockRejectedValueOnce(new Error('read failed'))
    const resolve = () => resolveLocalMediaUrl(ctx, path, 'image/jpeg')
    const results = await Promise.allSettled([resolve(), resolve()])
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    expect(read).toHaveBeenCalledOnce()
    expect(await resolve()).toBe('')

    await ctx.db.driver.writeFile(path, new Uint8Array([1]))
    await other.db.driver.writeFile(path, new Uint8Array([2]))
    await ctx.db.driver.writeFile('media/ride.jpg', new Uint8Array([3]))
    const urls = await Promise.all([
      resolve(),
      resolveLocalMediaUrl(other, path, 'image/jpeg'),
      resolveLocalMediaUrl(ctx, 'media/ride.jpg', 'image/jpeg'),
    ])
    expect(new Set(urls).size).toBe(3)
    expect(urls).not.toContain('')
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('shares pending reads between a write and a GET using the same media cache', async () => {
    const ctx = mediaContext()
    await ctx.db.driver.writeFile(path, new Uint8Array([1]))
    const read = vi.spyOn(ctx.db, 'readMediaFile')
    const [written, fetched] = await withLocalWrite(ctx, (locked) =>
      Promise.all([
        resolveLocalMediaUrl(locked, path, 'image/jpeg'),
        resolveLocalMediaUrl(ctx, path, 'image/jpeg'),
      ]),
    )
    expect(fetched).toBe(written)
    expect(read).toHaveBeenCalledOnce()
  })
})
