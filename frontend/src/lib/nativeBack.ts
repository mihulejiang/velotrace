import type { Ref } from 'vue'

/** Callback invoked on a hardware/gesture back press; return `true` when handled. */
export type BackHandler = () => boolean

/** Top-level mobile tab routes where pressing back minimizes the app. */
const ROOT_TAB_ROUTES = new Set(['home', 'heatmap', 'summary', 'training', 'menu'])

/** Selector for open Reka UI modal overlays that dismiss on Escape. */
const OPEN_OVERLAY_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]'

/** Whether Escape belongs to an open Reka overlay above the mobile sheets. */
export function hasOpenModalOverlay(): boolean {
  return document.querySelector(OPEN_OVERLAY_SELECTOR) !== null
}

/** Minimal router contract needed for native back navigation. */
export interface BackNavigationRouter {
  /** Reactive current route containing at least its route name. */
  currentRoute: Ref<{ name?: string | symbol | null }>
  /** Navigates one step back in history. */
  back(): void
  /** Replaces the current route when history cannot step back. */
  replace(to: { name: string }): Promise<unknown>
}

interface PluginListenerHandle {
  remove(): Promise<void>
}

interface BackButtonEvent {
  canGoBack: boolean
}

interface CapacitorAppPlugin {
  addListener(
    eventName: 'backButton',
    listener: (event: BackButtonEvent) => void,
  ): Promise<PluginListenerHandle>
  minimizeApp(): Promise<void>
}

const backHandlers: BackHandler[] = []

/**
 * Registers a LIFO dismiss handler for the Android hardware/gesture back button.
 *
 * @param handler - Runs before router navigation; return `true` to consume the back press.
 * @returns Cleanup function that unregisters the handler.
 */
export function registerBackHandler(handler: BackHandler): () => void {
  backHandlers.push(handler)
  return () => {
    const index = backHandlers.lastIndexOf(handler)
    if (index !== -1) backHandlers.splice(index, 1)
  }
}

/**
 * Connects Capacitor's Android `backButton` event to registered overlay handlers,
 * open modal dialogs, Vue Router history, and app minimization on top-level tabs.
 *
 * @param router - The application router used for back navigation.
 * @returns Cleanup function removing the native listener, or `null` outside Capacitor.
 */
export function installNativeBackHandler(router: BackNavigationRouter): (() => void) | null {
  const appPlugin = (window as { Capacitor?: { Plugins?: { App?: CapacitorAppPlugin } } }).Capacitor
    ?.Plugins?.App
  if (!appPlugin) return null

  let disposed = false
  const handlePromise = appPlugin.addListener('backButton', ({ canGoBack }) => {
    if (disposed) return

    // Modal dialogs and menus stack above sheets and drawers, so dismiss them first.
    if (hasOpenModalOverlay()) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
      return
    }

    for (let i = backHandlers.length - 1; i >= 0; i -= 1) {
      if (backHandlers[i]?.()) return
    }

    const routeName = String(router.currentRoute.value.name ?? '')
    if (ROOT_TAB_ROUTES.has(routeName)) {
      void appPlugin.minimizeApp().catch(() => {})
      return
    }

    if (canGoBack) {
      router.back()
      return
    }

    void router.replace({ name: 'home' })
  })

  return () => {
    disposed = true
    void handlePromise.then((handle) => handle.remove()).catch(() => {})
  }
}
