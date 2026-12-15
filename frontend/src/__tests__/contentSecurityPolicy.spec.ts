// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { VitePWA } from 'vite-plugin-pwa'
import { buildCsp } from '../../vite.config'

vi.mock('vite-plugin-pwa', () => ({ VitePWA: vi.fn<typeof VitePWA>(() => []) }))

/** Every `.vue` file under `dir`, recursively. */
function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return vueFiles(path)
    return entry.name.endsWith('.vue') ? [path] : []
  })
}

describe('content security policy', () => {
  it('ships a meta policy that allows no inline script or style', () => {
    const policy = buildCsp({})

    // WebAssembly compilation only (HEIC decoder); JavaScript eval stays blocked.
    expect(policy.split('; ')).toContain("script-src 'self' 'wasm-unsafe-eval'")
    expect(policy).not.toContain(`'unsafe-eval'`)
    expect(policy.split('; ')).toContain("style-src 'self'")
    expect(policy).not.toContain('unsafe-inline')
  })

  it('keeps connect-src last and restricts loopback to desktop builds', () => {
    const policy = buildCsp({})
    expect(policy.split('; ').map((d) => d.split(' ')[0])).toEqual([
      'default-src',
      'base-uri',
      'object-src',
      'script-src',
      'worker-src',
      'child-src',
      'style-src',
      'img-src',
      'font-src',
      'form-action',
      'frame-src',
      'manifest-src',
      'connect-src',
    ])
    expect(policy).not.toMatch(/localhost|127\.0\.0\.1|\[::1\]/)
    expect(buildCsp({ VELOTRACE_DESKTOP: '1' })).toBe(
      policy + ' http://127.0.0.1:* http://localhost:* http://[::1]:*',
    )
  })

  it('only appends HTTP(S) sources from a comma or whitespace separated list', () => {
    const policy = buildCsp({
      VELOTRACE_DESKTOP: '1',
      CSP_ADDITIONAL_CONNECT_SRC: [
        '  https://tiles.example.org,HTTP://localhost:9080\nhttps://*.example.com',
        'https: * ws://other https://bad;script-src https://bad" https://bad\' https://<bad>',
      ].join(' '),
    })
    expect(policy).toBe(
      buildCsp({ VELOTRACE_DESKTOP: '1' }) +
        ' https://tiles.example.org HTTP://localhost:9080 https://*.example.com',
    )
    expect(buildCsp({ CSP_ADDITIONAL_CONNECT_SRC: ' ,  ' })).toBe(buildCsp({}))
  })

  it.each([
    [undefined, undefined, undefined, false],
    ['true', undefined, undefined, true],
    [undefined, 'true', undefined, true],
    [undefined, undefined, '1', true],
  ] as const)(
    'sets PWA for demo=%s, mobile=%s, desktop=%s',
    async (demo, mobile, desktop, disable) => {
      vi.resetModules()
      vi.stubEnv('VITE_DEMO', demo)
      vi.stubEnv('VITE_LOCAL_MOBILE', mobile)
      vi.stubEnv('VELOTRACE_DESKTOP', desktop)
      try {
        await import('../../vite.config')
        expect(VitePWA).toHaveBeenLastCalledWith(expect.objectContaining({ disable }))
      } finally {
        vi.unstubAllEnvs()
      }
    },
  )

  // style-src refuses a `style` attribute in parsed markup but not a CSSOM write, which is what `:style` does.
  it('has no static style attribute in any template', () => {
    const offenders = vueFiles(join(process.cwd(), 'src')).filter((file) =>
      /(?<![:\w-])style\s*=\s*["']/.test(readFileSync(file, 'utf8').split('<style')[0] ?? ''),
    )

    expect(offenders).toEqual([])
  })
})
