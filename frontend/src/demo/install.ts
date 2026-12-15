/**
 * Online demo mode (build with `VITE_DEMO=true`).
 *
 * The demo is a static site: every API call is answered from responses recorded
 * against a local instance seeded with synthetic rides (`demo/fixtures/`).
 * Reads replay the recording, writes are refused, and the clock is pinned to the
 * recording day so date-keyed queries ("this week", "last 30 days") still match.
 */

import { watch } from 'vue'

import i18n from '@/i18n'

import { createDemoQueries } from './queries'

/** Recording day at noon UTC, so the clock starts on the same day in most timezones. */
const DEMO_NOW = Date.parse('2026-12-04T12:00:00Z')
const API_MARKER = '/api/v1/'

interface FixtureEntry {
  f: string
  s: number
  ct: string
  etag?: string | null
}

type Manifest = Record<string, FixtureEntry>

/** Visitor-facing demo texts, Chinese for a Chinese interface and English otherwise. */
const TEXTS = {
  zh: {
    badge: '在线演示 · 合成示例数据 · 返回介绍页',
    readOnly: '演示模式只读：下载桌面版或用 Docker 部署后即可导入和编辑自己的数据。',
    missing: '演示数据中没有这一项',
  },
  en: {
    badge: 'Online demo · synthetic sample data · back to the introduction',
    readOnly:
      'The demo is read-only: install the desktop app or deploy with Docker to import and edit your own rides.',
    missing: 'This item is not part of the demo data',
  },
}

/**
 * English stand-ins for the Chinese names recorded in the fixtures (rides, gear, the rider and city),
 * so a visitor using another interface language does not meet Chinese data.
 */
const ENGLISH_NAMES: Record<string, string> = {
  '门头沟 109 国道王平': 'Mentougou G109 to Wangping',
  '香山—八大处爬坡环线': 'Xiangshan–Badachu Climbing Loop',
  奥森公园晨骑: 'Olympic Forest Park Morning Ride',
  雁栖湖环湖: 'Yanqi Lake Loop',
  十三陵水库环湖: 'Ming Tombs Reservoir Loop',
  '凤凰岭—阳台山': 'Fenghuangling–Yangtaishan',
  范崎路爬坡: 'Fanqi Road Climb',
  温榆河绿道长距离: 'Wenyu River Greenway Long Ride',
  温榆河绿道: 'Wenyu River Greenway',
  '昌平—居庸关': 'Changping–Juyongguan',
  '颐和园—圆明园休闲骑': 'Summer Palace–Yuanmingyuan Easy Ride',
  '颐和园—圆明园': 'Summer Palace–Yuanmingyuan',
  长安街东西穿城: "Chang'an Avenue Cross-Town",
  百望山短爬: 'Baiwangshan Short Climb',
  金海湖环湖: 'Jinhai Lake Loop',
  密云水库白河: 'Miyun Reservoir and Bai River',
  亦庄凉水河平路: 'Yizhuang Liangshui River Flats',
  永定河绿道: 'Yongding River Greenway',
  '公路车 · 碳架': 'Road Bike · Carbon',
  通勤车: 'Commuter Bike',
  骑手: 'Rider',
  北京: 'Beijing',
}

function isChinese(locale: string): boolean {
  return locale.startsWith('zh')
}

function texts(): (typeof TEXTS)['en'] {
  return isChinese(i18n.global.locale.value) ? TEXTS.zh : TEXTS.en
}

/**
 * Swaps the recorded Chinese names in a JSON body for English ones unless the interface is Chinese.
 * Only whole JSON string values are replaced, so longer names never match inside other text.
 *
 * @param body - A recorded JSON response body.
 * @param locale - The current interface locale.
 * @returns The body to serve.
 */
export function localizeDemoBody(body: string, locale: string): string {
  if (isChinese(locale)) return body
  let localized = body
  for (const [chinese, english] of Object.entries(ENGLISH_NAMES)) {
    localized = localized.split(JSON.stringify(chinese)).join(JSON.stringify(english))
  }
  return localized
}

/** Shifts the current instant while preserving native Date calls, constructors and statics. */
export function createDemoDateConstructor(
  RealDate: DateConstructor,
  offset: number,
): DateConstructor {
  const now = () => RealDate.now() + offset
  return new Proxy(RealDate, {
    apply: () => new RealDate(now()).toString(),
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length ? args : [now()], newTarget),
    get: (target, key, receiver) => (key === 'now' ? now : Reflect.get(target, key, receiver)),
  })
}

function pinClock(): void {
  window.Date = createDemoDateConstructor(Date, DEMO_NOW - Date.now())
}

/** Matches a recording regardless of parameter order or equivalent URL encodings. */
export function canonicalDemoKey(method: string, pathAndQuery: string): string {
  const url = new URL(pathAndQuery, import.meta.url)
  url.searchParams.sort()
  return `${method.toUpperCase()} ${url.pathname}${url.search}`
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

/**
 * A small fixed badge telling visitors this is the demo, with a way back to the introduction page.
 *
 * @returns A function that flashes a notice in the badge for a few seconds.
 */
function showBadge(): (notice: string) => void {
  const badge = document.createElement('a')
  badge.href = import.meta.env.BASE_URL.replace(/demo\/$/, '')
  badge.textContent = texts().badge
  badge.className =
    'fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-3 z-[1000] lg:bottom-3 rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs text-muted-foreground shadow-md backdrop-blur hover:text-foreground'
  // Inside the iOS app shell there is no introduction page to return to and the
  // badge would sit over map controls: it only appears to flash a notice.
  const isNativeShell = 'Capacitor' in window
  badge.hidden = isNativeShell
  document.body.appendChild(badge)
  let timer: number | undefined
  watch(i18n.global.locale, () => {
    if (timer === undefined) badge.textContent = texts().badge
  })
  return (notice) => {
    badge.textContent = notice
    badge.hidden = false
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = undefined
      badge.textContent = texts().badge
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

  const recordings = new Map<string, FixtureEntry>()
  for (const [key, entry] of Object.entries(manifest)) {
    if (key.startsWith('GET ')) recordings.set(canonicalDemoKey('GET', key.slice(4)), entry)
  }

  const query = createDemoQueries(
    recordings,
    async (file) => (await realFetch(`${base}${file}.json`)).json(),
    new Date(DEMO_NOW).toISOString().slice(0, 10),
    ENGLISH_NAMES,
  )

  async function serve(entry: FixtureEntry): Promise<Response> {
    const recorded = await realFetch(`${base}${entry.f}.json`).then((r) => r.text())
    const body = localizeDemoBody(recorded, i18n.global.locale.value)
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
      const { readOnly } = texts()
      flash(readOnly)
      return problem(403, readOnly)
    }

    const exact = recordings.get(canonicalDemoKey('GET', pathAndQuery))
    if (exact) return serve(exact)
    const params = new URL(pathAndQuery, import.meta.url).searchParams
    const result = await query(path, params, i18n.global.locale.value)
    if (result instanceof Response) return result
    if (result === undefined) return problem(404, texts().missing)
    const body = localizeDemoBody(JSON.stringify(result), i18n.global.locale.value)
    return new Response(body, { headers: { 'Content-Type': 'application/json' } })
  }
}
