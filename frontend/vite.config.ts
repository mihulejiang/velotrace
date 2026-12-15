import { cpSync, writeFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import tailwindcss from '@tailwindcss/vite'
import vueI18n from '@intlify/unplugin-vue-i18n/vite'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * Fallback Content-Security-Policy for production builds. Injected as a meta
 * tag at build time only, so the Vite dev server (which relies on inline HMR
 * scripts) is unaffected.
 *
 * The exact backend API/WebSocket origin is not known at build time (it is resolved at
 * runtime from `/env.js`), so for split-origin deployments `docker/start.sh`
 * pins it into this meta tag at container start from `VELOTRACE_HOST`. The
 * backend response-header CSP remains authoritative wherever it serves the SPA
 * and additionally covers header-only directives such as HSTS.
 *
 * @param env - Build environment, including optional tile sources and native shell type.
 * @returns The policy with connect-src last for container startup rewriting.
 */
export function buildCsp(env: Record<string, string | undefined> = process.env): string {
  // Update checks and MapLibre basemap and DEM hosts are fetched directly by the browser.
  const connect = [
    "connect-src 'self' https://api.github.com https://*.openstreetmap.org https://*.tile-cyclosm.openstreetmap.fr https://*.basemaps.cartocdn.com https://server.arcgisonline.com https://s3.amazonaws.com https://*.stadiamaps.com",
  ]
  // The desktop app reaches local tile servers and VeloCut on runtime-assigned ports.
  if (env.VELOTRACE_DESKTOP === '1') {
    connect.push('http://127.0.0.1:*', 'http://localhost:*', 'http://[::1]:*')
  }
  for (const source of env.CSP_ADDITIONAL_CONNECT_SRC?.split(/[\s,]+/) ?? []) {
    if (/^https?:\/\/[^\s;"',<>]+$/i.test(source)) connect.push(source)
  }
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    // WebAssembly only (the photo import's HEIC decoder); JavaScript eval stays blocked.
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    // Vue `:style` bindings and Reka UI positioning write through the CSSOM,
    // which style-src does not block, so no inline style is allowed.
    "style-src 'self'",
    // Avatars and the login image are served by the (possibly cross-origin)
    // backend over HTTPS; data:/blob: cover bundled and generated images.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "form-action 'self'",
    "frame-src 'none'",
    "manifest-src 'self'",
    // docker/start.sh rewrites connect-src through the end of the meta content.
    connect.join(' '),
  ].join('; ')
}

/**
 * Injects the production Content-Security-Policy meta tag into index.html.
 *
 * @returns A build-only Vite plugin.
 */
function cspPlugin(): Plugin {
  return {
    name: 'velotrace-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return {
        html,
        tags: [
          {
            tag: 'meta',
            attrs: {
              'http-equiv': 'Content-Security-Policy',
              content: buildCsp(),
            },
            injectTo: 'head-prepend',
          },
        ],
      }
    },
  }
}

/** The static online demo build (`VITE_DEMO=true`), published under GitHub Pages. */
const IS_DEMO = process.env.VITE_DEMO === 'true'
const IS_LOCAL_MOBILE = process.env.VITE_LOCAL_MOBILE === 'true'
const IS_DESKTOP = process.env.VELOTRACE_DESKTOP === '1'

/**
 * Ships the recorded demo responses with the demo build and blanks the runtime
 * config, so the demo never points at a real backend.
 *
 * @returns A build-only Vite plugin, active for the demo build.
 */
function demoDataPlugin(): Plugin {
  return {
    name: 'velotrace-demo-data',
    apply: () => IS_DEMO,
    closeBundle() {
      const outDir = fileURLToPath(new URL('./dist/', import.meta.url))
      cpSync(fileURLToPath(new URL('./demo/fixtures/', import.meta.url)), `${outDir}demo-data`, {
        recursive: true,
      })
      writeFileSync(`${outDir}env.js`, 'window.env = {}\n')
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: IS_DEMO ? (process.env.DEMO_BASE ?? '/velotrace/demo/') : '/',
  plugins: [
    vue(),
    vueDevTools(),
    tailwindcss(),
    vueI18n({
      // Precompile locale messages at build time so the runtime ships
      // without the message compiler (smaller, CSP-friendly bundle).
      include: [fileURLToPath(new URL('./src/i18n/locales/**', import.meta.url))],
      strictMessage: true,
      escapeHtml: true,
    }),
    VitePWA({
      // The static demo and native shells ship their assets together on each update.
      disable: IS_DEMO || IS_LOCAL_MOBILE || IS_DESKTOP,
      // Ship updates silently: a new deploy's service worker activates and
      // reloads clients without an in-app prompt.
      registerType: 'autoUpdate',
      strategies: 'generateSW',
      // Register via an external /registerSW.js script (not an inline script)
      // so registration complies with the strict `script-src 'self'` CSP.
      injectRegister: 'script-defer',
      // The installable manifest is the hand-authored public/site.webmanifest
      // already linked from index.html; let it remain the single source.
      manifest: false,
      workbox: {
        // Precache the hashed app shell for offline launch + installability.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,woff2}'],
        // env.js is written at container start (docker/start.sh) and is NOT
        // content-hashed; precaching it would freeze each tenant's runtime
        // config to a stale build-time snapshot.
        //
        // The default login background is a multi-MB decorative image used on
        // a single screen; it is above Workbox's 2 MiB precache cap and would
        // bloat the install payload for every client, so it is fetched from
        // the network instead.
        //
        // The password strength meter's zxcvbn dictionaries (~1.6 MB) are only
        // needed on screens that set a password, so they load on demand too.
        // heic-to: the ~3 MB HEIC decoder the photo import loads only for iPhone photos in
        // browsers without native HEIC; fetched on demand, never needed offline.
        globIgnores: [
          '**/env.js',
          '**/assets/login-*.png',
          '**/assets/passwordScorer-*.js',
          '**/assets/heic-to-*.js',
        ],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // SPA navigations fall back to the app shell, except runtime config
        // and API/WebSocket calls which must always hit the network.
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/env\.js$/, /^\/api\//, /^\/ws(?:\/|$)/],
        // Deliberately no runtimeCaching for the API: responses are
        // authenticated (and the backend may be a different origin), so
        // caching them in CacheStorage would persist user data on disk past
        // logout. TanStack Query already provides in-memory server caching.
      },
      // Keep the service worker out of dev so it never interferes with HMR.
      devOptions: {
        enabled: false,
        type: 'module',
      },
    }),
    cspPlugin(),
    demoDataPlugin(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
