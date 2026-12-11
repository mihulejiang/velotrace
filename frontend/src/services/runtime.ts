import { computed, onMounted, onUnmounted, ref, type ComputedRef, type Ref } from 'vue'

import { API_PATH } from '@/constants/api'

/**
 * Removes a trailing slash from a URL-like value.
 *
 * @param value - URL-like string to normalize.
 * @returns The value without trailing slashes.
 */
function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}

function normalizeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return /^https?:\/\/[^\s"'<>]+$/i.test(trimmed) ? trimTrailingSlash(trimmed) : null
}

/**
 * Returns the runtime backend host configured by `/env.js`.
 *
 * @returns The configured backend host, or `null` when not set.
 */
export function getRuntimeBackendHost(): string | null {
  // Local mobile mode (`VITE_LOCAL_MOBILE=true`) answers all `/api/v1/*` requests on-device
  // via the same-origin fetch interceptor and must ignore any default `VELOTRACE_HOST` in `env.js`.
  if (isLocalMobileMode()) return null
  const host = window.env?.VELOTRACE_HOST?.trim()
  return host ? trimTrailingSlash(host) : null
}

/**
 * Tells whether the page is served by the desktop app, which signs its only account in by itself and
 * so shows no sign-in, sign-out or account management.
 *
 * @returns `true` in the desktop app.
 */
export function isDesktopApp(): boolean {
  return window.env?.DESKTOP === '1'
}

/**
 * Tells whether the app is built in local mobile mode (`VITE_LOCAL_MOBILE=true`), where every
 * `/api/v1/*` request is served on-device by the local SQLite + TypeScript engine.
 *
 * @returns `true` in local mobile mode.
 */
export function isLocalMobileMode(): boolean {
  return import.meta.env.VITE_LOCAL_MOBILE === 'true'
}

/**
 * Tells whether the app runs as a single-user local application (desktop or local mobile),
 * sharing auto local sign-in and hiding multi-user/account management screens.
 *
 * @returns `true` in desktop or local mobile mode.
 */
export function isLocalApp(): boolean {
  return isDesktopApp() || isLocalMobileMode()
}

/**
 * Tells whether this is the online demo (built with `VITE_DEMO=true`), which answers every request
 * from recorded data, with no account or deployment behind it.
 *
 * @returns `true` in the online demo.
 */
export function isOnlineDemo(): boolean {
  return import.meta.env.VITE_DEMO === 'true'
}

/**
 * Tells whether the user signed in and so can sign out: neither a local app nor the online demo
 * has a sign-in.
 *
 * @returns `true` for a server-hosted web app.
 */
export function hasSignIn(): boolean {
  return !isLocalApp() && !isOnlineDemo()
}

/**
 * Returns the VeloCut (vlog editor) origin, from `/env.js` first, then the build.
 *
 * @returns The origin without a trailing slash, or `null` when unset or not an http(s) URL.
 */
export function getVelocutUrl(): string | null {
  return normalizeHttpUrl(window.env?.VELOCUT_URL || import.meta.env.VITE_VELOCUT_URL || '')
}

/**
 * Reactive VeloCut origin updated by `refreshDesktopStatus()` in desktop mode so
 * launching VeloCut after VeloTrace exposes bridge actions without a page reload.
 */
const reactiveVelocutUrl = ref<string | null>(null)
const reactiveVelocutInstalled = ref(false)
const reactiveVeloRealmInstalled = ref(false)
let statusProbeInFlight: Promise<string | null> | null = null

/**
 * Builds the in-app VeloCut path (without origin) that starts a vlog episode from one activity.
 *
 * @param activityId - The activity to edit a vlog from.
 * @returns Path starting with `/`.
 */
export function buildVelocutActivityAppPath(activityId: string): string {
  return `/?velotrace_activity=${encodeURIComponent(activityId)}`
}

/**
 * Builds the VeloCut link that starts a vlog episode from one activity using an
 * explicit base URL.
 */
export function buildVelocutActivityUrl(base: string | null, activityId: string): string | null {
  const normalized = normalizeHttpUrl(base)
  return normalized ? `${normalized}${buildVelocutActivityAppPath(activityId)}` : null
}

/**
 * Checks via the Electron preload bridge whether VeloCut is installed locally on this desktop
 * machine so cold-start launch actions can remain available while VeloCut is not running.
 *
 * @returns `true` only in desktop mode when the preload bridge confirms VeloCut is installed.
 */
