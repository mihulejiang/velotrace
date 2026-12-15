"""VeloTrace desktop launcher: runs a private PostgreSQL and the API on loopback and registers the instance.

By default it opens the browser and runs until SIGINT / SIGTERM. With ``--shell`` (started by the Electron shell) it
opens no browser, writes one JSON line ``{"event": "ready", "url": ..., "data_dir": ...}`` to stdout once the API
serves or an error line if startup fails, and stops when its stdin reaches EOF (or on SIGINT / SIGTERM).

Source run (after a frontend build with ``VELOTRACE_DESKTOP=1``; PostgreSQL and libmagic come from
``desktop/vendor/`` or from ``VELOTRACE_PG_DIR`` / ``VELOTRACE_LIBMAGIC_DIR``)::

    backend/.venv/bin/python desktop/launcher.py [--shell]

Data directory, in order: ``VELOTRACE_DATA_DIR``; ``data_dir`` in ``<app data>/VeloTrace/launcher.json``;
``<app data>/VeloTrace`` (``~/Library/Application Support`` on macOS, ``%LOCALAPPDATA%`` on Windows). It holds
``pgdata/`` (the database), ``data/`` (activity files and media), ``logs/``, ``backups/`` and ``secrets.json``.

``community_heatmap_url`` in the same ``launcher.json`` (an XYZ template on loopback, such as
``http://127.0.0.1:4269/rides/{z}/{x}/{y}.png``) becomes the community heatmap preset; ``COMMUNITY_HEATMAP_PATH`` in
the environment wins.
"""

from __future__ import annotations

import base64
import errno
import getpass
import hashlib
import importlib.metadata
import importlib.util
import json
import locale
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import webbrowser
from collections.abc import Callable
from contextlib import ExitStack, suppress
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

APP_ROOT = Path(__file__).resolve().parent.parent
BACKEND_APP = APP_ROOT / "backend" / "app"
FRONTEND_DIST = APP_ROOT / "frontend" / "dist"
VENDOR_DIR = APP_ROOT / "desktop" / "vendor"

HOST = "127.0.0.1"
DEFAULT_PORT = 8080
DEFAULT_PG_PORT = 54329
PORT_SEARCH = 20
DB_USER = "velotrace"
DB_NAME = "velotrace"
BACKUPS_KEPT = 3
LOCK_WAIT_TIMEOUT = 60.0
WORKER_STOP_TIMEOUT = 30.0
STARTUP_STOP_TIMEOUT = 300.0
LAUNCHER_LOG_MAX_BYTES = 5 * 1024 * 1024
LAUNCHER_LOG_BACKUP_COUNT = 3
_URL_SECRET_RE = re.compile(r"([?&](?:ticket|token)=)[^&\s\"'<>]+", re.IGNORECASE)
EXE = ".exe" if os.name == "nt" else ""

# --------------------------------------------------------------------------- paths and settings


def platform_data_root() -> Path:
    """Return the per-user application data root."""
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    return Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))


def launcher_setting(key: str) -> str | None:
    """Read one string from ``<app data>/VeloTrace/launcher.json``, or ``None`` when absent or unreadable."""
    try:
        value = json.loads((platform_data_root() / "VeloTrace" / "launcher.json").read_text(encoding="utf-8")).get(key)
    except (OSError, ValueError, AttributeError):
        return None
    return (str(value).strip() or None) if value else None


def resolve_data_dir() -> Path:
    """Resolve the configured desktop data directory."""
    env = (os.environ.get("VELOTRACE_DATA_DIR") or "").strip()
    if env:
        return Path(env).expanduser().resolve()
    configured = launcher_setting("data_dir")
    return Path(configured).expanduser().resolve() if configured else (platform_data_root() / "VeloTrace").resolve()


def app_version() -> str:
    """Read the version from ``backend/pyproject.toml`` (source run) or the bundled ``VERSION`` file."""
    version_file = APP_ROOT / "desktop" / "VERSION"
    if version_file.is_file():
        return version_file.read_text(encoding="utf-8").strip()
    import tomllib

    with (APP_ROOT / "backend" / "pyproject.toml").open("rb") as fh:
        return str(tomllib.load(fh)["project"]["version"])


def is_strict_loopback_http_url(raw: Any) -> bool:
    """Accept only local HTTP addresses with an explicit port and no credentials."""
    if not isinstance(raw, str):
        return False
    try:
        url = urllib.parse.urlsplit(raw)
        return (
            url.scheme == "http"
            and url.hostname in ("127.0.0.1", "localhost")
            and url.port is not None
            and 1 <= url.port <= 65535
            and url.netloc.lower() == f"{url.hostname}:{url.port}"
        )
    except ValueError:
        return False


def parse_preferred_port(raw: str | None, default: int = DEFAULT_PORT) -> int:
    """Read the preferred API port, rejecting invalid configuration before startup."""
    value = (raw or "").strip() or str(default)
    error = "VELOTRACE_PORT must be an integer between 1 and 65535"
    try:
        port = int(value)
    except ValueError as exc:
        raise RuntimeError(error) from exc
    if not value.isdecimal() or not 1 <= port <= 65535:
        raise RuntimeError(error)
    return port


def pick_port(preferred: int) -> int:
    """Find an available TCP port within the configured search window."""
    end = min(65536, preferred + PORT_SEARCH)
    for port in range(preferred, end):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind((HOST, port))
            except OSError:
                continue
            return port
    raise RuntimeError(f"Ports {preferred}-{end - 1} are all taken")


