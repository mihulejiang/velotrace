import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isChunkLoadError, reloadForStaleChunk } from '@/lib/staleChunkReload'

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: http://localhost/assets/SummaryView-abc.js',
    'error loading dynamically imported module: http://localhost/assets/SummaryView-abc.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/SummaryView-abc.css',
  ])('recognises %s', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true)
  })

  it('ignores other errors', () => {
    expect(isChunkLoadError(new Error('Request failed with status 500'))).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
  })
})

describe('reloadForStaleChunk', () => {
  const assign = vi.fn<(href: string) => void>()
  const reload = vi.fn<() => void>()

  /** Points `window.location` at `href` with spied navigation methods. */
  function stubLocation(href: string): void {
    vi.stubGlobal('location', { href, assign, reload })
  }

  beforeEach(() => {
    sessionStorage.clear()
    stubLocation('http://localhost/')
  })

  afterEach(() => {
    assign.mockReset()
    reload.mockReset()
    vi.unstubAllGlobals()
  })

  it('forces a reload when only the hash differs, as in the hash-routed demo', () => {
    stubLocation('http://localhost/demo/#/')
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
    expect(reloadForStaleChunk('#/summary', 1_000)).toBe(true)
    expect(replaceState).toHaveBeenCalledWith(window.history.state, '', '#/summary')
    expect(reload).toHaveBeenCalledOnce()
    replaceState.mockRestore()
    expect(assign).not.toHaveBeenCalled()
  })

  it('loads the target address as a full page', () => {
    expect(reloadForStaleChunk('/summary', 1_000)).toBe(true)
    expect(assign).toHaveBeenCalledWith('/summary')
  })

  it('does not reload the same address twice in a row, so a broken build cannot loop', () => {
    reloadForStaleChunk('/summary', 1_000)
    expect(reloadForStaleChunk('/summary', 5_000)).toBe(false)
    expect(assign).toHaveBeenCalledTimes(1)
  })

  it('reloads again once the guard window has passed or for another address', () => {
    reloadForStaleChunk('/summary', 1_000)
    expect(reloadForStaleChunk('/training', 2_000)).toBe(true)
    expect(reloadForStaleChunk('/training', 20_000)).toBe(true)
    expect(assign).toHaveBeenCalledTimes(3)
  })
})
