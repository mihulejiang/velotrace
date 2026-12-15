import { describe, expect, it, vi } from 'vitest'
import { isOverlayAllowedByCsp, overlayTemplate } from '../overlayTiles'

describe('XYZ tile address', () => {
  it('opens configured layers in WebViews without URL.parse', () => {
    class WebViewURL extends URL {}
    Object.defineProperty(WebViewURL, 'parse', { value: undefined })
    vi.stubGlobal('URL', WebViewURL)
    try {
      const path = '/tiles/{z}/{x}/{y}.png'
      expect(overlayTemplate(path)).toBe(location.origin + path)
      expect(overlayTemplate('https://[invalid]' + path)).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves placeholders and resolves a same-origin path', () => {
    const path = '/rides/{z}/{x}/{y}.png'
    expect(overlayTemplate('  ' + path + ' ')).toBe(location.origin + path)
    for (const host of [
      'https://tiles.example.org',
      'http://127.0.0.1:8123',
      'http://[::1]:8123',
    ]) {
      expect(overlayTemplate(host + path)).toBe(host + path)
    }
  })
  it.each([
    'https://tiles.example.org/{z}/{y}.png',
    'https://tiles.example.org/{z}/{x}/{y}/{unknown}',
    'https://{x}.example.org/{z}/{y}',
    'http://example.org/{z}/{x}/{y}',
    '//example.org/{z}/{x}/{y}',
    'https://account:password@example.org/{z}/{x}/{y}',
    'https://example.org/{z}/{x}#{y}',
    'javascript:alert(1)//{z}/{x}/{y}',
    '/tiles/{z}/{x}/../{y}',
  ])('rejects %s', (url) => {
    expect(overlayTemplate(url)).toBeNull()
  })
})

describe('tile connect-src policy', () => {
  const xyz = '/rides/{z}/{x}/{y}.png'
  function withPolicy(policy: string) {
    const doc = document.implementation.createHTMLDocument()
    const meta = doc.createElement('meta')
    meta.httpEquiv = 'Content-Security-Policy'
    meta.content = policy
    doc.head.append(meta)
    return doc
  }

  it('leaves templates alone without a document, meta policy or connect-src directive', () => {
    const url = 'https://tiles.example.org' + xyz
    expect(isOverlayAllowedByCsp(url, null)).toBe(true)
    expect(isOverlayAllowedByCsp(url, document.implementation.createHTMLDocument())).toBe(true)
    expect(isOverlayAllowedByCsp(url, withPolicy("default-src 'self'"))).toBe(true)
  })

  it.each([
    ["'self'", location.origin, true],
    ["'self'", 'https://tiles.example.org', false],
    ['https:', 'https://tiles.example.org:8443', true],
    ['https:', 'http://localhost:8123', false],
    ['https://tiles.example.org', 'https://tiles.example.org:443', true],
    ['https://tiles.example.org', 'https://tiles.example.org:8443', false],
    ['https://tiles.example.org:8443', 'https://tiles.example.org:8443', true],
    ['https://*.openstreetmap.org', 'https://a.tile.openstreetmap.org', true],
    ['https://*.openstreetmap.org', 'https://openstreetmap.org', false],
    ['https://*.openstreetmap.org', 'https://fakeopenstreetmap.org', false],
    ['https://*.openstreetmap.org', 'https://tile.openstreetmap.org.other', false],
    ['https://*.openstreetmap.org', 'https://tile.openstreetmap.org:8443', false],
    ['http://127.0.0.1:*', 'http://127.0.0.1:8123', true],
    ['http://localhost:*', 'http://localhost:9000', true],
    ['http://localhost:*', 'http://localhost.other:9000', false],
    ['http://[::1]:*', 'http://[::1]:8123', true],
    ["'none'", location.origin, false],
    ['', 'https://tiles.example.org', false],
  ] as const)('matches %s against %s', (source, host, allowed) => {
    const policy = withPolicy(`default-src *; CONNECT-SRC  ${source} ; img-src https:`)
    expect(isOverlayAllowedByCsp(host + xyz, policy)).toBe(allowed)
  })

  it('uses every source and rejects malformed templates for a policy with connect-src', () => {
    const doc = withPolicy("connect-src 'self' blob: https://[invalid] https://tiles.example.org")
    expect(isOverlayAllowedByCsp('https://tiles.example.org' + xyz, doc)).toBe(true)
    expect(isOverlayAllowedByCsp('https://[invalid]' + xyz, doc)).toBe(false)
  })
})