def load_or_create_secrets(path: Path, *, pgdata: Path | None = None) -> dict[str, str]:
    """Per-install secrets, generated once and readable by the current user only.

    Refuses to overwrite an existing ``secrets.json`` or regenerate secrets when a PostgreSQL
    cluster already exists, because rotating ``DB_PASSWORD`` or ``FERNET_KEY`` would lock out
    the existing database and make encrypted credentials unrecoverable.
    """
    pgdata_dir = pgdata if pgdata is not None else path.parent / "pgdata"
    required = ("SECRET_KEY", "FERNET_KEY", "DB_PASSWORD")
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as err:
            raise RuntimeError(
                f"Existing secrets file {path} could not be read or parsed ({err}). "
                "Refusing to overwrite it so the existing database and encrypted credentials are not lost. "
                "Inspect file permissions/JSON or restore secrets.json from a backup."
            ) from err
        if not isinstance(data, dict) or not all(isinstance(data.get(k), str) and data[k] for k in required):
            raise RuntimeError(
                f"Existing secrets file {path} is missing required keys ({', '.join(required)}). "
                "Refusing to overwrite it so the existing database and encrypted credentials are not lost. "
                "Restore secrets.json from a backup."
            )
        return {k: data[k] for k in required}

    if (pgdata_dir / "PG_VERSION").is_file():
        raise RuntimeError(
            f"PostgreSQL cluster already exists at {pgdata_dir}, but {path} is missing. "
            "Refusing to generate new secrets that would mismatch the existing database password and encryption key. "
            "Restore secrets.json from a backup before starting VeloTrace."
        )

    data = {
        "SECRET_KEY": secrets.token_hex(32),
        "FERNET_KEY": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii"),
        "DB_PASSWORD": secrets.token_hex(32),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
    os.replace(tmp, path)
    return data


# --------------------------------------------------------------------------- bundled native pieces


def pg_bin_dir() -> Path:
    """Locate PostgreSQL tools for the launcher and shell."""
    override = (os.environ.get("VELOTRACE_PG_DIR") or "").strip()
    return (Path(override).expanduser().resolve() if override else VENDOR_DIR / "pgsql") / "bin"


def configure_libmagic() -> None:
    """Point python-magic at the bundled libmagic and its database before the backend imports it."""
    override = (os.environ.get("VELOTRACE_LIBMAGIC_DIR") or "").strip()
    root = Path(override) if override else VENDOR_DIR / "libmagic"
    lib_dir = root / ("bin" if os.name == "nt" else "lib")
    if not lib_dir.is_dir():
        return  # 源码运行且系统已装 libmagic 时走系统库
    mgc = root / "share" / "misc" / "magic.mgc"
    if mgc.is_file():
        os.environ.setdefault("MAGIC", str(mgc))
    var = "PATH" if os.name == "nt" else ("DYLD_LIBRARY_PATH" if sys.platform == "darwin" else "LD_LIBRARY_PATH")
    os.environ[var] = os.pathsep.join(p for p in (str(lib_dir), os.environ.get(var, "")) if p)
    if os.name == "nt":
        os.add_dll_directory(str(lib_dir))


# --------------------------------------------------------------------------- PostgreSQL


class Postgres:
    """A private PostgreSQL cluster in ``<data>/pgdata``, listening on loopback only."""

    def __init__(self, data_dir: Path, password: str, log_dir: Path) -> None:
        """Describe the private cluster without starting it."""
        self.bin = pg_bin_dir()
        self.pgdata = data_dir / "pgdata"
        self.password = password
        self.log_file = log_dir / "postgres.log"
        self.port = 0
        self._started = False
        self._lock = threading.Lock()

    def _run(self, tool: str, *args: str, timeout: float = 120.0, check: bool = True) -> int:
        executable = self.bin / f"{tool}{EXE}"
        kwargs: dict[str, Any] = {"args": [str(executable), *args], "timeout": timeout, "check": check}
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        return subprocess.run(**kwargs, capture_output=True).returncode

    def exists(self) -> bool:
        """Check whether initdb has initialized this cluster."""
        return (self.pgdata / "PG_VERSION").is_file()

    def init(self) -> None:
        """Initialize the local cluster with password authentication."""
        with tempfile.NamedTemporaryFile("w", delete=False, encoding="utf-8") as pw:
            pw.write(self.password)
        try:
            self._run(
                "initdb",
                "-D",
                str(self.pgdata),
                "-U",
                DB_USER,
                "--pwfile",
                pw.name,
                "-A",
                "scram-sha-256",
                "-E",
                "UTF8",
                "--no-locale",
            )
        finally:
            os.unlink(pw.name)
        with (self.pgdata / "postgresql.conf").open("a", encoding="utf-8") as conf:
            conf.write(
                "\n# VeloTrace desktop: loopback TCP only\n"
                "listen_addresses = '127.0.0.1'\n"
                "unix_socket_directories = ''\n"
            )

    def _postmaster_pid(self) -> int | None:
        """Read the postmaster's PID from the first line of its lock file."""
        try:
            with (self.pgdata / "postmaster.pid").open(encoding="utf-8") as pid_file:
                return int(pid_file.readline())
        except (OSError, ValueError):
            return None

    def start(self) -> None:
        """Start the cluster on an available loopback port and wait for readiness."""
        self.port = pick_port(DEFAULT_PG_PORT)
        self.log_file.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            # pg_ctl can time out after spawning postgres, so claim cleanup before waiting.
            was_running = self.is_running()
            prior_pid = self._postmaster_pid() if was_running else None
            self._started = True
            try:
                self._run(
                    "pg_ctl",
                    "-D",
                    str(self.pgdata),
                    "-l",
                    str(self.log_file),
                    "-o",
                    f"-p {self.port}",
                    "-w",
                    "-t",
                    "60",
                    "start",
                )
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                now_running = self.is_running()
                current_pid = self._postmaster_pid()
                if not now_running or (was_running and current_pid == prior_pid):
                    self._started = False
                raise

    def stop(self) -> None:
        """Stop a cluster started by this launcher at most once."""
        with self._lock:
            if not self._started:
                return
            self._started = False
            with suppress(subprocess.SubprocessError, OSError):
                self._stop_cluster()

    def _stop_cluster(self) -> None:
        self._run("pg_ctl", "-D", str(self.pgdata), "-m", "fast", "-w", "stop", timeout=60)

    def is_running(self) -> bool:
        """Return whether pg_ctl reports the cluster as currently running (exit code 0)."""
        if not self.exists():
            return False
        return self._run("pg_ctl", "-D", str(self.pgdata), "status", check=False, timeout=30) == 0

    def stop_stale(self) -> None:
        """A crash can leave the cluster running; stop it so the backup and the new start see a closed cluster.

        Raises:
            RuntimeError: When PostgreSQL is still running after ``pg_ctl stop`` fails, so we never
                hot-copy a live ``pgdata`` directory.
        """
        if not (self.pgdata / "postmaster.pid").exists():
            return
        try:
            self._stop_cluster()
        except (subprocess.SubprocessError, OSError) as err:
            if self.is_running():
                raise RuntimeError(
                    f"Existing PostgreSQL cluster at {self.pgdata} could not be stopped ({err}). "
                    "Aborting startup to avoid copying or corrupting a live database."
                ) from err

    def ensure_database(self) -> None:
        """Create the app database on first launch."""
        import psycopg

        conninfo = {"host": HOST, "port": self.port, "user": DB_USER, "password": self.password}
        with psycopg.connect(dbname="postgres", autocommit=True, **conninfo) as conn:
            if conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (DB_NAME,)).fetchone() is None:
                conn.execute(f'CREATE DATABASE "{DB_NAME}"')


