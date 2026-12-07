// VeloTrace desktop shell: runs desktop/launcher.py (private PostgreSQL + API) and shows the app in a native window.
const { app, BrowserWindow, Menu, dialog, nativeTheme, net, session, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const readline = require('node:readline')

const isMac = process.platform === 'darwin'
const isWin = process.platform === 'win32'
const SHUTDOWN_TIMEOUT_MS = 60_000
// Permissions the frontend needs: navigator.clipboard.writeText. Everything else is denied.
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write'])
// App links between the desktop apps: `<scheme>://open?path=<path>`; the same protocol lives in the VeloCut shell.
// Packaged builds register the scheme (build.py on macOS, velotrace.iss on Windows); unpacked dev runs do not.
const SCHEME = 'velotrace'
const PEER = 'velocut'

// `~/Library/Application Support/VeloTrace` (macOS) is also the backend data root, so Chromium's profile goes below it.
app.setPath('userData', path.join(app.getPath('appData'), 'VeloTrace', 'window'))

let backend = null // launcher child process
let ready = null // {url, data_dir} from the launcher's ready line
let win = null
let shuttingDown = false
let pendingPath = null // app link path received before the backend was ready

// Packaged: the bundled Python and app under Resources/velotrace. Unpacked: the repo checkout and its backend venv.
function launcherCommand() {
  if (app.isPackaged) {
    const root = path.join(process.resourcesPath, 'velotrace')
    return {
      python: isWin ? path.join(root, 'python', 'python.exe') : path.join(root, 'python', 'bin', 'python3'),
      launcher: path.join(root, 'app', 'desktop', 'launcher.py'),
    }
  }
  const repo = path.join(__dirname, '..', '..')
  return {
    python: path.join(repo, 'backend', '.venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python'),
    launcher: path.join(repo, 'desktop', 'launcher.py'),
  }
}

function fail(message) {
  dialog.showErrorBox('VeloTrace', message)
  app.exit(1)
}

// Starts the launcher and resolves with its ready line; a startup failure shows an error and quits.
function startBackend() {
  const { python, launcher } = launcherCommand()
  const defaultLogs = path.join(isWin ? process.env.LOCALAPPDATA : app.getPath('appData'), 'VeloTrace', 'logs')
  const startFailed = `VeloTrace could not start.\n\nSee launcher.log in the log folder (default: ${defaultLogs}).`
  return new Promise((resolve) => {
    backend = spawn(python, ['-I', launcher, '--shell'], {
      cwd: path.dirname(launcher),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    if (app.isPackaged) backend.stderr.resume()
    else backend.stderr.pipe(process.stderr)
    readline.createInterface({ input: backend.stdout }).on('line', (line) => {
      const message = JSON.parse(line)
      if (message.event === 'ready' && !ready) {
        ready = { url: message.url, data_dir: message.data_dir }
        resolve(ready)
      }
    })
    backend.on('error', (error) => {
      console.error(error)
      fail(startFailed)
    })
    backend.on('exit', (code, signal) => {
      if (shuttingDown) return
      if (!ready) fail(startFailed)
      // Exit 0 after ready: the launcher handed over to an already running backend, whose URL the window shows.
      else if (code !== 0) {
        console.error(`launcher exited with code ${code}, signal ${signal}`)
        fail(`VeloTrace stopped unexpectedly.\n\nSee launcher.log in ${path.join(ready.data_dir, 'logs')}.`)
      }
    })
  })
}

// The shared instance registry, as in backend/app/core/instance_registry.py.
function registryDir() {
  const override = (process.env.VELO_REGISTRY_DIR || '').trim()
  if (override) return override.replace(/^~(?=$|[\\/])/, os.homedir())
  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support', 'Velo', 'instances')
  if (isWin) {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Velo', 'instances')
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Velo', 'instances')
}

// Port of an http URL on 127.0.0.1 or localhost (the two count as the same host), else null.
function loopbackPort(url) {
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) return null
  return url.port || '80'
}

// The peer's app link for a URL its desktop backend serves (per its registry record), else null.
function appLinkFor(target) {
  const port = loopbackPort(target)
  if (!port || target.origin === new URL(ready.url).origin) return null
  try {
    const record = JSON.parse(fs.readFileSync(path.join(registryDir(), `${PEER}.json`), 'utf8'))
    if (record?.format !== 'velo.instance' || record.format_version !== 1 || record.app !== PEER) return null
    if (typeof record.url !== 'string' || !/^http:\/\/(127\.0\.0\.1|localhost):/.test(record.url)) return null
    if (loopbackPort(new URL(record.url)) !== port) return null
  } catch {
    return null
  }
  return `${PEER}://open?path=${encodeURIComponent(target.pathname + target.search + target.hash)}`
}

// Opens a URL outside the window: in the peer app when it serves the URL (browser if that fails), else in the
// system browser or mail client when its protocol is allowed.
function openOutside(url, protocols) {
  const target = new URL(url)
  const link = appLinkFor(target)
  if (link) shell.openExternal(link).catch(() => shell.openExternal(url))
  else if (protocols.includes(target.protocol)) shell.openExternal(url)
}

// The path of a `velotrace://open?path=...` link, or null. API paths are refused: any web page can fire a link.
function appLinkPath(link) {
  let url
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.protocol !== `${SCHEME}:` || url.host !== 'open') return null
  const linkPath = url.searchParams.get('path')
  if (typeof linkPath !== 'string' || !linkPath.startsWith('/')) return null
  if (linkPath.startsWith('//') || linkPath.startsWith('/\\')) return null
  if (linkPath === '/api' || linkPath.startsWith('/api/')) return null
  return linkPath
}

// Shows an app link's path in the window, or keeps it for the first window while the backend starts.
function handleAppLink(link) {
  const linkPath = appLinkPath(link)
  if (!linkPath) return console.error(`Ignoring app link: ${link}`)
  if (!ready || !app.isReady()) {
    pendingPath = linkPath
    return
  }
  const url = new URL(ready.url).origin + linkPath
  if (!win) return createWindow(url)
  win.loadURL(url)
  showWindow()
}

// The first window's URL: a pending app link's path, unless the launcher sent first-run setup (/onboarding).
function startUrl() {
  const start = new URL(ready.url)
  const url = pendingPath && start.pathname !== '/onboarding' ? start.origin + pendingPath : ready.url
  pendingPath = null
  return url
}

function createWindow(url = ready.url) {
  const origin = new URL(ready.url).origin
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'VeloTrace',
    show: false,
    autoHideMenuBar: true,
    // The frontend's --background token; its theme follows the system until the user picks one.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111311' : '#f3f2ed',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    win = null
  })
  // Only the backend origin loads in the window; other links open in VeloCut, the system browser or mail client.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url, ['http:', 'https:', 'mailto:'])
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === origin) return
    event.preventDefault()
    openOutside(url, ['http:', 'https:'])
  })
  win.loadURL(url)
}

