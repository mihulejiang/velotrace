import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { installNativeBackHandler, registerBackHandler } from '@/lib/nativeBack'

type BackListener = (event: { canGoBack: boolean }) => void
type AddListenerFn = (
  eventName: string,
  fn: BackListener,
) => Promise<{ remove: () => Promise<void> }>

interface MockAppPlugin {
  addListener: ReturnType<typeof vi.fn<AddListenerFn>>
  minimizeApp: ReturnType<typeof vi.fn<() => Promise<void>>>
}

interface CapacitorWindow {
  Capacitor?: {
    Plugins?: {
      App?: MockAppPlugin
    }
  }
}

function setupCapacitorApp() {
  let listener: BackListener | null = null
  const remove = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const minimizeApp = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const addListener = vi.fn<AddListenerFn>((eventName, fn) => {
    if (eventName === 'backButton') listener = fn
    return Promise.resolve({ remove })
  })
  ;(window as CapacitorWindow).Capacitor = {
    Plugins: {
      App: { addListener, minimizeApp },
    },
  }
  return {
    addListener,
    minimizeApp,
    remove,
    trigger: (canGoBack: boolean) => listener?.({ canGoBack }),
  }
}

function mockRouter(routeName: string) {
  return {
    currentRoute: ref({ name: routeName }),
    back: vi.fn<() => void>(),
    replace: vi.fn<(to: { name: string }) => Promise<void>>().mockResolvedValue(undefined),
  }
}

describe('nativeBack', () => {
  const cleanups: (() => void)[] = []

  beforeEach(() => {
    delete (window as CapacitorWindow).Capacitor
    document.body.innerHTML = ''
  })

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.()
    delete (window as CapacitorWindow).Capacitor
    document.body.innerHTML = ''
  })

  it('returns null when running outside Capacitor App plugin', () => {
    const router = mockRouter('home')
    expect(installNativeBackHandler(router)).toBeNull()
  })

  it('runs registered back handlers in LIFO order and stops when consumed', () => {
    const app = setupCapacitorApp()
    const router = mockRouter('heatmap')
    const dispose = installNativeBackHandler(router)
    if (dispose) cleanups.push(dispose)

    const order: string[] = []
    cleanups.push(
      registerBackHandler(() => {
        order.push('first')
        return false
      }),
    )
    cleanups.push(
      registerBackHandler(() => {
        order.push('second')
        return true
      }),
    )

    app.trigger(true)

    expect(order).toEqual(['second'])
    expect(router.back).not.toHaveBeenCalled()
    expect(app.minimizeApp).not.toHaveBeenCalled()
  })

  it('removes unregistered handlers so fallback runs next', () => {
    const app = setupCapacitorApp()
    const router = mockRouter('activity-detail')
    const dispose = installNativeBackHandler(router)
    if (dispose) cleanups.push(dispose)

    const unregister = registerBackHandler(() => true)
    unregister()

    app.trigger(true)
    expect(router.back).toHaveBeenCalledTimes(1)
  })

  it('dispatches Escape when an open modal dialog or menu is present', () => {
    const app = setupCapacitorApp()
    const router = mockRouter('activity-detail')
    const dispose = installNativeBackHandler(router)
    if (dispose) cleanups.push(dispose)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', 'open')
    document.body.append(dialog)

    const onKeydown = vi.fn<(event: KeyboardEvent) => void>()
    document.addEventListener('keydown', onKeydown)
    cleanups.push(() => document.removeEventListener('keydown', onKeydown))

    app.trigger(true)

    expect(onKeydown).toHaveBeenCalledTimes(1)
    expect(onKeydown.mock.calls[0]?.[0].key).toBe('Escape')
    expect(router.back).not.toHaveBeenCalled()
    expect(app.minimizeApp).not.toHaveBeenCalled()
  })

  it('dismisses an open modal dialog before invoking an underlying back handler', () => {
    const app = setupCapacitorApp()
    const router = mockRouter('heatmap')
    const dispose = installNativeBackHandler(router)
    if (dispose) cleanups.push(dispose)

    const underlyingHandler = vi.fn<() => boolean>().mockReturnValue(true)
    cleanups.push(registerBackHandler(underlyingHandler))

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', 'open')
    document.body.append(dialog)

    const onKeydown = vi.fn<(event: KeyboardEvent) => void>()
    document.addEventListener('keydown', onKeydown)
    cleanups.push(() => document.removeEventListener('keydown', onKeydown))

    app.trigger(true)

    expect(onKeydown).toHaveBeenCalledTimes(1)
    expect(onKeydown.mock.calls[0]?.[0].key).toBe('Escape')
    expect(underlyingHandler).not.toHaveBeenCalled()
  })

  it('minimizes the app on top-level tab routes', () => {
    const app = setupCapacitorApp()
    for (const tab of ['home', 'heatmap', 'summary', 'training', 'menu']) {
      const router = mockRouter(tab)
      const dispose = installNativeBackHandler(router)
      app.trigger(true)
      expect(app.minimizeApp).toHaveBeenCalled()
      expect(router.back).not.toHaveBeenCalled()
      dispose?.()
      app.minimizeApp.mockClear()
    }
  })

  it('navigates back on sub-routes when history allows, otherwise replaces with home', () => {
    const app = setupCapacitorApp()
    const router = mockRouter('activity-detail')
    const dispose = installNativeBackHandler(router)
    if (dispose) cleanups.push(dispose)

    app.trigger(true)
    expect(router.back).toHaveBeenCalledTimes(1)
    expect(router.replace).not.toHaveBeenCalled()

    app.trigger(false)
    expect(router.replace).toHaveBeenCalledWith({ name: 'home' })
  })
})
