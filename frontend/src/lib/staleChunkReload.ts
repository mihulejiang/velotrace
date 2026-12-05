/**
 * Recovery from code chunks that no longer exist on the server.
 *
 * Every build names its chunks by content hash and removes the previous ones, so a page opened
 * before a rebuild or redeploy asks for files that are gone the first time it lazily loads a
 * view. The router then aborts the navigation and the click appears to do nothing. Loading the
 * target address as a full page fetches the current build instead.
 */

/** Session-storage key holding the address and time of the last recovery reload. */
const RELOAD_MARKER_KEY = 'velotrace:stale-chunk-reload'

/** A second failure for the same address within this window is not retried, so a broken build cannot loop. */
const RELOAD_GUARD_MS = 10_000

/** Messages browsers give a failed dynamic import or a failed Vite preload (Chromium, Firefox, Safari, Vite). */
const CHUNK_LOAD_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
]

/**
 * Tells whether an error is a failed load of a code chunk.
 *
 * @param error - The error a navigation or preload failed with.
 * @returns `true` when the message matches a known chunk-load failure.
 */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(message))
}

/**
 * Loads `href` as a full page unless the same address was just reloaded for the same reason.
 *
 * @param href - The address to load.
 * @param now - Current time in milliseconds; injectable for tests.
 * @returns `true` when the reload was started, `false` when the loop guard held it back.
 */
export function reloadForStaleChunk(href: string, now: number = Date.now()): boolean {
  try {
    const raw = sessionStorage.getItem(RELOAD_MARKER_KEY)
    if (raw) {
      const last = JSON.parse(raw) as { href?: string; at?: number }
      if (last.href === href && typeof last.at === 'number' && now - last.at < RELOAD_GUARD_MS) {
        return false
      }
    }
    sessionStorage.setItem(RELOAD_MARKER_KEY, JSON.stringify({ href, at: now }))
  } catch {
    // Storage unavailable (private mode, quota): reload anyway; a loop would need storage to fail every time.
  }
  const target = new URL(href, window.location.href)
  const current = new URL(window.location.href)
  target.hash = current.hash = ''
  if (target.href === current.href) {
    // Only the hash differs (the demo's hash routing): assigning it would be an in-page jump that the router
    // answers and reverts, cancelling the reload. Rewrite the address without notifying the router, then reload.
    window.history.replaceState(window.history.state, '', href)
    window.location.reload()
  } else {
    window.location.assign(href)
  }
  return true
}
