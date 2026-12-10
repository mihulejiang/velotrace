import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getApiBaseUrl,
  getBackendAssetUrl,
  getVelocutActivityUrl,
  getVelocutUrl,
  hasSignIn,
  refreshDesktopStatus,
} from '@/services/runtime'

describe('runtime backend configuration', () => {
  beforeEach(() => {
    window.env = undefined
  })

  it('uses VELOTRACE_HOST from env.js for API calls', () => {
    window.env = { VELOTRACE_HOST: 'https://velotrace.example.test/' }

    expect(getApiBaseUrl()).toBe('https://velotrace.example.test/api/v1')
  })

  it('uses VELOTRACE_HOST from env.js for backend assets', () => {
    window.env = { VELOTRACE_HOST: 'https://velotrace.example.test' }

    expect(getBackendAssetUrl('/server_images/login.png')).toBe(
      'https://velotrace.example.test/server_images/login.png',
    )
  })

  it('returns an already-absolute asset URL unchanged', () => {
    // Object storage hands back presigned absolute URLs; prefixing the backend
    // host would corrupt them.
    window.env = { VELOTRACE_HOST: 'https://velotrace.example.test' }

    expect(getBackendAssetUrl('https://cdn.test/activity_media/5_a.jpg?sig=x')).toBe(
      'https://cdn.test/activity_media/5_a.jpg?sig=x',
    )
  })
})

describe('runtime VeloCut configuration', () => {
  beforeEach(() => {
    window.env = undefined
  })

  it('has no VeloCut link when VELOCUT_URL is unset', () => {
    expect(getVelocutUrl()).toBeNull()
    expect(getVelocutActivityUrl('a1')).toBeNull()
  })

  it('links an activity to VeloCut from env.js', () => {
    window.env = { VELOCUT_URL: 'http://127.0.0.1:8765/' }

    expect(getVelocutActivityUrl('3f2a/x')).toBe(
      'http://127.0.0.1:8765/?velotrace_activity=3f2a%2Fx',
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('ignores a VELOCUT_URL that is not an http(s) URL', () => {
    window.env = { VELOCUT_URL: 'javascript:alert(1)' }

    expect(getVelocutUrl()).toBeNull()
  })

  it('refreshes VELOCUT_URL dynamically from /desktop/status in desktop mode', async () => {
    window.env = { DESKTOP: '1', VELOTRACE_HOST: 'http://127.0.0.1:9876' }
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ ready: true, velocut_url: 'http://127.0.0.1:8765/' }), {
        status: 200,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const discovered = await refreshDesktopStatus()
    expect(discovered).toBe('http://127.0.0.1:8765')
    expect(getVelocutUrl()).toBe('http://127.0.0.1:8765')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9876/api/v1/desktop/status?include_peer=1',
      expect.objectContaining({ cache: 'no-store' }),
    )
  })

  it('clears stale VELOCUT_URL when desktop status reports VeloCut offline', async () => {
    window.env = {
      DESKTOP: '1',
      VELOTRACE_HOST: 'http://127.0.0.1:9876',
      VELOCUT_URL: 'http://127.0.0.1:8765',
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ready: true, velocut_url: null }), { status: 200 }),
        ),
    )

    expect(await refreshDesktopStatus()).toBeNull()
    expect(getVelocutUrl()).toBeNull()
  })
})

describe('hasSignIn', () => {
  afterEach(() => {
    window.env = undefined
    vi.unstubAllEnvs()
  })

  it('is true for a server-hosted web app', () => {
    window.env = undefined
    expect(hasSignIn()).toBe(true)
  })

  it('is false in the desktop app, which signs its only account in by itself', () => {
    window.env = { DESKTOP: '1' }
    expect(hasSignIn()).toBe(false)
  })

  it('is false in the online demo, which answers from recorded data with no account behind it', () => {
    vi.stubEnv('VITE_DEMO', 'true')
    expect(hasSignIn()).toBe(false)
  })
})