export async function hasDesktopVelocutInstalled(): Promise<boolean> {
  if (!isDesktopApp()) {
    reactiveVelocutInstalled.value = false
    return false
  }
  const bridge = window.velotraceDesktop
  if (!bridge || typeof bridge.hasVeloCutInstalled !== 'function') {
    reactiveVelocutInstalled.value = false
    return false
  }
  try {
    const installed = (await bridge.hasVeloCutInstalled()) === true
    reactiveVelocutInstalled.value = installed
    return installed
  } catch {
    reactiveVelocutInstalled.value = false
    return false
  }
}

/**
 * Asks the desktop shell to launch or focus VeloCut at an in-app path (cold-start wakeup).
 *
 * @param peerPath - In-app VeloCut path starting with `/` (defaults to `/`).
 * @returns `true` when the desktop shell accepted the launch request.
 */
export async function openDesktopVelocut(peerPath = '/'): Promise<boolean> {
  if (!isDesktopApp()) return false
  const bridge = window.velotraceDesktop
  if (!bridge || typeof bridge.openVeloCut !== 'function') return false
  try {
    return (await bridge.openVeloCut(peerPath)) === true
  } catch {
    return false
  }
}

/**
 * Reactive flag reporting whether VeloCut is installed locally in desktop mode.
 * Always `false` outside the desktop app so web/server deployments keep existing behavior.
 */
export function useVelocutInstalled(): Ref<boolean> {
  function onWindowFocus() {
    void hasDesktopVelocutInstalled()
  }

  onMounted(() => {
    if (!isDesktopApp()) {
      reactiveVelocutInstalled.value = false
      return
    }
    void hasDesktopVelocutInstalled()
    window.addEventListener('focus', onWindowFocus)
  })

  onUnmounted(() => {
    window.removeEventListener('focus', onWindowFocus)
  })

  return reactiveVelocutInstalled
}

/**
 * Checks via the Electron preload bridge whether VeloRealm is installed locally on this desktop
 * machine so indoor-replay and source links can launch it directly.
 *
 * @returns `true` only in desktop mode when the preload bridge confirms VeloRealm is installed.
 */
export async function hasDesktopVeloRealmInstalled(): Promise<boolean> {
  if (!isDesktopApp()) {
    reactiveVeloRealmInstalled.value = false
    return false
  }
  const bridge = window.velotraceDesktop
  if (!bridge || typeof bridge.hasVeloRealmInstalled !== 'function') {
    reactiveVeloRealmInstalled.value = false
    return false
  }
  try {
    const installed = (await bridge.hasVeloRealmInstalled()) === true
    reactiveVeloRealmInstalled.value = installed
    return installed
  } catch {
    reactiveVeloRealmInstalled.value = false
    return false
  }
}

/**
 * Asks the desktop shell to launch or focus VeloRealm, optionally opening one activity for indoor replay.
 *
 * @param activityId - Optional VeloTrace activity id to replay indoors in VeloRealm.
 * @returns `true` when the desktop shell accepted the launch request.
 */
export async function openDesktopVeloRealm(activityId?: string): Promise<boolean> {
  if (!isDesktopApp()) return false
  const bridge = window.velotraceDesktop
  if (!bridge || typeof bridge.openVeloRealm !== 'function') return false
  try {
    return (await bridge.openVeloRealm(activityId)) === true
  } catch {
    return false
  }
}

/**
 * Reactive flag reporting whether VeloRealm is installed locally in desktop mode.
 * Always `false` outside the desktop app so web/server deployments keep existing behavior.
 */
export function useVeloRealmInstalled(): Ref<boolean> {
  function onWindowFocus() {
    void hasDesktopVeloRealmInstalled()
  }

  onMounted(() => {
    if (!isDesktopApp()) {
      reactiveVeloRealmInstalled.value = false
      return
    }
    void hasDesktopVeloRealmInstalled()
    window.addEventListener('focus', onWindowFocus)
  })

  onUnmounted(() => {
    window.removeEventListener('focus', onWindowFocus)
  })

  return reactiveVeloRealmInstalled
}

/**
 * Ensures VeloCut is reachable in desktop mode: if it is not yet running, asks the desktop shell
 * to cold-start it and polls `/desktop/status` until its HTTP bridge comes online or times out.
 *
 * @param peerPath - In-app path to open if VeloCut must be launched.
 * @param timeoutMs - Maximum milliseconds to wait for VeloCut to register its bridge URL.
 * @param pollIntervalMs - Delay between status probes.
 * @returns The live VeloCut base URL, or `null` if VeloCut could not be launched in time.
 */
export async function wakeVelocutAndWait(
  peerPath = '/',
  timeoutMs = 15_000,
  pollIntervalMs = 500,
): Promise<string | null> {
  const existing = getVelocutUrl() ?? (await refreshDesktopStatus())
  if (existing) return existing

  const launched = await openDesktopVelocut(peerPath)
  if (!launched) return null

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, pollIntervalMs)
    })
    const url = await refreshDesktopStatus()
    if (url) return url
  }
  return null
}

