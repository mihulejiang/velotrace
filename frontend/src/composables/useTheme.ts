import { readonly, ref } from 'vue'

import { getStorageItem, setStorageItem } from '@/lib/storage'

const STORAGE_KEY = 'theme'

type Theme = 'light' | 'dark'

const theme = ref<Theme>('light')
let initialized = false

/**
 * Tells whether the page runs inside the native iOS shell (Capacitor), which
 * uses its own palette and starts dark.
 *
 * @returns `true` inside the native app.
 */
export function isNativeShell(): boolean {
  return typeof window !== 'undefined' && 'Capacitor' in window
}

interface StatusBarPlugin {
  setStyle(options: { style: 'DARK' | 'LIGHT' }): Promise<void>
}

/**
 * Keeps the iOS status bar text readable on the current theme. The plugin is
 * reached through the bridge global, so the web build needs no Capacitor import.
 *
 * @param value - The active theme.
 */
function syncStatusBar(value: Theme): void {
  const plugins = (window as { Capacitor?: { Plugins?: { StatusBar?: StatusBarPlugin } } })
    .Capacitor?.Plugins
  // DARK = light text for dark backgrounds.
  void plugins?.StatusBar?.setStyle({ style: value === 'dark' ? 'DARK' : 'LIGHT' }).catch(() => {})
}

/**
 * Applies the given theme to the document root.
 *
 * @param value - The theme to apply.
 */
function applyTheme(value: Theme): void {
  theme.value = value
  document.documentElement.classList.toggle('dark', value === 'dark')
  if (isNativeShell()) syncStatusBar(value)
}

/**
 * Resolves and applies the initial theme synchronously. Call once, as early
 * as possible during bootstrap, so the correct theme is set before first
 * paint (no flash of the wrong color scheme).
 */
export function initTheme(): void {
  if (initialized) {
    return
  }
  initialized = true

  const native = isNativeShell()
  document.documentElement.classList.toggle('native-app', native)

  const stored = getStorageItem<Theme>(STORAGE_KEY)
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  // The native app starts dark; the web follows the OS until the user picks.
  applyTheme(stored ?? (native || media.matches ? 'dark' : 'light'))

  // Follow OS changes only while the user has expressed no explicit preference.
  media.addEventListener('change', (event) => {
    if (!native && getStorageItem<Theme>(STORAGE_KEY) === null) {
      applyTheme(event.matches ? 'dark' : 'light')
    }
  })
}

/**
 * Dark-mode controller backed by the `dark` class on `<html>`.
 *
 * @returns The read-only reactive `theme` plus `toggle` and `setTheme`.
 */
export function useTheme() {
  /**
   * Sets and persists an explicit theme preference.
   *
   * @param value - The theme to activate.
   */
  function setTheme(value: Theme): void {
    applyTheme(value)
    setStorageItem(STORAGE_KEY, value)
  }

  /**
   * Toggles between light and dark themes, persisting the choice.
   */
  function toggle(): void {
    setTheme(theme.value === 'dark' ? 'light' : 'dark')
  }

  return { theme: readonly(theme), toggle, setTheme }
}
