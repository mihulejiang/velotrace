// VeloTrace desktop shell: runs desktop/launcher.py (private PostgreSQL + API) and shows the app in a native window.
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, net, session, shell } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const readline = require('node:readline')

const isMac = process.platform === 'darwin'
const isWin = process.platform === 'win32'
const SHUTDOWN_TIMEOUT_MS = 60_000
const STARTUP_SHUTDOWN_TIMEOUT_MS = 370_000
const STARTUP_STDERR_LIMIT = 2048
const SHUTDOWN_SIGKILL_GRACE_MS = 5_000
const UPDATE_CHECK_TIMEOUT_MS = 10_000
const VELOCUT_DEFAULT_PORT = 8765
const VELOCUT_PORT_RANGE = 20
// Permissions the frontend needs: navigator.clipboard.writeText. Everything else is denied.
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write'])
// App links between the desktop apps: `<scheme>://open?path=<path>`; the same protocol lives in the VeloCut shell.
// Packaged builds register the scheme (build.py on macOS, velotrace.iss on Windows); unpacked dev runs do not.
const SCHEME = 'velotrace'
const PEER = 'velocut'
const VELOREALM_SCHEME = 'velorealm'
const SAFE_ACTIVITY_ID_RE = /^[0-9A-Za-z_-]{1,128}$/

// `~/Library/Application Support/VeloTrace` (macOS) is also the backend data root, so Chromium's profile goes below it.
app.setPath('userData', path.join(app.getPath('appData'), 'VeloTrace', 'window'))

let backend = null // launcher child process
let ready = null // {url, data_dir} from the launcher's ready line
let win = null
let splashWin = null
let shuttingDown = false
let pendingPath = null // app link path received before the backend was ready
let backupInProgress = false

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

function closeSplash() {
  if (splashWin && !splashWin.isDestroyed()) splashWin.destroy()
  splashWin = null
}