/**
 * Builds the VeloCut link that starts a vlog episode from one activity.
 *
 * @param activityId - The activity to edit a vlog from.
 * @returns The link, or `null` when VeloCut is not configured.
 */
export function getVelocutActivityUrl(activityId: string): string | null {
  return buildVelocutActivityUrl(getVelocutUrl(), activityId)
}

/**
 * Probes `/api/v1/desktop/status` in desktop mode and updates the live VeloCut URL
 * from the desktop instance registry. Concurrent callers share one in-flight probe.
 */
export async function refreshDesktopStatus(): Promise<string | null> {
  if (!isDesktopApp()) {
    const current = getVelocutUrl()
    reactiveVelocutUrl.value = current
    return current
  }
  if (statusProbeInFlight) return statusProbeInFlight

  statusProbeInFlight = (async () => {
    try {
      const response = await fetch(`${getApiBaseUrl()}/desktop/status?include_peer=1`, {
        cache: 'no-store',
        credentials: 'same-origin',
      })
      if (!response.ok) return getVelocutUrl()
      const data = (await response.json()) as { velocut_url?: unknown }
      const discovered = normalizeHttpUrl(data.velocut_url)
      window.env = { ...window.env, VELOCUT_URL: discovered ?? '' }
      reactiveVelocutUrl.value = discovered
      return discovered
    } catch {
      return getVelocutUrl()
    } finally {
      statusProbeInFlight = null
    }
  })()

  return statusProbeInFlight
}

/**
 * Reactive VeloCut URL that stays up to date in desktop mode by probing
 * `/api/v1/desktop/status` on mount and whenever the window regains focus.
 */
export function useVelocutUrl(): ComputedRef<string | null> {
  reactiveVelocutUrl.value = getVelocutUrl()

  function onWindowFocus() {
    void refreshDesktopStatus()
  }

  onMounted(() => {
    if (!isDesktopApp()) return
    void refreshDesktopStatus()
    window.addEventListener('focus', onWindowFocus)
  })

  onUnmounted(() => {
    window.removeEventListener('focus', onWindowFocus)
  })

  return computed(() => reactiveVelocutUrl.value ?? getVelocutUrl())
}

/**
 * Resolves the API base URL using runtime config first, then build-time fallback.
 *
 * @returns API base URL without a trailing slash.
 */
export function getApiBaseUrl(): string {
  const runtimeHost = getRuntimeBackendHost()
  if (runtimeHost) {
    return `${runtimeHost}${API_PATH}`
  }

  const buildTimeUrl = import.meta.env.VITE_API_URL?.trim()
  return trimTrailingSlash(buildTimeUrl || API_PATH)
}

/**
 * Resolves a backend-served asset URL.
 *
 * Values that are already absolute (a presigned object-storage URL) are
 * returned untouched — prefixing them with the backend host would corrupt them.
 * Same-origin paths are resolved against the runtime host when one is set.
 *
 * @param path - Asset path relative to the backend host, or an absolute URL.
 * @returns Absolute URL when runtime host exists, otherwise same-origin path.
 */
export function getBackendAssetUrl(path: string): string {
  if (/^(?:https?:|blob:|data:)/i.test(path)) {
    return path
  }
  const normalizedPath = path.replace(/^\/+/, '')
  const runtimeHost = getRuntimeBackendHost()
  return runtimeHost ? `${runtimeHost}/${normalizedPath}` : `/${normalizedPath}`
}

/**
 * Resolves the realtime WebSocket URL, deriving the `ws`/`wss` scheme from the
 * API base URL so the backend `/api/v1` prefix is always included.
 *
 * @param path - WebSocket path appended to the API base (defaults to `/ws`).
 * @returns Absolute `ws(s)` URL without query parameters.
 */
export function getWebSocketUrl(path = '/ws'): string {
  const normalizedPath = `/${path.replace(/^\/+/, '')}`
  const apiBase = getApiBaseUrl()
  // getApiBaseUrl() may be absolute (runtime host / VITE_API_URL) or a relative
  // same-origin path (e.g. "/api/v1"); normalize to an absolute origin+path.
  const absoluteBase = /^https?:\/\//i.test(apiBase)
    ? apiBase
    : `${trimTrailingSlash(window.location.origin)}${apiBase}`
  // http -> ws, https -> wss.
  const wsBase = absoluteBase.replace(/^http/i, 'ws')
  return `${wsBase}${normalizedPath}`
}