def migrations_fingerprint(
    migrations_dir: Path | None = None, data_migrations_dir: Path | None = None, jasil_dir: Path | None = None
) -> str:
    """Hash the three startup migration trees independently of install location and timestamps."""
    if jasil_dir is None:
        with suppress(ModuleNotFoundError):
            spec = importlib.util.find_spec("jasil.migrations")
            if spec and spec.submodule_search_locations:
                jasil_dir = Path(spec.submodule_search_locations[0])
    sources = {
        "alembic": migrations_dir or BACKEND_APP / "alembic" / "versions",
        "migrations": data_migrations_dir or BACKEND_APP / "migrations",
        "jasil": jasil_dir,
    }
    digest = hashlib.sha256()
    for label, root in sources.items():
        digest.update(label.encode("utf-8") + b"\0")
        files = []
        if root is not None:
            files = sorted((path.relative_to(root).as_posix(), path) for path in root.rglob("*.py") if path.is_file())
        if label == "jasil" and not files:
            with suppress(importlib.metadata.PackageNotFoundError):
                digest.update(importlib.metadata.version("jasil").encode("utf-8"))
        for relative, path in files:
            digest.update(relative.encode("utf-8") + b"\0")
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def _read_pending_upgrade(marker: Path) -> dict[str, Any] | None:
    """Read an upgrade snapshot or a served build that predates the first snapshot."""
    try:
        pending = json.loads(marker.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return None
    if not isinstance(pending, dict) or "backup" not in pending:
        return None
    name = pending["backup"]
    if name is None:
        if pending.get("served") is not True:
            return None
    elif not isinstance(name, str) or not name.startswith("pgdata-") or Path(name).name != name:
        return None
    if pending.get("served") is True:
        version = pending.get("to_version")
        if (
            not isinstance(version, str)
            or not version.strip()
            or version == ".."
            or "\\" in version
            or "\0" in version
            or Path(version).name != version
        ):
            return None
    return pending


def _launcher_state_identity(state_file: Path, *, recording: bool = False) -> tuple[int | None, int | None]:
    """Identify a publication even when an older launcher writes the same version again."""
    try:
        info = state_file.stat()
    except FileNotFoundError:
        return None, None
    # A rewrite in the same filesystem clock tick can otherwise retain both the mtime and the inode.
    if recording and abs(time.time_ns() - info.st_mtime_ns) < 2_000_000_000:
        os.utime(state_file, ns=(info.st_atime_ns, info.st_mtime_ns - 1_000_000_000))
        info = state_file.stat()
    return info.st_mtime_ns, info.st_ino


def mark_pending_upgrade_served(data_dir: Path, version: str, *, migrations_digest: str | None = None) -> None:
    """Remember which build can accept new rides while data migrations remain pending."""
    marker = data_dir / "backups" / ".pending-upgrade.json"
    pending = _read_pending_upgrade(marker)
    if pending is None:
        marker.parent.mkdir(parents=True, exist_ok=True)
        mtime_ns, ino = _launcher_state_identity(data_dir / "launcher-state.json", recording=True)
        pending = {
            "from_version": None,
            "from_migrations": None,
            "state_mtime_ns": mtime_ns,
            "state_ino": ino,
            "backup": None,
        }
    pending.update(served=True, to_version=version, to_migrations=migrations_digest)
    _write_private_json(marker, pending)


def backup_before_upgrade(data_dir: Path, pgdata: Path, version: str, *, migrations_digest: str | None = None) -> None:
    """Copy the closed cluster before a version or migration change."""
    if not (pgdata / "PG_VERSION").is_file():
        return
    state_file = data_dir / "launcher-state.json"
    try:
        state = json.loads(state_file.read_text(encoding="utf-8"))
        last_version = state.get("version")
        last_migrations = state.get("migrations")
    except (OSError, ValueError, AttributeError):
        last_version = last_migrations = None
    changed = last_version != version or (migrations_digest is not None and last_migrations != migrations_digest)

    backups = data_dir / "backups"
    marker = backups / ".pending-upgrade.json"
    pending = _read_pending_upgrade(marker)
    protected = backups / pending["backup"] if pending and pending["backup"] is not None else None
    original_backup = None
    snapshot_version = last_version if changed else None
    if pending and pending.get("from_version") == last_version and pending.get("from_migrations") == last_migrations:
        if protected is not None and (protected / "PG_VERSION").is_file():
            original_backup = protected.name
        same_publication = "state_mtime_ns" not in pending or _launcher_state_identity(state_file) == (
            pending["state_mtime_ns"],
            pending.get("state_ino"),
        )
        if same_publication and pending.get("served") is True:
            if pending["to_version"] == version and pending.get("to_migrations") == migrations_digest:
                return
            snapshot_version = pending["to_version"]
        elif same_publication and original_backup:
            # Interrupted starts can leave a dirty cluster. Keep the clean snapshot across retries.
            return
    if not snapshot_version:
        return

    backups.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    backup = backups / f"pgdata-{snapshot_version}-{stamp}"
    shutil.copytree(pgdata, backup)
    # copytree preserves the source directory's mtime, which can predate every other backup.
    now = time.time()
    os.utime(backup, (now, now))
    existing = [p for p in backups.iterdir() if p.name.startswith("pgdata-")]
    existing.sort(key=lambda p: (p == backup, p == protected, p.stat().st_mtime))
    for old in existing[:-BACKUPS_KEPT]:
        shutil.rmtree(old, ignore_errors=True)
    mtime_ns, ino = _launcher_state_identity(state_file, recording=True)
    _write_private_json(
        marker,
        {
            "from_version": last_version,
            "from_migrations": last_migrations,
            "state_mtime_ns": mtime_ns,
            "state_ino": ino,
            "to_version": version,
            "to_migrations": migrations_digest,
            "backup": original_backup or backup.name,
            "served": False,
        },
    )


def _write_private_json(path: Path, data: dict[str, Any]) -> None:
    """Atomically replace a file using a private (0600) temporary file in the same directory."""
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(data, stream, indent=2)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def data_migrations_complete() -> bool:
    """Return True only when no executable data migration remains pending."""
    import core.database as core_database
    import migrations.crud as migrations_crud
    import migrations.utils as migrations_utils

    with core_database.SessionLocal() as db:
        pending = migrations_crud.get_migrations_not_executed(db)
        return not any(item.id in migrations_utils._SYNC_MIGRATIONS for item in pending)


def record_started_version(data_dir: Path, version: str, *, migrations_digest: str | None = None) -> None:
    """Record successful startup only after PostgreSQL and migrations succeed."""
    state = {"version": version}
    if migrations_digest is not None:
        state["migrations"] = migrations_digest
    _write_private_json(data_dir / "launcher-state.json", state)
    (data_dir / "backups" / ".pending-upgrade.json").unlink(missing_ok=True)


# --------------------------------------------------------------------------- local account


def local_identity() -> tuple[str, str]:
    """Return the display name and username of the desktop account, taken from the computer's user."""
    login = getpass.getuser()
    username = re.sub(r"[^a-zA-Z0-9._-]", "", login)[:250] or "rider"
    name = login
    if sys.platform != "win32":
        import pwd

        with suppress(KeyError):
            name = pwd.getpwnam(login).pw_gecos.split(",")[0].strip() or login
    return name[:250], username


def system_language() -> str:
    """Return the computer's preferred language as a VeloTrace language tag (unknown tags fall back to English)."""
    tag = ""
    if sys.platform == "darwin":
        result = subprocess.run(
            ["/usr/bin/defaults", "read", "-g", "AppleLanguages"], capture_output=True, text=True, check=False
        )
        match = re.search(r'"?([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)"?', result.stdout.strip().lstrip("("))
        tag = match.group(1) if match else ""
    else:
        tag = (locale.getlocale()[0] or "").replace("_", "-")
    lowered = tag.lower()
    if lowered.startswith("zh"):
        return "zh-Hant" if any(part in lowered for part in ("hant", "-tw", "-hk", "-mo")) else "zh-Hans"
    if lowered.startswith("pt"):
        return "pt-PT"
    return lowered.split("-")[0] or "en"


# CLDR Windows timezone key name -> canonical IANA timezone identifier (territory "001" defaults).
_WINDOWS_TO_IANA: dict[str, str] = {
    "Afghanistan Standard Time": "Asia/Kabul",
    "Alaskan Standard Time": "America/Anchorage",
    "Aleutian Standard Time": "America/Adak",
    "Altai Standard Time": "Asia/Barnaul",
    "Arab Standard Time": "Asia/Riyadh",
    "Arabian Standard Time": "Asia/Dubai",
    "Arabic Standard Time": "Asia/Baghdad",
    "Argentina Standard Time": "America/Buenos_Aires",
    "Astrakhan Standard Time": "Europe/Astrakhan",
    "Atlantic Standard Time": "America/Halifax",
    "AUS Central Standard Time": "Australia/Darwin",
    "Aus Central W. Standard Time": "Australia/Eucla",
    "AUS Eastern Standard Time": "Australia/Sydney",
    "Azerbaijan Standard Time": "Asia/Baku",
    "Azores Standard Time": "Atlantic/Azores",
    "Bahia Standard Time": "America/Bahia",
    "Bangladesh Standard Time": "Asia/Dhaka",
    "Belarus Standard Time": "Europe/Minsk",
    "Bougainville Standard Time": "Pacific/Bougainville",
    "Canada Central Standard Time": "America/Regina",
    "Cape Verde Standard Time": "Atlantic/Cape_Verde",
    "Caucasus Standard Time": "Asia/Yerevan",
    "Cen. Australia Standard Time": "Australia/Adelaide",
    "Central America Standard Time": "America/Guatemala",
    "Central Asia Standard Time": "Asia/Bishkek",
    "Central Brazilian Standard Time": "America/Cuiaba",
    "Central Europe Standard Time": "Europe/Budapest",
    "Central European Standard Time": "Europe/Warsaw",
    "Central Pacific Standard Time": "Pacific/Guadalcanal",
    "Central Standard Time": "America/Chicago",
    "Central Standard Time (Mexico)": "America/Mexico_City",
    "Chatham Islands Standard Time": "Pacific/Chatham",
    "China Standard Time": "Asia/Shanghai",
    "Cuba Standard Time": "America/Havana",
    "Dateline Standard Time": "Etc/GMT+12",
    "E. Africa Standard Time": "Africa/Nairobi",
    "E. Australia Standard Time": "Australia/Brisbane",
    "E. Europe Standard Time": "Europe/Chisinau",
    "E. South America Standard Time": "America/Sao_Paulo",
    "Easter Island Standard Time": "Pacific/Easter",
    "Eastern Standard Time": "America/New_York",
    "Eastern Standard Time (Mexico)": "America/Cancun",
    "Egypt Standard Time": "Africa/Cairo",
    "Ekaterinburg Standard Time": "Asia/Yekaterinburg",
    "Fiji Standard Time": "Pacific/Fiji",
    "FLE Standard Time": "Europe/Kiev",
    "Georgian Standard Time": "Asia/Tbilisi",
    "GMT Standard Time": "Europe/London",
    "Greenland Standard Time": "America/Godthab",
    "Greenwich Standard Time": "Atlantic/Reykjavik",
    "GTB Standard Time": "Europe/Bucharest",
    "Haiti Standard Time": "America/Port-au-Prince",
    "Hawaiian Standard Time": "Pacific/Honolulu",
    "India Standard Time": "Asia/Kolkata",
    "Iran Standard Time": "Asia/Tehran",
    "Israel Standard Time": "Asia/Jerusalem",
    "Jordan Standard Time": "Asia/Amman",
    "Kaliningrad Standard Time": "Europe/Kaliningrad",
    "Korea Standard Time": "Asia/Seoul",
    "Libya Standard Time": "Africa/Tripoli",
    "Line Islands Standard Time": "Pacific/Kiritimati",
    "Lord Howe Standard Time": "Australia/Lord_Howe",
    "Magadan Standard Time": "Asia/Magadan",
    "Magallanes Standard Time": "America/Punta_Arenas",
    "Marquesas Standard Time": "Pacific/Marquesas",
    "Mauritius Standard Time": "Indian/Mauritius",
    "Middle East Standard Time": "Asia/Beirut",
    "Montevideo Standard Time": "America/Montevideo",
    "Morocco Standard Time": "Africa/Casablanca",
    "Mountain Standard Time": "America/Denver",
    "Mountain Standard Time (Mexico)": "America/Mazatlan",
    "Myanmar Standard Time": "Asia/Rangoon",
    "N. Central Asia Standard Time": "Asia/Novosibirsk",
    "Namibia Standard Time": "Africa/Windhoek",
    "Nepal Standard Time": "Asia/Katmandu",
    "New Zealand Standard Time": "Pacific/Auckland",
    "Newfoundland Standard Time": "America/St_Johns",
    "Norfolk Standard Time": "Pacific/Norfolk",
    "North Asia East Standard Time": "Asia/Irkutsk",
    "North Asia Standard Time": "Asia/Krasnoyarsk",
    "North Korea Standard Time": "Asia/Pyongyang",
    "Omsk Standard Time": "Asia/Omsk",
    "Pacific SA Standard Time": "America/Santiago",
    "Pacific Standard Time": "America/Los_Angeles",
    "Pacific Standard Time (Mexico)": "America/Tijuana",
    "Pakistan Standard Time": "Asia/Karachi",
    "Paraguay Standard Time": "America/Asuncion",
    "Qyzylorda Standard Time": "Asia/Qyzylorda",
    "Romance Standard Time": "Europe/Paris",
    "Russia Time Zone 3": "Europe/Samara",
    "Russia Time Zone 10": "Asia/Srednekolymsk",
    "Russia Time Zone 11": "Asia/Kamchatka",
    "Russian Standard Time": "Europe/Moscow",
    "SA Eastern Standard Time": "America/Cayenne",
    "SA Pacific Standard Time": "America/Bogota",
    "SA Western Standard Time": "America/La_Paz",
    "Saint Pierre Standard Time": "America/Miquelon",
    "Sakhalin Standard Time": "Asia/Sakhalin",
    "Samoa Standard Time": "Pacific/Apia",
    "Sao Tome Standard Time": "Africa/Sao_Tome",
    "Saratov Standard Time": "Europe/Saratov",
    "SE Asia Standard Time": "Asia/Bangkok",
    "Singapore Standard Time": "Asia/Singapore",
    "South Africa Standard Time": "Africa/Johannesburg",
    "South Sudan Standard Time": "Africa/Juba",
    "Sri Lanka Standard Time": "Asia/Colombo",
    "Sudan Standard Time": "Africa/Khartoum",
    "Syria Standard Time": "Asia/Damascus",
    "Taipei Standard Time": "Asia/Taipei",
    "Tasmania Standard Time": "Australia/Hobart",
    "Tocantins Standard Time": "America/Araguaina",
    "Tokyo Standard Time": "Asia/Tokyo",
    "Tomsk Standard Time": "Asia/Tomsk",
    "Tonga Standard Time": "Pacific/Tongatapu",
    "Transbaikal Standard Time": "Asia/Chita",
    "Turkey Standard Time": "Europe/Istanbul",
    "Turks And Caicos Standard Time": "America/Grand_Turk",
    "Ulaanbaatar Standard Time": "Asia/Ulaanbaatar",
    "US Eastern Standard Time": "America/Indianapolis",
    "US Mountain Standard Time": "America/Phoenix",
    "UTC": "UTC",
    "UTC+12": "Etc/GMT-12",
    "UTC+13": "Etc/GMT-13",
    "UTC-02": "Etc/GMT+2",
    "UTC-08": "Etc/GMT+8",
    "UTC-09": "Etc/GMT+9",
    "UTC-11": "Etc/GMT+11",
    "Venezuela Standard Time": "America/Caracas",
    "Vladivostok Standard Time": "Asia/Vladivostok",
    "Volgograd Standard Time": "Europe/Volgograd",
    "W. Australia Standard Time": "Australia/Perth",
    "W. Central Africa Standard Time": "Africa/Lagos",
    "W. Europe Standard Time": "Europe/Berlin",
    "W. Mongolia Standard Time": "Asia/Hovd",
    "West Asia Standard Time": "Asia/Tashkent",
    "West Bank Standard Time": "Asia/Hebron",
    "West Pacific Standard Time": "Pacific/Port_Moresby",
    "Yakutsk Standard Time": "Asia/Yakutsk",
    "Yukon Standard Time": "America/Whitehorse",
}


def _validate_iana_timezone(name: str | None) -> str | None:
    """Return ``name`` when it is a valid IANA timezone name, else ``None``."""
    candidate = (name or "").strip()
    if not candidate:
        return None
    try:
        ZoneInfo(candidate)
        return candidate
    except (ZoneInfoNotFoundError, ValueError):
        # On Windows without tzdata installed, available_timezones() is empty;
        # still trust canonical entries from _WINDOWS_TO_IANA in that case.
        if not available_timezones() and candidate in _WINDOWS_TO_IANA.values():
            return candidate
        return None


def _windows_timezone_key_name() -> str | None:
    """Read the Windows TimeZoneKeyName from the registry, falling back to ``tzutil /g``."""
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\TimeZoneInformation") as key:
            value, _ = winreg.QueryValueEx(key, "TimeZoneKeyName")
            if isinstance(value, str) and value.strip():
                return value.strip()
    except (ImportError, OSError):
        pass
    try:
        tzutil = Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / "tzutil.exe"
        kwargs: dict[str, Any] = {"args": [str(tzutil), "/g"]}
        creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if creation_flags:
            kwargs["creationflags"] = creation_flags
        result = subprocess.run(**kwargs, capture_output=True, text=True, check=False, timeout=5)
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def system_timezone() -> str | None:
    """Return the computer's IANA timezone, or None when it cannot be read."""
    if sys.platform == "win32":
        tz_info = datetime.now().astimezone().tzinfo
        direct_key = getattr(tz_info, "key", None)
        if isinstance(direct_key, str):
            resolved = _validate_iana_timezone(direct_key)
            if resolved:
                return resolved
        win_key = _windows_timezone_key_name()
        if not win_key:
            return None
        cleaned = win_key.removesuffix("_dstoff").strip()
        mapped = _WINDOWS_TO_IANA.get(cleaned)
        if mapped:
            return _validate_iana_timezone(mapped)
        return _validate_iana_timezone(cleaned)
    try:
        target = os.readlink("/etc/localtime")
    except OSError:
        return None
    return target.split("zoneinfo/", 1)[1] if "zoneinfo/" in target else None


# --------------------------------------------------------------------------- process lifecycle


class _RotatingLogStream:
    """Rotate launcher logs and redact WebSocket tickets and onboarding tokens."""

    def __init__(
        self,
        path: Path,
        *,
        max_bytes: int = LAUNCHER_LOG_MAX_BYTES,
        backup_count: int = LAUNCHER_LOG_BACKUP_COUNT,
    ) -> None:
        self.path = path
        self.max_bytes = max_bytes
        self.backup_count = backup_count
        self._lock = threading.Lock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._stream = self._open_stream()
        self._maybe_rotate()

    def _open_stream(self) -> Any:
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            if os.name != "nt":
                os.fchmod(fd, 0o600)  # Also restrict an existing log before it can rotate.
            return os.fdopen(fd, "a", encoding="utf-8", buffering=1)
        except OSError:
            os.close(fd)
            raise

    def _rotate(self) -> None:
        self._stream.close()
        try:
            for idx in range(self.backup_count - 1, 0, -1):
                src = self.path.with_name(f"{self.path.name}.{idx}")
                dst = self.path.with_name(f"{self.path.name}.{idx + 1}")
                if src.exists():
                    os.replace(src, dst)
            if self.backup_count > 0 and self.path.exists():
                os.replace(self.path, self.path.with_name(f"{self.path.name}.1"))
        except OSError:
            pass
        finally:
            self._stream = self._open_stream()

    def _maybe_rotate(self, incoming_bytes: int = 0) -> None:
        try:
            size = self.path.stat().st_size
        except OSError:
            size = 0
        if size > 0 and size + incoming_bytes >= self.max_bytes:
            self._rotate()

    def write(self, text: str) -> int:
        if not text:
            return 0
        sanitized = _URL_SECRET_RE.sub(r"\1[REDACTED]", text)
        incoming = len(sanitized.encode("utf-8"))
        with self._lock:
            self._maybe_rotate(incoming)
            written = self._stream.write(sanitized)
            self._stream.flush()
            return written

    def writelines(self, lines: Any) -> None:
        for line in lines:
            self.write(line)

    def flush(self) -> None:
        with self._lock:
            self._stream.flush()

    def isatty(self) -> bool:
        return False

    @property
    def encoding(self) -> str:
        return "utf-8"

    def close(self) -> None:
        with self._lock:
            self._stream.close()


def redirect_output(log_dir: Path) -> None:
    """Redirect non-interactive output to a rotating private log."""
    if sys.stdout is not None and sys.stderr is not None and sys.stdout.isatty():
        return
    log_dir.mkdir(parents=True, exist_ok=True)
    # Kept open for the life of the process to replace stdout and stderr.
    stream = _RotatingLogStream(log_dir / "launcher.log")
    sys.stdout = stream  # type: ignore[assignment]
    sys.stderr = stream  # type: ignore[assignment]


def install_signal_handlers(stop: threading.Event) -> None:
    """Request an orderly shutdown on termination or interrupt."""

    def _handler(_signum: int, _frame: Any) -> None:
        stop.set()

    for sig in (signal.SIGTERM, signal.SIGINT):
        with suppress(ValueError, OSError):
            signal.signal(sig, _handler)


def stop_on_stdin_eof(stdin: Any, stop: threading.Event) -> None:
    """Set ``stop`` once the parent closes our stdin (the Electron shell does on quit, Windows included)."""

    def _watch() -> None:
        try:
            while stdin.read(65536):
                pass
        finally:
            stop.set()

    threading.Thread(target=_watch, name="velotrace-stdin", daemon=True).start()


def announce_ready(
    stdout: Any,
    url: str,
    data_dir: Path,
    *,
    pg_port: int | None = None,
    pg_bin: Path | None = None,
) -> None:
    """Tell the Electron shell where the UI is: the only line written to the original stdout."""
    payload: dict[str, Any] = {"event": "ready", "url": url, "data_dir": str(data_dir)}
    if pg_port is not None:
        payload["pg_port"] = pg_port
    if pg_bin is not None:
        payload["pg_bin"] = str(pg_bin)
    stdout.write(json.dumps(payload) + "\n")
    stdout.flush()


def _log(message: str) -> None:
    sys.stdout.write(message + "\n")
    sys.stdout.flush()


def _try_launcher_lock(fd: int) -> bool:
    """Claim the registry or data directory until the lock file is closed, or return False on contention."""
    try:
        if sys.platform == "win32":
            import msvcrt

            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as err:
        if err.errno in (errno.EAGAIN, errno.EACCES):
            return False
        raise
    return True


ShellReady = Callable[[str, Path, int | None, Path], None]


def _handover(
    existing: dict[str, Any] | None, data_dir: Path, shell_ready: ShellReady | None, *, waiting: bool
) -> bool:
    """Restrict handover to the matching directory only when waiting for the data lock."""
    if not existing or not is_strict_loopback_http_url(existing.get("url")):
        return False
    directory = existing.get("data_dir")
    if isinstance(directory, str) and directory.strip():
        try:
            existing_dir = Path(directory).expanduser().resolve()
        except (OSError, RuntimeError, ValueError):
            return False
        if waiting and existing_dir != data_dir:
            return False
    elif waiting and "data_dir" in existing:
        return False
    else:
        existing_dir = data_dir
    if shell_ready is not None:
        port = existing.get("pg_port")
        pg_port = port if isinstance(port, int) and not isinstance(port, bool) and port > 0 else None
        shell_ready(existing["url"], existing_dir, pg_port, pg_bin_dir())
    else:
        webbrowser.open(existing["url"])
    return True


def main(argv: list[str] | None = None) -> int:
    """Hand over to a running instance or manage a private database and API until shutdown."""
    args = list(sys.argv[1:] if argv is None else argv)
    if "--shell" not in args:
        return _run(None)

    # Keep the original pipe even when startup redirects logging to a file.
    shell_stdout = sys.stdout
    ready_announced = False

    def shell_ready(url: str, data_dir: Path, pg_port: int | None, pg_bin: Path) -> None:
        nonlocal ready_announced
        announce_ready(shell_stdout, url, data_dir, pg_port=pg_port, pg_bin=pg_bin)
        ready_announced = True

    try:
        return _run(shell_ready)
    except Exception as err:
        if not ready_announced:
            message = _URL_SECRET_RE.sub(r"\1[REDACTED]", str(err))
            shell_stdout.write(json.dumps({"event": "error", "message": message}) + "\n")
            shell_stdout.flush()
        raise


def _run(shell_ready: ShellReady | None) -> int:
    sys.path.insert(0, str(BACKEND_APP))
    import core.instance_registry as core_instance_registry  # reads no settings: env is not ready yet

    stop = threading.Event()
    install_signal_handlers(stop)
    if shell_ready is not None:
        stop_on_stdin_eof(sys.stdin, stop)
    data_dir = resolve_data_dir()
    reg_dir = core_instance_registry.registry_dir()
    reg_dir.mkdir(parents=True, exist_ok=True)
    with ExitStack() as cleanup:
        # All launchers claim the registry first and release both locks only after PostgreSQL stops.
        registry_lock = reg_dir / "velotrace.lock"
        data_lock = data_dir / "launcher.lock"
        deadline = time.monotonic() + LOCK_WAIT_TIMEOUT
        for lock_path in (registry_lock, data_lock):
            lock = cleanup.enter_context(lock_path.open("a+b"))
            lock.seek(0)
            while not stop.is_set():
                if _try_launcher_lock(lock.fileno()):
                    break
                existing = core_instance_registry.read_instance("velotrace")
                # Only the shell needs the desktop fields added just after the core record is written.
                if (
                    shell_ready is not None
                    and lock_path == registry_lock
                    and existing
                    and "data_dir" not in existing
                    and "pg_port" not in existing
                ):
                    existing = None
                if stop.is_set() or _handover(existing, data_dir, shell_ready, waiting=lock_path == data_lock):
                    return 0
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise RuntimeError(f"Timed out waiting for {lock_path}")
                stop.wait(min(0.2, remaining))
            else:
                return 0

            if lock_path == registry_lock:
                existing = core_instance_registry.read_instance("velotrace")
                if stop.is_set() or _handover(existing, data_dir, shell_ready, waiting=False):
                    return 0
                # Reusing the old HTTP port would make a crashed launcher's record appear healthy again.
                if existing is None:
                    (reg_dir / "velotrace.json").unlink(missing_ok=True)
                data_dir.mkdir(parents=True, exist_ok=True)

        log_dir = data_dir / "logs"
        redirect_output(log_dir)
        preferred_port = parse_preferred_port(os.environ.get("VELOTRACE_PORT"))
        version = app_version()
        migrations_digest = migrations_fingerprint()
        secret_values = load_or_create_secrets(data_dir / "secrets.json", pgdata=data_dir / "pgdata")

        if stop.is_set():
            return 0
        pg = Postgres(data_dir, secret_values["DB_PASSWORD"], log_dir)
        pg.stop_stale()
        backup_before_upgrade(data_dir, pg.pgdata, version, migrations_digest=migrations_digest)
        if not pg.exists():
            pg.init()
        if stop.is_set():
            return 0
        cleanup.callback(pg.stop)
        pg.start()
        if stop.is_set():
            return 0
        pg.ensure_database()
        port = pick_port(preferred_port)
        url = f"http://{HOST}:{port}"
        os.environ.update(
            {
                "DESKTOP_MODE": "true",
                "ENVIRONMENT": "production",
                "VELOTRACE_HOST": url,
                "DB_HOST": HOST,
                "DB_PORT": str(pg.port),
                "DB_USER": DB_USER,
                "DB_PASSWORD": secret_values["DB_PASSWORD"],
                "DB_DATABASE": DB_NAME,
                "SECRET_KEY": secret_values["SECRET_KEY"],
                "FERNET_KEY": secret_values["FERNET_KEY"],
                "BACKEND_DIR": str(BACKEND_APP),
                "FRONTEND_DIR": str(FRONTEND_DIST),
                "DATA_DIR": str(data_dir / "data"),
                "LOGS_DIR": str(log_dir),
            }
        )
        community_heatmap = launcher_setting("community_heatmap_url")
        if community_heatmap:
            os.environ.setdefault("COMMUNITY_HEATMAP_PATH", community_heatmap)
        configure_libmagic()

        import uvicorn

        # Keep a relative registry override pointing at the directory we locked.
        if not reg_dir.is_absolute():
            os.environ["VELO_REGISTRY_DIR"] = str(reg_dir.resolve())
        os.chdir(BACKEND_APP)  # alembic.ini and migrations resolve relative to the backend folder

        import main as backend_main

        if stop.is_set():
            return 0
        server = uvicorn.Server(
            uvicorn.Config(backend_main.app, host=HOST, port=port, log_level="info", access_log=False)
        )
        worker = threading.Thread(target=server.run, name="velotrace-api", daemon=True)
        worker.start()
        version_checked = False

        def record_version_if_migrated() -> bool:
            # A migration may return normally after a partial failure and retry at the next startup.
            try:
                complete = data_migrations_complete()
            except Exception as err:
                _log(f"Could not verify data migrations ({err}). Keeping the pre-upgrade backup protected.")
                return False
            if not complete:
                _log("Data migrations remain pending. Keeping the pre-upgrade backup protected.")
                return False
            record_started_version(data_dir, version, migrations_digest=migrations_digest)
            return True

        @cleanup.callback
        def stop_api() -> None:
            server.should_exit = True
            worker.join(timeout=WORKER_STOP_TIMEOUT if server.started else STARTUP_STOP_TIMEOUT)
            if worker.is_alive():
                raise RuntimeError("VeloTrace API worker did not stop before database shutdown")
            if server.started and not version_checked:
                record_version_if_migrated()

        while not server.started:
            if stop.is_set():
                server.should_exit = True
                break
            if not worker.is_alive():
                raise RuntimeError("VeloTrace API failed to start; see logs/launcher.log")
            stop.wait(0.2)
        if stop.is_set():
            return 0

        version_recorded = record_version_if_migrated()
        version_checked = True
        _log(f"VeloTrace {version} listening on {url} (data: {data_dir})")
        import modules.auth.onboarding.scheduled_jobs as onboarding_scheduled_jobs

        # First run: the desktop app has no setup or sign-in, so create its only account from this computer's user.
        try:
            name, username = local_identity()
            if onboarding_scheduled_jobs.create_desktop_owner_if_needed(
                name, username, system_language(), system_timezone()
            ):
                _log("First run: created the local account")
        except Exception as err:  # The setup page below handles a failed automatic account creation.
            _log(f"First run: could not create the local account ({err}); opening the setup page")
        # Fallback should the account still be missing: the setup page, with a fresh token filled in.
        setup_token = onboarding_scheduled_jobs.issue_onboarding_token_if_needed()
        start_url = f"{url}/onboarding?token={urllib.parse.quote(setup_token)}" if setup_token else url
        if setup_token:
            _log(f"First run: finish setup at {start_url}")

        if stop.is_set():
            return 0
        if not version_recorded:
            mark_pending_upgrade_served(data_dir, version, migrations_digest=migrations_digest)
        reg_path = core_instance_registry.write_instance(
            "velotrace",
            url=url,
            health_url=f"{url}/api/v1/desktop/status",
            version=version,
            started_at=datetime.now().astimezone().isoformat(timespec="seconds"),
        )
        cleanup.callback(core_instance_registry.remove_instance, "velotrace")
        record = json.loads(reg_path.read_text(encoding="utf-8"))
        record.update(data_dir=str(data_dir), pg_port=pg.port)
        _write_private_json(reg_path, record)
        if stop.is_set():
            return 0
        if shell_ready is not None:
            shell_ready(start_url, data_dir, pg.port, pg.bin)
        else:
            webbrowser.open(start_url)
        while not stop.wait(0.5) and worker.is_alive():
            pass
    # Non-zero when the API died on its own, so the shell does not take it for a handover to a running instance.
    return 0 if stop.is_set() else 1


if __name__ == "__main__":
    raise SystemExit(main())
