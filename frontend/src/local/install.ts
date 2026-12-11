/**
 * Local mobile runtime installer (`VITE_LOCAL_MOBILE=true`).
 *
 * Initializes the on-device SQLite database and intercepts `/api/v1/*` `fetch` calls
 * before the Vue app boots, serving full read/write functionality completely offline.
 */

import { LocalDatabase } from './db/database'
import { createDefaultLocalDriver, type LocalSqlDriver } from './db/driver'
import { buildLocalRequest } from './handlers/httpHelpers'
import { LocalApiEngine } from './router'

const API_MARKER = '/api/v1/'

/**
 * Resolves a fetch URL if and only if it targets the current app's own `/api/v1/*` routes.
 *
 * Uses `protocol` + `host` comparison rather than `URL.origin` so non-special native WebView
 * schemes like iOS Capacitor's `capacitor://localhost` (whose WHATWG URL origin is opaque `"null"`)
 * match reliably while external origins (`https://api.example.com/api/v1/...`, `//evil.com/...`)
 * still pass through untouched.
 */
export function resolveSameOriginLocalApiUrl(
  rawUrl: string,
  currentLocation: Pick<Location, 'protocol' | 'host' | 'href'> = window.location,
): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  const fallbackBase =
    currentLocation.protocol && currentLocation.host
      ? `${currentLocation.protocol}//${currentLocation.host}/`
      : 'http://local.velotrace/'
  const base =
    currentLocation.href && currentLocation.href !== 'about:blank'
      ? currentLocation.href
      : fallbackBase
  try {
    const parsed = new URL(trimmed, base)
    if (parsed.protocol !== currentLocation.protocol || parsed.host !== currentLocation.host) {
      return null
    }
    if (!parsed.pathname.startsWith(API_MARKER)) {
      return null
    }
    return `http://local.velotrace${parsed.pathname}${parsed.search}`
  } catch {
    return null
  }
}

/** WebSocket stub so offline mobile mode does not spin reconnect loops against localhost. */
class IdleWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly readyState = 0
  onopen: ((event: Event) => void) | null = null
  onclose: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  constructor(readonly url: string) {
    super()
  }
  send(): void {}
  close(): void {}
}

let activeEngine: LocalApiEngine | null = null
let restoreFetch: (() => void) | null = null
let nativeFetchImpl: typeof fetch | null = null

/** Returns the active local engine instance after {@link installLocalMobile} has run. */
export function getLocalEngine(): LocalApiEngine | null {
  return activeEngine
}

/**
 * Returns the unintercepted native `fetch` function so local mobile callers (such as
 * `Capacitor.convertFileSrc(nativePath)`) bypass the `/api/v1/*` SQLite router safely.
 */
export function getNativeFetch(): typeof fetch {
  return nativeFetchImpl ?? globalThis.fetch.bind(globalThis)
}

/**
 * Boots the on-device SQLite engine and installs the `/api/v1/*` fetch interceptor.
 *
 * @param options - Optional custom SQL driver (e.g. Node SQLite in tests).
 */
export async function installLocalMobile(
  options: { driver?: LocalSqlDriver; dbName?: string } = {},
): Promise<LocalApiEngine> {
  if (restoreFetch) {
    restoreFetch()
    restoreFetch = null
  }

  const driver = options.driver ?? createDefaultLocalDriver()
  const db = new LocalDatabase(driver)
  await db.init(options.dbName)
  const engine = new LocalApiEngine(db)
  activeEngine = engine

  const realFetch = window.fetch.bind(window)
  nativeFetchImpl = realFetch
  const realWebSocket = window.WebSocket
  window.WebSocket = IdleWebSocket as unknown as typeof WebSocket

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = input instanceof Request ? input.url : String(input)
    const localUrl = resolveSameOriginLocalApiUrl(rawUrl)
    if (!localUrl) {
      return realFetch(input, init)
    }
    const req = buildLocalRequest(input instanceof Request ? input : localUrl, init)
    return engine.handleRequest(req)
  }

  restoreFetch = () => {
    window.fetch = realFetch
    window.WebSocket = realWebSocket
    nativeFetchImpl = null
  }

  return engine
}

/** Uninstalls the fetch interceptor (used in unit test teardown). */
export function uninstallLocalMobile(): void {
  if (restoreFetch) {
    restoreFetch()
    restoreFetch = null
  }
  activeEngine = null
}
