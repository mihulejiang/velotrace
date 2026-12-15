import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

function source(path: string) {
  return readFileSync(resolve(process.cwd(), '../pages', path), 'utf8')
}

function page(path: string) {
  return new DOMParser().parseFromString(source(path), 'text/html')
}

describe('introduction pages', () => {
  it.each(['index.html', 'zh/index.html'])(
    'loads only external scripts after the CSP on %s',
    (path) => {
      const doc = page(path)
      const meta = doc.head.querySelector('meta[http-equiv="Content-Security-Policy"]')
      expect(meta?.getAttribute('content')).toBe(
        "default-src 'self'; base-uri 'self'; object-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' https://api.github.com; form-action 'self'; frame-src 'none'",
      )
      expect(doc.querySelectorAll('script:not([src])')).toHaveLength(0)
      expect(
        doc.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"] ~ script'),
      ).toHaveLength(doc.scripts.length)
      const script = doc.querySelector('script[src$="assets/lang.js"]')
      expect(script?.getAttribute('src')).toBe(
        path === 'index.html' ? 'assets/lang.js' : '../assets/lang.js',
      )
    },
  )

  it('runs the language redirect in the English head before rendering', () => {
    expect(
      page('index.html').head.querySelector(
        'script[src="assets/lang.js"]:not([defer]):not([async])',
      ),
    ).not.toBeNull()
  })

  it.each([
    ['index.html', 'zh-CN', null, true],
    ['index.html', 'en-US', 'zh', true],
    ['index.html', 'zh-TW', 'en', false],
    ['index.html', 'en-US', null, false],
    ['zh/index.html', 'zh-CN', 'zh', false],
  ] as const)('respects the saved language on %s (%s, %s)', (path, language, picked, redirects) => {
    const doc = page(path)
    const replace = vi.fn<Location['replace']>()
    const setItem = vi.fn<Storage['setItem']>()
    runInNewContext(source('assets/lang.js'), {
      document: doc,
      navigator: { language },
      location: { replace },
      localStorage: { getItem: () => picked, setItem },
    })
    expect(replace.mock.calls).toEqual(redirects ? [['zh/']] : [])
    doc.dispatchEvent(new Event('DOMContentLoaded'))
    const link = doc.querySelector<HTMLAnchorElement>('a[data-lang]')!
    link.dispatchEvent(new MouseEvent('click'))
    expect(setItem).toHaveBeenCalledExactlyOnceWith('site-lang', link.dataset.lang)
  })
})
