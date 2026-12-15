# VeloCut highlight clips and browser bridge

The [ride package](ride-package.md) carries a ride from VeloTrace to the VeloCut vlog editor. This page covers the other direction: VeloCut hands edited camera clips and finished films back to the ride's film editor in VeloTrace. VeloCut owns both formats below; this page records what VeloTrace relies on.

## Highlight clips

VeloCut exports the shots of an episode as short MP4 files in a versioned folder (`03_export/highlights-vN/`) with a `highlights.json` manifest:

```json
{
  "format": "velocut.highlight-clips",
  "format_version": 1,
  "episode_name": "2026-11-28-流溪河",
  "velotrace_activity_id": "3f2a…",
  "resolution": "1920x1080",
  "fps": 30,
  "clips": [
    {
      "filename": "VID_20261128_113512_S03.mp4",
      "recorded_at": "2026-11-28T03:35:12Z",
      "duration_sec": 6.0
    }
  ]
}
```

- `recorded_at` is the UTC moment of the clip's first frame, whole seconds; the same time is written to the MP4 `creation_time`. VeloTrace places the clip on the route at that moment, like any camera file.
- The file name repeats the time in the ride's local time (`VID_YYYYMMDD_HHMMSS_<shot>.mp4`), for when a container time is missing.
- A whole file is one shot: VeloTrace uses it as a single clip and does not cut it further.
- A consumer checks `format` and `format_version` and ignores fields it does not know, as for the ride package.

## Browser bridge

The VeloTrace page talks to a VeloCut running on the rider's machine directly from the browser; no VeloTrace server call is involved.

| Endpoint (on VeloCut) | Use |
| --- | --- |
| `GET /api/bridge/status` | Detect VeloCut and its bridge version. |
| `GET /api/bridge/highlights?activity_id=<id>` | List highlight exports, optionally only those linked to the activity, with a download URL per clip. |
| `GET /api/bridge/episodes` | List episodes, to choose where a film goes. |
| `POST /api/bridge/episodes/<episode>/velotrace-film` | Upload a film exported in VeloTrace as the raw video body (`application/octet-stream` or `video/*`). |

- **VeloTrace web deployment.** Set `VELOCUT_URL` (for example `http://127.0.0.1:8765`). Besides showing the VeloCut entries, its origin is added to the `connect-src` of the page's Content-Security-Policy; without it the browser blocks the requests. A value that is not an http(s) URL is ignored with a warning at startup.
- **VeloCut side.** The bridge answers only on a local host name, and accepts cross-origin requests only from a local origin (`localhost`, `127.0.0.1`, `[::1]`) or exactly the origin of its `VELOTRACE_URL`. A VeloTrace served from another host must therefore be named in VeloCut's `VELOTRACE_URL`.
- No credential crosses the bridge: VeloCut keeps its VeloTrace token or API key on its own server.

## Desktop apps

The [desktop app](../getting-started/desktop-app.md) uses the shared `Velo/instances` registry to find a running VeloCut even if its port changes. The registry recognizes `velotrace.json`, `velocut.json` and `velorealm.json`. The Electron preload bridge, `window.velotraceDesktop`, also detects installed apps so they can be launched while closed.

- **Registry.** Each running app writes one JSON file, named after the app, to `~/Library/Application Support/Velo/instances/` on macOS or `%LOCALAPPDATA%\Velo\instances\` on Windows (`VELO_REGISTRY_DIR` overrides the folder). It removes its own file on exit.

  ```json
  {
    "format": "velo.instance",
    "format_version": 1,
    "app": "velotrace",
    "version": "1.0.0",
    "url": "http://127.0.0.1:8080",
    "health_url": "http://127.0.0.1:8080/api/v1/desktop/status",
    "pid": 12345,
    "started_at": "2026-12-03T18:39:19-08:00"
  }
  ```

- **Reading it.** VeloTrace checks the app name, format and format version. Both URLs must use HTTP on `127.0.0.1` or `localhost`. The health check must answer in time with the same `app`. Stale entries are ignored. VeloTrace answers at `GET /api/v1/desktop/status` and VeloCut at `GET /api/bridge/status`. At startup a healthy entry for the same app lets the launcher reuse the running instance.
- **Precedence.** An explicit `VELOCUT_URL` in VeloTrace or `VELOTRACE_URL` in VeloCut takes precedence over the registry. VeloTrace loads the initial address from `/env.js`. The desktop SPA also calls `GET /api/v1/desktop/status?include_peer=1` on mount and whenever the window regains focus. If you start VeloCut later, the SPA picks up its `velocut_url` **without reloading the page**. Health checks omit `include_peer` to avoid probing the other app.

### Local installation detection

The preload methods `hasVeloCutInstalled()` and `hasVeloRealmInstalled()` check for a registered protocol handler. If none is found, Electron checks the default installation paths.

| App | Protocol | macOS | Windows |
| --- | --- | --- | --- |
| VeloCut | `velocut://` | `/Applications/VeloCut.app` or `~/Applications/VeloCut.app` | `%LOCALAPPDATA%\Programs\VeloCut\VeloCut.exe` |
| VeloRealm | `velorealm://` | `/Applications/VeloRealm.app` or `~/Applications/VeloRealm.app` | `%LOCALAPPDATA%\Programs\VeloRealm\VeloRealm.exe` |

### App links and cold starts

The packaged apps use `velotrace://open?path=<encoded path>` and `velocut://open?path=<encoded path>`. Keep this protocol consistent across both repositories. Encode the path, query and fragment together. VeloTrace validates incoming paths and paths passed to `window.velotraceDesktop.openVeloCut`. A path must begin with a single slash. The validator rejects `//` and `/\` prefixes, backslashes, `..` or NUL in the decoded pathname, and `/api` or any path below it.

- **Open a ride.** The activity owner can launch or focus VeloCut at `/?velotrace_activity=<activity_id>` through the app link. The film editor tries a cold start only when no bridge URL is configured or discovered (`velocut_url` is unset) and `hasVeloCutInstalled()` detects a local installation. It then launches VeloCut through the app link and polls `GET /api/v1/desktop/status?include_peer=1` every 500 ms until the bridge comes online, for up to 15 seconds by default.

    If you set `VELOCUT_URL`, VeloTrace returns that fixed address even when VeloCut is closed. The editor skips the app-link launch and startup polling, so the configured VeloCut instance must already be running.

- **Follow a link.** For HTTP navigation to `127.0.0.1` or `localhost` outside VeloTrace's own origin, Electron rewrites page links on VeloCut's registered port to `velocut://open?path=...`. It also recognizes non-API pages on VeloCut's default port range (`8765`–`8784`) even without a registry entry. If opening the app link fails, Electron tries the original URL in the system browser.

### VeloRealm

The registry also tracks `velorealm` in `velorealm.json`. The desktop shell uses local installation detection to open VeloRealm directly, independently of the VeloCut status probe.

- `velorealm://open` launches or focuses the app at its root.
- `velorealm://open?velotrace_activity=<activity_id>` opens a ride for indoor replay. The shell requires the ID to match `^[0-9A-Za-z_-]{1,128}$`. The activity page offers replay to the owner when the ride has a GPS track and VeloRealm is installed.
