# Desktop app (macOS and Windows)

The desktop app runs VeloTrace on one computer for one rider, with no Docker, domain or reverse proxy. Everything stays on that computer: the app starts its own PostgreSQL and the API on `127.0.0.1`, and opens VeloTrace in your default browser. A menu bar (macOS) or tray (Windows) icon offers **Open**, **Open data folder** and **Quit**.

## Install

Download the installer for your system from the project's GitHub Releases:

| System | File |
| --- | --- |
| macOS 14 or later, Apple silicon | `VeloTrace-<version>-macos-arm64.dmg` |
| Windows 10/11, x64 | `VeloTrace-<version>-windows-x64-setup.exe` |

The installers are not code-signed, so the system warns on first launch:

- **macOS.** Drag *VeloTrace* into *Applications* and open it. When macOS refuses, open *System Settings → Privacy & Security*, choose **Open Anyway** next to the VeloTrace message, and confirm. Alternatively run `xattr -dr com.apple.quarantine /Applications/VeloTrace.app` once.
- **Windows.** If SmartScreen shows "Windows protected your PC", choose **More info → Run anyway**. The installer needs no administrator rights and installs to `%LOCALAPPDATA%\Programs\VeloTrace`. It can optionally start VeloTrace when you sign in.

## First start

On the first start the app creates the database and opens the onboarding page with its one-time token already filled in; create your account there. The token is also written to `logs/` in the data folder. From then on the app signs you in to that account automatically (see [Desktop mode](#desktop-mode)).

The app listens on port 8080, or the next free port if 8080 is taken.

## Data folder

| System | Default location |
| --- | --- |
| macOS | `~/Library/Application Support/VeloTrace` |
| Windows | `%LOCALAPPDATA%\VeloTrace` |

It holds `pgdata/` (the database), `data/` (activity files and media), `logs/`, `backups/` and `secrets.json` (the generated keys; keep it private). To use another folder, set `data_dir` in `launcher.json` in the default location, or set the `VELOTRACE_DATA_DIR` environment variable.

Uninstalling keeps the data folder. To back it up, quit VeloTrace and copy the whole folder. When a new version starts on an older database, it first copies `pgdata/` to `backups/` and keeps the three most recent copies.

## Using it with VeloCut

When VeloCut's desktop app runs on the same computer, the two find each other without configuration; see [VeloCut highlight clips and browser bridge](../integrate/velocut-bridge.md#desktop-apps).

## Desktop mode

The launcher sets `DESKTOP_MODE=true`, which only makes sense on a single-user computer:

- `POST /api/v1/auth/local-sign-in` signs in the only active account when `LOCAL_AUTO_SIGN_IN_USERNAME` is not set. With more than one active account it falls back to the login page.
- Auth cookies are sent without `Secure` and without the `__Host-` prefix, since the app is served over plain HTTP on loopback.
- `GET /env.js` is generated at runtime (to pass the discovered VeloCut address), and `GET /api/v1/desktop/status` answers health checks.
- The page's Content-Security-Policy allows `connect-src` to any port on `127.0.0.1` and `localhost`.
- Requests are answered only when their `Host` is `127.0.0.1` or `localhost` (any port); others get 400. This keeps a web page that re-points its own domain at `127.0.0.1` (DNS rebinding) away from the password-less sign-in.

Do not set `DESKTOP_MODE` on a server reachable by others.
