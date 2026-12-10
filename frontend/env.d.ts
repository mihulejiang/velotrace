/// <reference types="vite/client" />
/// <reference types="geojson" />

interface ImportMetaEnv {
  /** Bootstrap origin for API calls (e.g. `/api/v1`). Defaults same-origin. */
  readonly VITE_API_URL?: string
  /** Build-time fallback for the VeloCut (vlog editor) origin. */
  readonly VITE_VELOCUT_URL?: string
  /** `'true'` builds the static online demo that replays recorded synthetic data (`src/demo/`). */
  readonly VITE_DEMO?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  env?: {
    /** Runtime backend host injected by `/env.js`. */
    VELOTRACE_HOST?: string
    /** Runtime VeloCut (vlog editor) origin injected by `/env.js`; the vlog entry is hidden without it. */
    VELOCUT_URL?: string
    /** `'1'` when served by the desktop app, which has no sign-in and no accounts to manage. */
    DESKTOP?: string
  }
  /** Desktop shell bridge exposed via Electron's preload script. */
  velotraceDesktop?: {
    /** Reports whether VeloCut is installed on this machine (even when not running). */
    hasVeloCutInstalled: () => Promise<boolean>
    /** Launches or focuses VeloCut at the given in-app path (e.g. `/?velotrace_activity=...`). */
    openVeloCut: (peerPath: string) => Promise<boolean>
  }
}

declare module '@fontsource-variable/inter'