function showWindow() {
  if (!ready) return
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

// New-version check against the project's GitHub Releases (published vX.Y.Z tags only). The app does not update
// itself: it offers to open the release page, where the installer is downloaded by hand.
const RELEASES_API = 'https://api.github.com/repos/mihulejiang/velotrace/releases?per_page=20'

function versionParts(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag)
  return match ? match.slice(1).map(Number) : null
}

function isNewer(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

// The newest published, non-prerelease release with a vX.Y.Z tag, or null.
async function latestRelease() {
  const response = await net.fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`)
  let latest = null
  for (const release of await response.json()) {
    const parts = !release.draft && !release.prerelease && versionParts(release.tag_name)
    if (!parts || !String(release.html_url).startsWith('https://github.com/')) continue
    if (!latest || isNewer(parts, latest.parts)) latest = { parts, version: parts.join('.'), url: release.html_url }
  }
  return latest
}

function messageBox(options) {
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
}

// At startup it stays silent unless a newer version exists; from the menu (`manual`) it also reports
// "up to date" and failures.
async function checkForUpdates(manual) {
  const zh = app.getLocale().startsWith('zh')
  const current = app.getVersion()
  try {
    const latest = await latestRelease()
    if (latest && isNewer(latest.parts, versionParts(current) || [0, 0, 0])) {
      const { response } = await messageBox({
        type: 'info',
        buttons: zh ? ['下载', '稍后'] : ['Download', 'Later'],
        defaultId: 0,
        cancelId: 1,
        message: zh ? `VeloTrace ${latest.version} 已发布` : `VeloTrace ${latest.version} is available`,
        detail: zh
          ? `当前版本 ${current}。下载安装包，退出 VeloTrace 后安装新版；数据会保留。`
          : `You have ${current}. Download it, quit VeloTrace and install it; your data is kept.`,
      })
      if (response === 0) shell.openExternal(latest.url)
    } else if (manual) {
      await messageBox({
        type: 'info',
        message: zh ? `VeloTrace ${current} 已是最新版本` : `VeloTrace ${current} is up to date`,
      })
    }
  } catch (error) {
    console.error(`Update check failed: ${error.message}`)
    if (manual) {
      await messageBox({
        type: 'warning',
        message: zh ? '无法检查更新' : 'Could not check for updates',
        detail: error.message,
      })
    }
  }
}

function buildMenu() {
  const view = [{ role: 'reload' }, { role: 'forceReload' }]
  if (!app.isPackaged) view.push({ role: 'toggleDevTools' })
  view.push({ type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' })
  view.push({ type: 'separator' }, { role: 'togglefullscreen' })
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Open Data Folder', click: () => shell.openPath(ready.data_dir) },
        { type: 'separator' },
        { role: isMac ? 'close' : 'quit' },
      ],
    },
    { role: 'editMenu' },
    { label: 'View', submenu: view },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: 'Check for Updates…', click: () => checkForUpdates(true) }],
    },
  ]
  if (isMac) template.unshift({ role: 'appMenu' })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// Quitting closes the launcher's stdin so it stops the API and PostgreSQL; the app exits once the launcher has.
app.on('before-quit', (event) => {
  if (!backend || backend.exitCode !== null || backend.signalCode !== null) return
  event.preventDefault()
  if (shuttingDown) return
  shuttingDown = true
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
  const timer = setTimeout(() => {
    console.error('launcher did not stop in time; killing it')
    backend.kill()
  }, SHUTDOWN_TIMEOUT_MS)
  backend.once('exit', () => {
    clearTimeout(timer)
    app.exit(0)
  })
  backend.stdin.end()
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // An app link arrives as a command-line argument (Windows, or any platform by hand): on first launch in
  // process.argv, later in the second instance's argv. macOS delivers it through open-url, also before ready.
  const linkArg = (argv) => argv.find((arg) => arg.startsWith(`${SCHEME}://`))
  app.on('second-instance', (_event, argv) => {
    const link = linkArg(argv)
    if (link) handleAppLink(link)
    else showWindow()
  })
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleAppLink(url)
  })
  if (linkArg(process.argv)) handleAppLink(linkArg(process.argv))
  // macOS keeps the app and backend running without windows; the Dock icon reopens the window.
  app.on('activate', showWindow)
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
  const backendReady = startBackend()
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission))
    })
    await backendReady
    buildMenu()
    if (!win) createWindow(startUrl())
    if (app.isPackaged) checkForUpdates(false) // unpacked dev runs carry no real version
  })
}
