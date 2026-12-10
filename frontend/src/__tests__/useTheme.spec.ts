import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type SetStyleFn = (options: { style: 'DARK' | 'LIGHT' }) => Promise<void>
type SetBackgroundFn = (options: { dark: boolean; color?: string }) => Promise<void>

interface CapacitorGlobal {
  Capacitor?: {
    Plugins?: {
      SystemBars?: { setStyle: ReturnType<typeof vi.fn<SetStyleFn>> }
      StatusBar?: { setStyle: ReturnType<typeof vi.fn<SetStyleFn>> }
      SystemTheme?: { setBackground: ReturnType<typeof vi.fn<SetBackgroundFn>> }
    }
  }
}

function mockMatchMedia(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn<() => Partial<MediaQueryList>>().mockReturnValue({
      matches,
      addEventListener: vi.fn<() => void>(),
      removeEventListener: vi.fn<() => void>(),
    }),
  })
}

describe('useTheme native shell sync', () => {
  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    document.documentElement.className = ''
    delete (window as CapacitorGlobal).Capacitor
    mockMatchMedia(false)
  })

  afterEach(() => {
    delete (window as CapacitorGlobal).Capacitor
    document.documentElement.className = ''
    localStorage.clear()
  })

  it('starts dark in a native shell and prefers SystemBars over StatusBar', async () => {
    const systemBarsSetStyle = vi.fn<SetStyleFn>().mockResolvedValue(undefined)
    const statusBarSetStyle = vi.fn<SetStyleFn>().mockResolvedValue(undefined)
    const setBackground = vi.fn<SetBackgroundFn>().mockResolvedValue(undefined)
    ;(window as CapacitorGlobal).Capacitor = {
      Plugins: {
        SystemBars: { setStyle: systemBarsSetStyle },
        StatusBar: { setStyle: statusBarSetStyle },
        SystemTheme: { setBackground },
      },
    }

    const { initTheme, useTheme } = await import('@/composables/useTheme')
    initTheme()
    await Promise.resolve()
    await Promise.resolve()

    expect(document.documentElement.classList.contains('native-app')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(systemBarsSetStyle).toHaveBeenCalledWith({ style: 'DARK' })
    expect(setBackground).toHaveBeenCalledWith({ dark: true })
    expect(statusBarSetStyle).not.toHaveBeenCalled()

    useTheme().toggle()
    await Promise.resolve()
    await Promise.resolve()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(systemBarsSetStyle).toHaveBeenLastCalledWith({ style: 'LIGHT' })
    expect(setBackground).toHaveBeenLastCalledWith({ dark: false })
  })

  it('falls back to StatusBar when SystemBars is unavailable', async () => {
    const statusBarSetStyle = vi.fn<SetStyleFn>().mockResolvedValue(undefined)
    ;(window as CapacitorGlobal).Capacitor = {
      Plugins: {
        StatusBar: { setStyle: statusBarSetStyle },
      },
    }

    const { initTheme } = await import('@/composables/useTheme')
    initTheme()

    expect(statusBarSetStyle).toHaveBeenCalledWith({ style: 'DARK' })
  })
})
