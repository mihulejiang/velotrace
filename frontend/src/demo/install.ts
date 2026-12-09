/**
 * Online demo mode (build with `VITE_DEMO=true`).
 *
 * The demo is a static site: every API call is answered from responses recorded
 * against a local instance seeded with synthetic rides (`demo/fixtures/`).
 * Reads replay the recording, writes are refused, and the clock is pinned to the
 * recording day so date-keyed queries ("this week", "last 30 days") still match.
 */

/**
 * The day the fixtures were recorded; the demo's "now" starts here and then ticks normally.
 * Noon UTC keeps it the same calendar day for visitors in almost every time zone.
 */
const DEMO_NOW = Date.parse('2026-12-04T12:00:00Z')

const API_MARKER = '/api/v1/'

interface FixtureEntry {
  f: string
  s: number
  ct: string
  etag?: string | null
}

type Manifest = Record<string, FixtureEntry>

const DEMO_READ_ONLY_DETAIL = '演示模式只读：下载桌面版或用 Docker 部署后即可导入和编辑自己的数据。'

/** Shifts `Date` so the app believes it is the recording day, keeping real elapsed time. */
function pinClock(): void {
  const RealDate = Date
  const offset = DEMO_NOW - RealDate.now()
  class DemoDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) {
        super(RealDate.now() + offset)
      } else {
        // @ts-expect-error -- forwards the original Date constructor overloads.
        super(...args)
      }
    }

    static override now(): number {
      return RealDate.now() + offset
    }
  }
  window.Date = DemoDate as DateConstructor
}

/** A WebSocket that never connects, so the realtime channel stays idle without retry loops. */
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

function problem(status: number, detail: string): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title: detail, status, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })
}

const BADGE_TEXT = '在线演示 · 合成示例数据 · 返回介绍页'

/**
 * A small fixed badge telling visitors this is the demo, with a way back to the introduction page.
 *
 * @returns A function that flashes a notice in the badge for a few seconds.
 */
function showBadge(): (notice: string) => void {
  const badge = document.createElement('a')
  badge.href = import.meta.env.BASE_URL.replace(/demo\/$/, '')
  badge.textContent = BADGE_TEXT
  badge.className =
    'fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] left-3 z-[1000] lg:bottom-3 rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs text-muted-foreground shadow-md backdrop-blur hover:text-foreground'
  // Inside the iOS app shell there is no introduction page to return to and the
  // badge would sit over map controls: it only appears to flash a notice.
  const isNativeShell = 'Capacitor' in window
  badge.hidden = isNativeShell
  document.body.appendChild(badge)
  let timer: number | undefined
  return (notice) => {
    badge.textContent = notice
    badge.hidden = false
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      badge.textContent = BADGE_TEXT
      badge.hidden = isNativeShell
    }, 5000)
  }
}

/**
 * Installs the demo network layer. Must run before any module issues a request.
 */
export async function installDemo(): Promise<void> {
  pinClock()
  const flash = showBadge()
  window.WebSocket = IdleWebSocket as unknown as typeof WebSocket

  const base = `${import.meta.env.BASE_URL}demo-data/`
  const realFetch = window.fetch.bind(window)
  const manifest: Manifest = await realFetch(`${base}manifest.json`).then((r) => r.json())

  // Requests are recorded per path+query; the path alone finds a stand-in for a query never recorded.
  const byPath = new Map<string, FixtureEntry>()
  for (const [key, entry] of Object.entries(manifest)) {
    if (!key.startsWith('GET ') || entry.s >= 400) continue
    const path = key.slice(4).split('?')[0]!
    if (!byPath.has(path)) byPath.set(path, entry)
  }

  async function serve(entry: FixtureEntry): Promise<Response> {
    const body = await realFetch(`${base}${entry.f}.json`).then((r) => r.arrayBuffer())
    const headers: Record<string, string> = { 'Content-Type': entry.ct || 'application/json' }
    if (entry.etag) headers.ETag = entry.etag
    return new Response(entry.s === 204 ? null : body, { status: entry.s, headers })
  }

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input)
    const at = url.indexOf(API_MARKER)
    if (at < 0) return realFetch(input, init)

    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const pathAndQuery = url.slice(at)
    const path = pathAndQuery.split('?')[0]!

    if (
      method === 'POST' &&
      (path === '/api/v1/auth/local-sign-in' || path === '/api/v1/auth/refresh')
    ) {
      const entry = manifest['POST /api/v1/auth/local-sign-in']
      return entry ? serve(entry) : problem(503, 'demo sign-in unavailable')
    }
    if (method === 'POST' && path === '/api/v1/ws/ticket') {
      const entry = manifest['POST /api/v1/ws/ticket']
      return entry ? serve(entry) : problem(503, 'demo realtime unavailable')
    }
    if (method === 'POST' && path === '/api/v1/auth/logout')
      return new Response(null, { status: 204 })
    if (method !== 'GET' && method !== 'HEAD') {
      flash(DEMO_READ_ONLY_DETAIL)
      return problem(403, DEMO_READ_ONLY_DETAIL)
    }

    const exact = manifest[`GET ${pathAndQuery}`]
    if (exact) return serve(exact)
    const standIn = byPath.get(path)
    console.info(`[demo] ${standIn ? 'stand-in' : 'missing'}: GET ${pathAndQuery}`)
    return standIn ? serve(standIn) : problem(404, '演示数据中没有这一项')
  }
}