function createSplashWindow() {
  if (splashWin || win) return
  const dark = nativeTheme.shouldUseDarkColors
  const zh = app.getLocale().startsWith('zh')
  const bg = dark ? '#111311' : '#f3f2ed'
  const fg = dark ? '#ecece6' : '#181a18'
  const muted = dark ? '#9ca39b' : '#5f6760'
  const label = zh ? '正在启动 VeloTrace…' : 'Starting VeloTrace…'
  const html = `<!doctype html><html><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
    *{box-sizing:border-box}html,body{margin:0;height:100%;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;align-items:center;justify-content:center;user-select:none}
    .wrap{text-align:center;display:flex;flex-direction:column;align-items:center;gap:14px}
    .ring{width:28px;height:28px;border:2.5px solid rgba(16,185,129,.22);border-top-color:#10b981;border-radius:50%;animation:s .8s linear infinite}
    .title{font-size:16px;font-weight:600;letter-spacing:.01em}.sub{font-size:12px;color:${muted}}
    @keyframes s{to{transform:rotate(360deg)}}
  </style></head><body><div class="wrap"><div class="ring"></div><div class="title">VeloTrace</div><div class="sub">${label}</div></div></body></html>`
  splashWin = new BrowserWindow({
    width: 340,
    height: 190,
    resizable: false,
    minimizable: false,
    maximizable: false,
    frame: false,
    show: true,
    backgroundColor: bg,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  splashWin.on('closed', () => {
    splashWin = null
  })
  splashWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
}

function redactSecrets(text) {
  return text.replace(/([?&](?:ticket|token)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
}

function fail(message) {
  closeSplash()
  dialog.showErrorBox('VeloTrace', redactSecrets(message))
  app.exit(1)
}

// Starts the launcher and resolves with its ready line; a startup failure shows an error and quits.
function startBackend() {
  const { python, launcher } = launcherCommand()
  const winAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const defaultLogs = path.join(isWin ? winAppData : app.getPath('appData'), 'VeloTrace', 'logs')
  const logHint = `See launcher.log in the log folder (default: ${defaultLogs}).`
  let startupError = null
  let stderrTail = ''
  function failStartup(detail) {
    if (startupError !== null) return
    startupError = redactSecrets(typeof detail === 'string' ? detail.trim() : '') || stderrTail.trim() || logHint
    fail(`VeloTrace could not start.\n\n${startupError}`)
  }
  return new Promise((resolve) => {
    backend = spawn(python, ['-I', '-B', launcher, '--shell'], {
      cwd: path.dirname(launcher),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    backend.stderr.setEncoding('utf8')
    backend.stderr.on('data', (chunk) => {
      // Redact before truncating, including values split across successive chunks.
      if (!ready) stderrTail = redactSecrets(stderrTail + chunk).slice(-STARTUP_STDERR_LIMIT)
      else if (!app.isPackaged) process.stderr.write(chunk)
    })
    readline.createInterface({ input: backend.stdout }).on('line', (line) => {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (message && message.event === 'error' && !ready) return failStartup(message.message)
      if (message && message.event === 'ready' && !ready) {
        if (!parseLoopbackHttpUrl(message.url)) return failStartup('Invalid launcher URL.')
        if (!app.isPackaged && stderrTail) process.stderr.write(stderrTail)
        stderrTail = ''
        ready = {
          url: message.url,
          data_dir: message.data_dir,
          pg_port: typeof message.pg_port === 'number' ? message.pg_port : null,
          pg_bin: typeof message.pg_bin === 'string' ? message.pg_bin : null,
        }
        resolve(ready)
      }
    })
    backend.on('error', (error) => failStartup(error.message))
    // The process can exit while its final JSON line or stderr bytes are still in the pipes.
    backend.on('close', (code, signal) => {
      if (shuttingDown) return
      if (!ready) failStartup()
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

// URL discards an explicit :80. Check the raw authority first, then let URL enforce the port range.
function parseLoopbackHttpUrl(raw) {
  if (typeof raw !== 'string' || !/^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}(?=[/?#]|$)/i.test(raw)) return null
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

function peerUrl() {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(registryDir(), `${PEER}.json`), 'utf8'))
    if (record?.format !== 'velo.instance' || record.format_version !== 1 || record.app !== PEER) return null
    return parseLoopbackHttpUrl(record.url)
  } catch {
    return null // The peer may be offline.
  }
}

// Whether a loopback URL targets VeloCut's port range on a non-API page path for cold-start wakeup.
function looksLikePeerUrl(target, port) {
  const numericPort = Number(port)
  if (!Number.isInteger(numericPort) || numericPort < VELOCUT_DEFAULT_PORT || numericPort >= VELOCUT_DEFAULT_PORT + VELOCUT_PORT_RANGE) {
    return false
  }
  const lower = target.pathname.toLowerCase()
  if (lower === '/api' || lower.startsWith('/api/')) return false
  try {
    const decoded = decodeURIComponent(lower)
    if (decoded === '/api' || decoded.startsWith('/api/')) return false
  } catch {
    return false
  }
  return true
}

// The peer's app link for a URL its desktop backend serves (per its registry record or known VeloCut port), else null.
function appLinkFor(target) {
  if (
    target.protocol !== 'http:' ||
    target.username || target.password ||
    !['127.0.0.1', 'localhost'].includes(target.hostname) ||
    (ready && target.origin === new URL(ready.url).origin)
  ) return null
  const peer = peerUrl()
  const port = Number(target.port || 80)
  const peerPath = target.pathname + target.search + target.hash
  if ((peer && Number(peer.port || 80) === port) || looksLikePeerUrl(target, port)) {
    return `${PEER}://open?path=${encodeURIComponent(peerPath)}`
  }
  return null
}

// Opens a URL outside the window: in the peer app when it serves the URL (browser if that fails), else in the
// system browser or mail client when its protocol is allowed.
function openOutside(url, protocols) {
  let target
  try {
    target = new URL(url)
  } catch {
    return
  }
  if (target.protocol === `${PEER}:`) {
    shell.openExternal(url).catch(() => {})
    return
  }
  const link = appLinkFor(target)
  if (link) shell.openExternal(link).catch(() => shell.openExternal(url).catch(() => {}))
  else if (protocols.includes(target.protocol)) shell.openExternal(url).catch(() => {})
}

// Normalizes a safe in-app path for `<scheme>://open?path=...`, rejecting traversal and `/api`.
function normalizeAppPath(linkPath) {
  if (typeof linkPath !== 'string' || !linkPath.startsWith('/')) return null
  if (linkPath.startsWith('//') || linkPath.startsWith('/\\') || linkPath.includes('\\')) return null
  let normalized
  try {
    normalized = new URL(linkPath, 'http://127.0.0.1')
  } catch {
    return null
  }
  if (normalized.origin !== 'http://127.0.0.1') return null
  let decodedPathname
  try {
    decodedPathname = decodeURIComponent(normalized.pathname)
  } catch {
    return null
  }
  if (
    decodedPathname.includes('\\') ||
    decodedPathname.includes('..') ||
    decodedPathname.includes('\0') ||
    decodedPathname.startsWith('//')
  ) {
    return null
  }
  let renormalized
  try {
    renormalized = new URL(decodedPathname, 'http://127.0.0.1')
  } catch {
    return null
  }
  if (renormalized.origin !== 'http://127.0.0.1') return null
  for (const candidate of [
    normalized.pathname.toLowerCase(),
    decodedPathname.toLowerCase(),
    renormalized.pathname.toLowerCase(),
  ]) {
    if (candidate === '/api' || candidate.startsWith('/api/')) return null
  }
  return normalized.pathname + normalized.search + normalized.hash
}

// Whether VeloCut appears installed on this machine (via URL scheme registration or default install paths).
function isVelocutInstalled() {
  try {
    const appName = app.getApplicationNameForProtocol(`${PEER}://`)
    if (typeof appName === 'string' && appName.trim().length > 0) return true
  } catch {
    // Protocol lookup is unavailable on some platforms; fall back to standard install locations.
  }
  if (isMac) {
    return [
      '/Applications/VeloCut.app',
      path.join(os.homedir(), 'Applications', 'VeloCut.app'),
    ].some((candidate) => fs.existsSync(candidate))
  }
  if (isWin) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return fs.existsSync(path.join(localAppData, 'Programs', 'VeloCut', 'VeloCut.exe'))
  }
  return false
}

// Cold-starts or focuses VeloCut on a validated in-app path.
async function openVelocutPath(peerPath) {
  const safePath = normalizeAppPath(peerPath)
  if (!safePath) return false
  const link = `${PEER}://open?path=${encodeURIComponent(safePath)}`
  try {
    await shell.openExternal(link)
    return true
  } catch {
    const peer = peerUrl()
    if (!peer) return false
    try {
      await shell.openExternal(peer.origin + safePath)
      return true
    } catch {
      return false
    }
  }
}

// Whether VeloRealm appears installed on this machine (via URL scheme registration or default install paths).
function isVeloRealmInstalled() {
  try {
    const appName = app.getApplicationNameForProtocol(`${VELOREALM_SCHEME}://`)
    if (typeof appName === 'string' && appName.trim().length > 0) return true
  } catch {
    // Protocol lookup is unavailable on some platforms; fall back to standard install locations.
  }
  if (isMac) {
    return [
      '/Applications/VeloRealm.app',
      path.join(os.homedir(), 'Applications', 'VeloRealm.app'),
    ].some((candidate) => fs.existsSync(candidate))
  }
  if (isWin) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return fs.existsSync(path.join(localAppData, 'Programs', 'VeloRealm', 'VeloRealm.exe'))
  }
  return false
}

// Cold-starts or focuses VeloRealm at its root view.
async function openVeloRealmRoot() {
  try {
    await shell.openExternal(`${VELOREALM_SCHEME}://open`)
    return true
  } catch {
    return false
  }
}

// Cold-starts or focuses VeloRealm to replay a validated VeloTrace activity indoors.
async function openVeloRealmActivity(activityId) {
  if (typeof activityId !== 'string' || !SAFE_ACTIVITY_ID_RE.test(activityId)) return false
  const link = `${VELOREALM_SCHEME}://open?velotrace_activity=${encodeURIComponent(activityId)}`
  try {
    await shell.openExternal(link)
    return true
  } catch {
    return false
  }
}

function isTrustedSender(event) {
  if (!ready || !event.senderFrame?.url) return false
  try {
    return new URL(event.senderFrame.url).origin === new URL(ready.url).origin
  } catch {
    return false
  }
}

// The path of a `velotrace://open?path=...` link, or null. API paths and path traversal are refused: any web page can fire a link.
function appLinkPath(link) {
  let url
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.protocol !== `${SCHEME}:` || url.host !== 'open') return null
  return normalizeAppPath(url.searchParams.get('path'))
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
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  win.once('ready-to-show', () => {
    closeSplash()
    win.show()
  })
  win.on('closed', () => {
    win = null
  })
  // Only the backend origin loads in the window; other links open in VeloCut, the system browser or mail client.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url, ['http:', 'https:', 'mailto:'])
    return { action: 'deny' }
  })
  function guardNavigation(event, url) {
    try {
      if (new URL(url).origin === origin) return
    } catch {
      event.preventDefault()
      return
    }
    event.preventDefault()
    openOutside(url, ['http:', 'https:'])
  }
  win.webContents.on('will-navigate', guardNavigation)
  win.webContents.on('will-redirect', guardNavigation)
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
  const response = await net.fetch(RELEASES_API, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
  })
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

function isPathInsideOrEqual(parent, child) {
  const resolvedParent = path.resolve(parent)
  const resolvedChild = path.resolve(child)
  const normParent = isWin ? resolvedParent.toLowerCase() : resolvedParent
  const normChild = isWin ? resolvedChild.toLowerCase() : resolvedChild
  return normChild === normParent || normChild.startsWith(normParent + path.sep)
}

function resolveLivePgPort(dataDir) {
  if (ready && Number.isInteger(ready.pg_port) && ready.pg_port > 0) return ready.pg_port
  try {
    const lines = fs.readFileSync(path.join(dataDir, 'pgdata', 'postmaster.pid'), 'utf8').split(/\r?\n/)
    const parsed = Number.parseInt((lines[3] || '').trim(), 10)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  } catch {}
  return null
}

function resolvePgDumpExecutable() {
  if (!ready?.pg_bin) return null
  const candidate = path.join(ready.pg_bin, isWin ? 'pg_dump.exe' : 'pg_dump')
  return fs.existsSync(candidate) ? candidate : null
}

function runPgDump(pgDumpBin, port, dbPassword, dumpPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      pgDumpBin,
      ['-h', '127.0.0.1', '-p', String(port), '-U', 'velotrace', '-F', 'c', '-f', dumpPath, 'velotrace'],
      {
        env: { ...process.env, PGPASSWORD: dbPassword },
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      },
    )
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `pg_dump exited with code ${code}`))
    })
  })
}

function formatBackupStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

// Backs up user data safely while PostgreSQL is running: never hot-copies live pgdata/ files.
async function backupDataDirectory() {
  if (!ready?.data_dir || backupInProgress) return
  const zh = app.getLocale().startsWith('zh')
  const pgDumpBin = resolvePgDumpExecutable()
  const pgPort = resolveLivePgPort(ready.data_dir)
  const canSnapshot = Boolean(pgDumpBin && pgPort)

  const { response } = await messageBox({
    type: 'info',
    buttons: canSnapshot
      ? zh
        ? ['导出完整档案（推荐）', '保存一致性快照…', '取消']
        : ['Export Portable Archive (Recommended)', 'Save Consistent Snapshot…', 'Cancel']
      : zh
        ? ['导出完整档案（推荐）', '打开自动备份目录', '取消']
        : ['Export Portable Archive (Recommended)', 'Open Backups Folder', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: zh ? '备份 VeloTrace 数据' : 'Back Up VeloTrace Data',
    detail: canSnapshot
      ? zh
        ? '导出完整档案会生成可直接导入恢复的 ZIP 归档（含轨迹、媒体、足迹照片、装备与健康记录）。一致性快照则通过 pg_dump 导出运行中的数据库并复制 data/ 媒体文件，不会热拷正在运行的 pgdata/ 目录。'
        : 'Exporting a portable archive creates a re-importable ZIP backup (rides, media, footprint photos, gear and health records). Saving a consistent snapshot runs pg_dump against the live database and copies data/ files without hot-copying live pgdata/.'
      : zh
        ? '推荐前往设置页导出完整 ZIP 档案（可直接导入恢复）。为避免损坏运行中的数据库，应用不会热拷正在运行的 pgdata/ 文件。'
        : 'Use Settings to export a portable ZIP archive that can be re-imported later. To protect database integrity, live pgdata/ files are never hot-copied while running.',
  })

  if (response === 0) {
    const targetUrl = new URL('/settings/profile?tab=privacy', ready.url).toString()
    if (!win) createWindow(targetUrl)
    else {
      win.loadURL(targetUrl)
      showWindow()
    }
    return
  }

  if (response !== 1) return

  if (!canSnapshot) {
    const backupsDir = path.join(ready.data_dir, 'backups')
    fs.mkdirSync(backupsDir, { recursive: true })
    shell.openPath(backupsDir)
    return
  }

  const pick = await (win
    ? dialog.showOpenDialog(win, {
        title: zh ? '选择快照保存位置' : 'Choose Snapshot Destination',
        properties: ['openDirectory', 'createDirectory'],
      })
    : dialog.showOpenDialog({
        title: zh ? '选择快照保存位置' : 'Choose Snapshot Destination',
        properties: ['openDirectory', 'createDirectory'],
      }))
  if (pick.canceled || !pick.filePaths[0]) return

  const chosenDir = pick.filePaths[0]
  if (isPathInsideOrEqual(ready.data_dir, chosenDir)) {
    await messageBox({
      type: 'warning',
      message: zh ? '不能备份到数据目录内部' : 'Cannot Back Up Inside the Data Folder',
      detail: zh
        ? '请选择数据目录之外的文件夹来保存快照。'
        : 'Choose a destination folder outside the VeloTrace data directory.',
    })
    return
  }

  backupInProgress = true
  const destDir = path.join(chosenDir, `velotrace-backup-${formatBackupStamp()}`)
  try {
    const secrets = JSON.parse(fs.readFileSync(path.join(ready.data_dir, 'secrets.json'), 'utf8'))
    if (typeof secrets?.DB_PASSWORD !== 'string' || !secrets.DB_PASSWORD) {
      throw new Error('DB_PASSWORD is missing in secrets.json')
    }
    await fs.promises.mkdir(destDir, { recursive: true })
    const dumpPath = path.join(destDir, 'velotrace.dump')
    await runPgDump(pgDumpBin, pgPort, secrets.DB_PASSWORD, dumpPath)

    const sourceData = path.join(ready.data_dir, 'data')
    if (fs.existsSync(sourceData)) {
      await fs.promises.cp(sourceData, path.join(destDir, 'data'), { recursive: true, errorOnExist: true })
    }
    await fs.promises.writeFile(
      path.join(destDir, 'backup-manifest.json'),
      JSON.stringify(
        {
          format: 'velotrace.desktop-snapshot',
          format_version: 1,
          app_version: app.getVersion(),
          created_at: new Date().toISOString(),
          includes: ['velotrace.dump', 'data'],
          excludes: ['pgdata', 'secrets.json'],
        },
        null,
        2,
      ),
      'utf8',
    )
    const done = await messageBox({
      type: 'info',
      buttons: zh ? ['打开快照目录', '完成'] : ['Open Backup Folder', 'Done'],
      defaultId: 0,
      cancelId: 1,
      message: zh ? '数据快照已保存' : 'Backup Snapshot Saved',
      detail: destDir,
    })
    if (done.response === 0) shell.openPath(destDir)
  } catch (error) {
    await fs.promises.rm(destDir, { recursive: true, force: true }).catch(() => {})
    await messageBox({
      type: 'error',
      message: zh ? '创建备份快照失败' : 'Could Not Create Backup Snapshot',
      detail: error instanceof Error ? error.message : String(error),
    })
  } finally {
    backupInProgress = false
  }
}

function buildMenu() {
  const zh = app.getLocale().startsWith('zh')
  const view = [
    { role: 'reload', label: zh ? '重新加载' : 'Reload' },
    { role: 'forceReload', label: zh ? '强制重新加载' : 'Force Reload' },
  ]
  if (!app.isPackaged) view.push({ role: 'toggleDevTools', label: zh ? '开发者工具' : 'Toggle Developer Tools' })
  view.push(
    { type: 'separator' },
    { role: 'resetZoom', label: zh ? '实际大小' : 'Actual Size' },
    { role: 'zoomIn', label: zh ? '放大' : 'Zoom In' },
    { role: 'zoomOut', label: zh ? '缩小' : 'Zoom Out' },
  )
  view.push({ type: 'separator' }, { role: 'togglefullscreen', label: zh ? '切换全屏' : 'Toggle Full Screen' })
  const template = [
    {
      label: zh ? '文件' : 'File',
      submenu: [
        {
          label: zh ? '打开数据目录' : 'Open Data Folder',
          click: () => {
            if (ready?.data_dir) shell.openPath(ready.data_dir)
          },
        },
        {
          label: zh ? '备份数据目录…' : 'Back Up Data Folder…',
          click: () => {
            void backupDataDirectory()
          },
        },
        { type: 'separator' },
        { role: isMac ? 'close' : 'quit', label: zh ? (isMac ? '关闭窗口' : '退出') : isMac ? 'Close Window' : 'Quit' },
      ],
    },
    { role: 'editMenu', label: zh ? '编辑' : 'Edit' },
    { label: zh ? '视图' : 'View', submenu: view },
    { role: 'windowMenu', label: zh ? '窗口' : 'Window' },
    {
      role: 'help',
      label: zh ? '帮助' : 'Help',
      submenu: [{ label: zh ? '检查更新…' : 'Check for Updates…', click: () => checkForUpdates(true) }],
    },
  ]
  if (isMac) template.unshift({ role: 'appMenu' })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// Quitting closes the launcher's stdin so it stops the API and PostgreSQL; the app exits once the launcher has.
app.on('before-quit', (event) => {
  closeSplash()
  if (!backend || backend.exitCode !== null || backend.signalCode !== null) return
  event.preventDefault()
  if (shuttingDown) return
  shuttingDown = true
  for (const window of BrowserWindow.getAllWindows()) window.destroy()
  let killTimer = null
  const timer = setTimeout(() => {
    console.error('launcher did not stop in time; sending SIGTERM')
    try {
      backend.kill('SIGTERM')
    } catch {}
    killTimer = setTimeout(() => {
      console.error('launcher did not exit after SIGTERM; sending SIGKILL')
      try {
        backend.kill('SIGKILL')
      } catch {}
      setTimeout(() => app.exit(1), 1_000)
    }, SHUTDOWN_SIGKILL_GRACE_MS)
  }, ready ? SHUTDOWN_TIMEOUT_MS : STARTUP_SHUTDOWN_TIMEOUT_MS)
  backend.once('exit', () => {
    clearTimeout(timer)
    if (killTimer) clearTimeout(killTimer)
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
  ipcMain.handle('velocut:is-installed', (event) => (isTrustedSender(event) ? isVelocutInstalled() : false))
  ipcMain.handle('velocut:open', (event, peerPath) => (isTrustedSender(event) ? openVelocutPath(peerPath) : false))
  ipcMain.handle('velorealm:is-installed', (event) => (isTrustedSender(event) ? isVeloRealmInstalled() : false))
  ipcMain.handle('velorealm:open', (event, activityId) => {
    if (!isTrustedSender(event)) return false
    if (activityId === undefined || activityId === null || activityId === '') {
      return openVeloRealmRoot()
    }
    return openVeloRealmActivity(activityId)
  })
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission))
    })
    if (!ready) createSplashWindow()
    await backendReady
    buildMenu()
    if (!win) createWindow(startUrl())
    if (app.isPackaged) checkForUpdates(false) // unpacked dev runs carry no real version
  })
}
