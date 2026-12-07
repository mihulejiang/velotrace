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

- **VeloTrace side.** Set `VELOCUT_URL` (for example `http://127.0.0.1:8765`). Besides showing the VeloCut entries, its origin is added to the `connect-src` of the page's Content-Security-Policy; without it the browser blocks the requests. A value that is not an http(s) URL is ignored with a warning at startup.
- **VeloCut side.** The bridge answers only on a local host name, and accepts cross-origin requests only from a local origin (`localhost`, `127.0.0.1`, `[::1]`) or exactly the origin of its `VELOTRACE_URL`. A VeloTrace served from another host must therefore be named in VeloCut's `VELOTRACE_URL`.
- No credential crosses the bridge: VeloCut keeps its VeloTrace token or API key on its own server.

## Desktop apps

The desktop builds of VeloTrace and VeloCut (see [Desktop app](../getting-started/desktop-app.md)) find each other through a small instance registry instead of `VELOCUT_URL` / `VELOTRACE_URL`, since either may move to another port when its default is taken.

- **Registry.** Each running app writes one JSON file, named after the app, to `~/Library/Application Support/Velo/instances/` on macOS or `%LOCALAPPDATA%\Velo\instances\` on Windows (`VELO_REGISTRY_DIR` overrides the folder). It removes its own file on exit.

  ```json
  {
    "format": "velo.instance",
    "format_version": 1,
    "app": "velotrace",
    "version": "0.21.0",
    "url": "http://127.0.0.1:8080",
    "health_url": "http://127.0.0.1:8080/api/v1/desktop/status",
    "pid": 12345,
    "started_at": "2026-12-03T18:39:19-08:00"
  }
  ```

- **Reading it.** A reader accepts an entry only when `format` and `format_version` match, `url` and `health_url` are on a loopback host, and the health URL answers in time with the same `app`. VeloTrace answers on `GET /api/v1/desktop/status` and VeloCut on `GET /api/bridge/status`. A stale entry (the app crashed) fails the health check and is ignored.
- **Precedence.** An explicit `VELOCUT_URL` (VeloTrace) or `VELOTRACE_URL` (VeloCut) wins over the registry. VeloTrace reads the registry on each load of the generated `/env.js`, so a VeloCut started later shows up after a page reload; VeloCut reads it whenever it talks to VeloTrace.
- **App links.** VeloTrace registers the `velotrace://` URL scheme and VeloCut `velocut://` (packaged builds only). A link is `<scheme>://open?path=<encoded path, query and hash>`; the receiving app shows that path on its own origin and ignores anything that is not a plain path, including `/api` and everything below it, since any web page can fire such a link. When a window is about to leave its own origin for a loopback URL whose port matches the other app's registry entry, the shell opens the other app's link instead of the browser; when that fails (the other app is not installed), it opens the URL in the system browser as before. This protocol must stay identical in the VeloCut repository.
- **The same single-instance check.** Each app also reads its own entry before starting; when a healthy instance already runs, a second start shows that instance instead of starting another.
