# Desktop app (macOS and Windows)

The desktop app runs VeloTrace on one computer for one rider, with no Docker, domain or reverse proxy. Everything stays on that computer: the app starts its own PostgreSQL and the API on `127.0.0.1`, and shows VeloTrace in its own window with a Dock (macOS) or taskbar (Windows) icon. There is no separate menu bar icon or system tray icon.

- **Open Data Folder** is in the **File** menu. On Windows the window's menu bar is hidden; press Alt to show it.
- **macOS.** Closing the window keeps VeloTrace running; click the Dock icon to open it again. **VeloTrace → Quit VeloTrace** (Cmd+Q) stops it.
- **Windows.** Closing the window quits VeloTrace.

## Install

Download the installer for your system from the project's GitHub Releases:

| System | File |
| --- | --- |
| macOS 14 or later, Apple silicon | `VeloTrace-<version>-macos-arm64.dmg` |
| Windows 10/11, x64 | `VeloTrace-<version>-windows-x64-setup.exe` |

The macOS app uses an ad-hoc signature and has not been notarized by Apple. The Windows installer is unsigned. Your system may prompt you on first launch.

- **macOS.** Drag *VeloTrace* into *Applications* and open it. When macOS refuses, open *System Settings → Privacy & Security*, choose **Open Anyway** next to the VeloTrace message, and confirm. Alternatively run `xattr -dr com.apple.quarantine /Applications/VeloTrace.app` once.
- **Windows.** If SmartScreen shows "Windows protected your PC", choose **More info → Run anyway**. The installer needs no administrator rights and installs to `%LOCALAPPDATA%\Programs\VeloTrace`. It can optionally start VeloTrace when you sign in.

## First start

