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

Choose **File → Back Up Data Folder…**. On Windows, press Alt to show the menu. Neither option copies live `pgdata/` files.

- **Export Portable Archive (Recommended)** opens the privacy tab at `/settings/profile?tab=privacy`. Choose **Export data**, then **Download export** when the ZIP is ready. You can [import the archive](../features/export-import.md#import) to restore rides, media, footprint photos, gear and health records.

    VeloTrace cannot import a ZIP larger than **500 MiB** (500 × 1024 × 1024 bytes). The target account's username or email must match the exported profile. On another computer, the app creates an account using your OS username. If that name differs from the exported username, the email must match.

- **Save Consistent Snapshot…** asks for a destination outside the data folder. The app refuses the data folder itself and any folder inside it. It runs `pg_dump -F c` against the running PostgreSQL server on `127.0.0.1` and writes `velotrace-backup-<timestamp>/velotrace.dump`. It then copies `data/` if present and writes `backup-manifest.json` alongside the dump. The snapshot excludes `pgdata/` and `secrets.json`.

For full disaster recovery, choose **Save Consistent Snapshot…** and back up `secrets.json` separately. Use this option too if your ZIP exceeds the import limit or neither the username nor the email matches.

Alternatively, quit VeloTrace and copy the entire data folder. You can do this even if the launcher shows **Open Backups Folder** instead of the snapshot option because it cannot find `pg_dump` or the live database port.

## Community heatmap

To offer a preset in the heatmap layers panel, set `community_heatmap_url` in `<app data>/VeloTrace/launcher.json`. The launcher always reads this file from the default location, even when you move your data.

- macOS uses `~/Library/Application Support/VeloTrace/launcher.json`.
- Windows uses `%LOCALAPPDATA%\VeloTrace\launcher.json`.

```json
{
  "community_heatmap_url": "http://127.0.0.1:4269/rides/{z}/{x}/{y}.png"
}
```

Restart the app after editing the file. The environment variable `COMMUNITY_HEATMAP_PATH` takes precedence. Desktop `/env.js` passes the selected XYZ template to the app as `COMMUNITY_HEATMAP_PATH`.

A preset can be a same-origin root-relative path such as `/rides/{z}/{x}/{y}.png` or an HTTP loopback URL on any port of `127.0.0.1` or `localhost`, which the desktop policies allow by default. A URL on `[::1]` also passes the preset check, but the browser loads tiles from it only if both policies below allow that origin. External hosts are never loaded as presets. To use remote tiles without rebuilding the frontend, serve them through a same-origin reverse proxy or a local HTTP proxy on `127.0.0.1` or `localhost`.

In production builds, the browser enforces both the backend's `Content-Security-Policy` response header and the `<meta http-equiv="Content-Security-Policy">` tag in `index.html`. Both `connect-src` directives must allow the tile origin. [`CSP_ADDITIONAL_CONNECT_SRC`](advanced-setup.md#supported-environment-variables) extends only the header. In Docker, `docker/start.sh` updates the tag only for `VELOTRACE_HOST` and `VELOCUT_URL`.

To connect directly to a host on the built-in tile allowlist, enter its HTTPS template manually. For any other remote origin, first add it to `CSP_ADDITIONAL_CONNECT_SRC` and rebuild the frontend with that origin in the `<meta>` policy.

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
- The page's Content-Security-Policy allows `connect-src` to any port on `127.0.0.1` and `localhost`.
- Requests are answered only when their `Host` is `127.0.0.1` or `localhost` (any port); others get 400. This keeps a web page that re-points its own domain at `127.0.0.1` (DNS rebinding) away from the password-less sign-in.

Do not set `DESKTOP_MODE` on a server reachable by others.