On the first start the app creates the database and a local account named after your computer user, then opens VeloTrace; there is no sign-up or sign-in. From then on it signs you in to that account automatically (see [Desktop mode](#desktop-mode)). Should creating the account fail, the window opens the onboarding page with its one-time token already filled in; the token is also written to `logs/` in the data folder.

The app listens on port 8080, or the next free port if 8080 is taken.

## Data folder

| System | Default location |
| --- | --- |
| macOS | `~/Library/Application Support/VeloTrace` |
| Windows | `%LOCALAPPDATA%\VeloTrace` |

It holds `pgdata/` (the database), `data/` (activity files and media), `logs/`, `backups/` and `secrets.json` (the generated keys; keep it private). To use another folder, set `data_dir` in `launcher.json` in the default location, or set the `VELOTRACE_DATA_DIR` environment variable.

The window's own data (cookies and cache) lives in a `window/` subfolder of the default location: `~/Library/Application Support/VeloTrace/window` on macOS and `%APPDATA%\VeloTrace\window` on Windows (the roaming `AppData`, not `%LOCALAPPDATA%`).

Uninstalling keeps the data folder. Before upgrading an older database, the launcher copies the stopped database's `pgdata/` to `backups/` and keeps the three most recent copies.

## Back up while VeloTrace is running

Choose **File → Back Up Data Folder…**. On Windows, press Alt to show the menu. VeloTrace never copies live `pgdata/` files.

The second button is **Save Consistent Snapshot…** only if VeloTrace detects the live database port and finds `pg_dump` (`pg_dump.exe` on Windows) in the active PostgreSQL `bin/` directory. Otherwise you see **Open Backups Folder**, which opens `backups/` without creating a backup.

The default macOS installer omits `pg_dump`, so it shows **Open Backups Folder**. To enable snapshots, launch VeloTrace with `VELOTRACE_PG_DIR` pointing to a PostgreSQL installation. This overrides the bundled `vendor/pgsql/bin` for all PostgreSQL tools. `<VELOTRACE_PG_DIR>/bin` must contain `initdb`, `pg_ctl`, `postgres` and `pg_dump`. VeloTrace never searches the system `PATH`.

The desktop app bundles PostgreSQL **18**. For an existing data folder, the server's major version must match `pgdata/PG_VERSION` or PostgreSQL will refuse to start.

If the portable archive exceeds the [import limits](../features/export-import.md#limits) or neither the username nor the email matches the target account, **quit VeloTrace and copy the entire [data folder](#data-folder)**. For disaster recovery, this captures `pgdata/`, `data/` and `secrets.json` at the same point in time.

- **Export Portable Archive (Recommended)** opens the privacy tab at `/settings/profile?tab=privacy`. Choose **Export data**, then **Download export** when the ZIP is ready. You can [import the archive](../features/export-import.md#import) to restore rides, media, footprint photos, gear and health records.

    Upload validation limits the ZIP to **500 MiB** compressed, **2 GiB** uncompressed in total, **500 MiB** uncompressed per entry and **10,000 total entries**. The compression ratio must not exceed **100:1** for any entry or the archive as a whole. VeloTrace **rejects the entire ZIP before import** if it exceeds any of these limits.

    The target account's username or email must match the exported profile. Memory, activity-count and time limits also apply.

    VeloTrace rereads every activity stream JSON file for each batch of up to 250 activities. Even a ZIP under 500 MiB can exceed the **2 GiB limit on cumulative uncompressed reads**.

    - If VeloTrace exceeds the read limit before the database commit, it reports `too_large` and rolls back the entire import.
    - A stream JSON file of up to 500 MiB uncompressed can still exceed the JSON entry limit (256, 128 or 64 MiB depending on memory). If the ZIP passes upload validation and cumulative reads stay within 2 GiB, VeloTrace skips only that file. The import can succeed with some GPS or sensor streams missing.
    - VeloTrace restores original activity files, media and your profile photo after the database commit. If it exceeds the read limit, encounters a storage error or times out here, it reports `files_incomplete`. After fixing the cause, [restore the same backup or a complete copy](../features/export-import.md#import) to fill missing files. Profile and health settings from the archive apply again.

- If **Save Consistent Snapshot…** is available and you need to keep VeloTrace running, choose a destination outside the data folder and **back up `secrets.json` separately**. VeloTrace runs `pg_dump -F c` against PostgreSQL on `127.0.0.1` to create `velotrace-backup-<timestamp>/velotrace.dump`. It then copies `data/` if present and writes `backup-manifest.json`. The snapshot excludes `pgdata/` and `secrets.json`.

    **Avoid importing, editing or deleting rides or photos until the snapshot finishes.** Only `velotrace.dump` captures a single point in time. VeloTrace continues to accept writes, so the files copied from `data/` can differ from the records in the dump.

### Test a portable archive

If you have a large ride history or plan to migrate or delete your data, **quit VeloTrace and keep a copy of the entire [data folder](#data-folder)**.

A second copy of the app can still write to your live database. VeloTrace uses one data folder per OS account by default and reuses a running instance.

- **On another computer**, use a fresh account whose username or email matches the exported profile. VeloTrace takes the initial username from your OS account.
- **On this computer**, **quit all running VeloTrace instances** first (on macOS, choose **VeloTrace → Quit VeloTrace**; closing the window keeps it running). Launch VeloTrace once with `VELOTRACE_DATA_DIR` set to a **new, empty folder**. Before importing, choose **File → Open Data Folder** and confirm it opens that test folder.

Import the ZIP and verify the restored routes, sensor streams and files before deleting the originals.

## Community heatmap

To offer a preset in the heatmap layers panel, set `community_heatmap_url` in `<app data>/VeloTrace/launcher.json`. The launcher always reads this file from the default location, even when you move your data.

- macOS uses `~/Library/Application Support/VeloTrace/launcher.json`.
- Windows uses `%LOCALAPPDATA%\VeloTrace\launcher.json`.

```json
{
  "community_heatmap_url": "http://127.0.0.1:4269/rides/{z}/{x}/{y}.png"
}
```

Restart the app after editing the file. The environment variable `COMMUNITY_HEATMAP_PATH` takes precedence. Only desktop mode (`DESKTOP_MODE=true`) generates `/env.js` dynamically to pass the selected XYZ template to the app.

In Docker, `COMMUNITY_HEATMAP_PATH` must be a same-origin path starting with exactly one `/` and using only characters in `[A-Za-z0-9/._{}-]`. `docker/start.sh` writes valid paths to the runtime copy of `frontend/dist/env.js`. It logs and ignores other values, including paths with `@`, `%` or query strings. If your tile provider requires `@2x` or query parameters, have your reverse proxy rewrite a path such as `/rides/{z}/{x}/{y}.png` to the full upstream URL.

On [bare-metal web servers](bare-metal.md#5-build-the-frontend), add `COMMUNITY_HEATMAP_PATH` to `window.env` in `frontend/dist/env.js` yourself. The backend variable alone has no effect there.

A desktop preset can be a same-origin root-relative path such as `/rides/{z}/{x}/{y}.png` or an HTTP loopback URL on any port of `127.0.0.1`, `localhost` or `[::1]` (both desktop Content-Security-Policy directives allow `http://127.0.0.1:*`, `http://localhost:*` and `http://[::1]:*` by default). External hosts cannot be presets. To use remote tiles without source changes, serve them through a same-origin reverse proxy or a local HTTP proxy on `127.0.0.1`, `localhost` or `[::1]`.

MapLibre GL loads raster tiles with the browser's `fetch()`. A loopback tile server or proxy on another port, such as `http://127.0.0.1:4269`, is cross-origin. Even when both CSPs allow it, the server or proxy must return the CORS header `Access-Control-Allow-Origin` set to `*` or the app's actual origin (`http://127.0.0.1:8080` or `http://localhost:8080`, with the next free port if 8080 is taken).

With a valid preset, the layers panel shows only an on/off switch for the community heatmap. Turning it off leaves the URL editor hidden. To enter a custom URL template, first remove the preset.

- On **desktop**, unset `COMMUNITY_HEATMAP_PATH`, remove `community_heatmap_url` from `launcher.json` and restart VeloTrace.
- In **Docker**, unset `COMMUNITY_HEATMAP_PATH`, recreate the container and reload the page.
- On **bare metal**, remove `COMMUNITY_HEATMAP_PATH` from `frontend/dist/env.js` and reload the page.

Use an HTTPS template to connect directly to a remote host. For hosts outside the built-in tile allowlist, both production `connect-src` directives (the backend `Content-Security-Policy` response header and the `<meta>` tag in `frontend/dist/index.html`) must allow the origin:

- **Desktop and bare-metal builds** keep the `<meta>` policy compiled by `frontend/vite.config.ts`. Setting [`CSP_ADDITIONAL_CONNECT_SRC`](advanced-setup.md#supported-environment-variables) only at server runtime extends the backend response header alone; pass `CSP_ADDITIONAL_CONNECT_SRC` when building the frontend (or add the origin in `frontend/vite.config.ts`) and rebuild the frontend so both policies match.
- In **Docker**, for a valid HTTP(S) `VELOTRACE_HOST` (including hostnames, IPv4 addresses and bracketed IPv6 literals such as `http://[::1]:8080`), `docker/start.sh` replaces `<meta>` `connect-src` at startup with `'self'`, the API and WebSocket origins from `VELOTRACE_HOST`, the fixed `EXTERNAL_CONNECT` list, the optional `VELOCUT_URL` origin and valid entries from `CSP_ADDITIONAL_CONNECT_SRC`.

On web deployments over HTTPS or `localhost` (desktop builds disable the Service Worker), Workbox precaches `/index.html` and excludes `/env.js`. If Docker rewrites `<meta>` `connect-src` at startup after a change to `CSP_ADDITIONAL_CONNECT_SRC`, `VELOCUT_URL` or `EXTERNAL_CONNECT`, the build-time revision in `sw.js` stays the same. Browsers with an active Service Worker keep the old policy across normal reloads. Rebuild and deploy the frontend with a new precache revision for `/index.html`, or unregister the Service Worker and clear Cache Storage for the VeloTrace origin in each affected browser before reloading.

## Updates

The app does not update itself. On each start it checks the project's GitHub Releases and, when a newer published version exists, offers to open its release page; **Help → Check for Updates…** checks on demand. To update, download the new installer, quit VeloTrace and install it over the old version (on macOS, drag it into *Applications* and replace). The data folder is kept, and the first start of the new version backs up the database as described above.

## Using it with VeloCut

VeloTrace can open a ride in VeloCut on the same computer, even when VeloCut is closed. You can also import highlights and send finished films back to VeloCut. If you start VeloCut later, return to the VeloTrace window to pick it up without reloading.

The shared `Velo/instances` registry also supports **VeloRealm**. VeloTrace detects local installations and uses `velorealm://` to launch or focus VeloRealm. Open a ride you own with a GPS track to replay it indoors. See [desktop app discovery and links](../integrate/velocut-bridge.md#desktop-apps).

## Desktop mode

The launcher sets `DESKTOP_MODE=true`, which only makes sense on a single-user computer:

- `POST /api/v1/auth/local-sign-in` signs in the only active account when `LOCAL_AUTO_SIGN_IN_USERNAME` is not set. With more than one active account it falls back to the login page.
- Auth cookies are sent without `Secure` and without the `__Host-` prefix, since the app is served over plain HTTP on loopback.
- `GET /env.js` supplies the initial VeloCut address and community heatmap preset when available. `GET /api/v1/desktop/status` answers health checks. Add `?include_peer=1` to refresh VeloCut discovery.
- The page's Content-Security-Policy allows `connect-src` (and header `img-src`) to any HTTP port on `127.0.0.1`, `localhost` and `[::1]`.
- Requests are answered only when their `Host` is `127.0.0.1` or `localhost` (any port); others get 400. This keeps a web page that re-points its own domain at `127.0.0.1` (DNS rebinding) away from the password-less sign-in.

Do not set `DESKTOP_MODE` on a server reachable by others.
