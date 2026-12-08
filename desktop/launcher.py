"""VeloTrace desktop launcher: runs a private PostgreSQL and the API on loopback and registers the instance.

By default it opens the browser and runs until SIGINT / SIGTERM. With ``--shell`` (started by the Electron shell) it
opens no browser, writes one JSON line ``{"event": "ready", "url": ..., "data_dir": ...}`` to stdout once the API
serves, and stops when its stdin reaches EOF (or on SIGINT / SIGTERM).

Source run (after a frontend build with ``VELOTRACE_DESKTOP=1``; PostgreSQL and libmagic come from
``desktop/vendor/`` or from ``VELOTRACE_PG_DIR`` / ``VELOTRACE_LIBMAGIC_DIR``)::

    backend/.venv/bin/python desktop/launcher.py [--shell]

Data directory, in order: ``VELOTRACE_DATA_DIR``; ``data_dir`` in ``<app data>/VeloTrace/launcher.json``;
``<app data>/VeloTrace`` (``~/Library/Application Support`` on macOS, ``%LOCALAPPDATA%`` on Windows). It holds
``pgdata/`` (the database), ``data/`` (activity files and media), ``logs/``, ``backups/`` and ``secrets.json``.
"""

from __future__ import annotations

import base64
import getpass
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
from datetime import datetime
from pathlib import Path
from typing import Any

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
LAUNCHER_LOG_MAX_BYTES = 5 * 1024 * 1024
LAUNCHER_LOG_BACKUP_COUNT = 3
_TICKET_RE = re.compile(r"([?&]ticket=)[^&\s\"'<>]+", re.IGNORECASE)
EXE = ".exe" if os.name == "nt" else ""

# --------------------------------------------------------------------------- paths and settings


def platform_data_root() -> Path:
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    return Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))


def resolve_data_dir() -> Path:
    env = (os.environ.get("VELOTRACE_DATA_DIR") or "").strip()
    if env:
        return Path(env).expanduser().resolve()
    settings_dir = platform_data_root() / "VeloTrace"
    try:
        configured = json.loads((settings_dir / "launcher.json").read_text(encoding="utf-8")).get("data_dir")
    except (OSError, ValueError, AttributeError):
        configured = None
    return Path(str(configured)).expanduser().resolve() if configured else settings_dir.resolve()


def app_version() -> str:
    """Read the version from ``backend/pyproject.toml`` (source run) or the bundled ``VERSION`` file."""
    version_file = APP_ROOT / "desktop" / "VERSION"
    if version_file.is_file():
        return version_file.read_text(encoding="utf-8").strip()
    import tomllib

    with (APP_ROOT / "backend" / "pyproject.toml").open("rb") as fh:
        return str(tomllib.load(fh)["project"]["version"])


def pick_port(preferred: int) -> int:
    for port in range(preferred, preferred + PORT_SEARCH):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind((HOST, port))
            except OSError:
                continue
            return port
    raise RuntimeError(f"Ports {preferred}-{preferred + PORT_SEARCH - 1} are all taken")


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
    override = (os.environ.get("VELOTRACE_PG_DIR") or "").strip()
    return (Path(override) if override else VENDOR_DIR / "pgsql") / "bin"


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
        self.bin = pg_bin_dir()
        self.pgdata = data_dir / "pgdata"
        self.password = password
        self.log_file = log_dir / "postgres.log"
        self.port = 0

    def _run(self, *args: str, timeout: float = 120.0) -> None:
        kwargs: dict[str, Any] = {}
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        subprocess.run(args, check=True, timeout=timeout, capture_output=True, **kwargs)

    def exists(self) -> bool:
        return (self.pgdata / "PG_VERSION").is_file()

    def init(self) -> None:
        with tempfile.NamedTemporaryFile("w", delete=False, encoding="utf-8") as pw:
            pw.write(self.password)
        try:
            self._run(
                str(self.bin / f"initdb{EXE}"),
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

    def start(self) -> None:
        self.port = pick_port(DEFAULT_PG_PORT)
        self.log_file.parent.mkdir(parents=True, exist_ok=True)
        self._run(
            str(self.bin / f"pg_ctl{EXE}"),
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

    def stop(self) -> None:
        if self.exists():
            try:
                self._run(
                    str(self.bin / f"pg_ctl{EXE}"), "-D", str(self.pgdata), "-m", "fast", "-w", "stop", timeout=60
                )
            except (subprocess.SubprocessError, OSError):
                pass

    def is_running(self) -> bool:
        """Return whether pg_ctl reports the cluster as currently running (exit code 0)."""
        if not self.exists():
            return False
        kwargs: dict[str, Any] = {}
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        result = subprocess.run(
            [str(self.bin / f"pg_ctl{EXE}"), "-D", str(self.pgdata), "status"],
            check=False,
            timeout=30,
            capture_output=True,
            **kwargs,
        )
        return result.returncode == 0

    def stop_stale(self) -> None:
        """A crash can leave the cluster running; stop it so the backup and the new start see a closed cluster.

        Raises:
            RuntimeError: When PostgreSQL is still running after ``pg_ctl stop`` fails, so we never
                hot-copy a live ``pgdata`` directory.
        """
        if not (self.pgdata / "postmaster.pid").exists():
            return
        try:
            self._run(
                str(self.bin / f"pg_ctl{EXE}"), "-D", str(self.pgdata), "-m", "fast", "-w", "stop", timeout=60
            )
        except (subprocess.SubprocessError, OSError) as err:
            if self.is_running():
                raise RuntimeError(
                    f"Existing PostgreSQL cluster at {self.pgdata} could not be stopped ({err}). "
                    "Aborting startup to avoid copying or corrupting a live database."
                ) from err

    def ensure_database(self) -> None:
        import psycopg

        conninfo = {"host": HOST, "port": self.port, "user": DB_USER, "password": self.password}
        with psycopg.connect(dbname="postgres", autocommit=True, **conninfo) as conn:
            if conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (DB_NAME,)).fetchone() is None:
                conn.execute(f'CREATE DATABASE "{DB_NAME}"')


def backup_before_upgrade(data_dir: Path, pgdata: Path, version: str) -> None:
    """Copy the closed cluster before a new version starts (its migrations run at API start)."""
    state_file = data_dir / "launcher-state.json"
    try:
        last = json.loads(state_file.read_text(encoding="utf-8")).get("version")
    except (OSError, ValueError, AttributeError):
        last = None
    if last and last != version and (pgdata / "PG_VERSION").is_file():
        backups = data_dir / "backups"
        backups.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        shutil.copytree(pgdata, backups / f"pgdata-{last}-{stamp}")
        existing = [p for p in backups.iterdir() if p.name.startswith("pgdata-")]
        existing.sort(key=lambda p: p.stat().st_mtime)
        for old in existing[:-BACKUPS_KEPT]:
            shutil.rmtree(old, ignore_errors=True)


def record_started_version(data_dir: Path, version: str) -> None:
    """Record ``version`` in ``launcher-state.json`` atomically after PostgreSQL and migrations succeed."""
    state_file = data_dir / "launcher-state.json"
    tmp = state_file.with_name(state_file.name + ".tmp")
    tmp.write_text(json.dumps({"version": version}), encoding="utf-8")
    os.replace(tmp, state_file)


# --------------------------------------------------------------------------- local account


def local_identity() -> tuple[str, str]:
    """Return the display name and username of the desktop account, taken from the computer's user."""
    login = getpass.getuser()
    username = re.sub(r"[^a-zA-Z0-9._-]", "", login)[:250] or "rider"
    name = login
    if sys.platform != "win32":
        import pwd

        try:
            name = pwd.getpwnam(login).pw_gecos.split(",")[0].strip() or login
        except KeyError:
            pass
    return name[:250], username


def system_language() -> str:
    """Return the computer's preferred language as a VeloTrace language tag (unknown tags fall back to English)."""
    tag = ""
    if sys.platform == "darwin":
        result = subprocess.run(
            ["defaults", "read", "-g", "AppleLanguages"], capture_output=True, text=True, check=False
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


def system_timezone() -> str | None:
    """Return the computer's IANA timezone, or None when it cannot be read."""
    if sys.platform == "win32":
        return None
    try:
        target = os.readlink("/etc/localtime")
    except OSError:
        return None
    return target.split("zoneinfo/", 1)[1] if "zoneinfo/" in target else None


# --------------------------------------------------------------------------- process lifecycle


class _RotatingLogStream:
    """Thread-safe size-rotating file stream for ``launcher.log`` that redacts WebSocket tickets."""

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
        return self.path.open("a", encoding="utf-8", buffering=1)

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
        sanitized = _TICKET_RE.sub(r"\1[REDACTED]", text) if "ticket=" in text.lower() else text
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
    if sys.stdout is not None and sys.stderr is not None and sys.stdout.isatty():
        return
    log_dir.mkdir(parents=True, exist_ok=True)
    # Kept open for the life of the process: it replaces stdout / stderr with size rotation & ticket redaction.
    stream = _RotatingLogStream(log_dir / "launcher.log")
    sys.stdout = stream  # type: ignore[assignment]
    sys.stderr = stream  # type: ignore[assignment]


def install_signal_handlers(stop: threading.Event) -> None:
    def _handler(_signum: int, _frame: Any) -> None:
        stop.set()

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, _handler)
        except (ValueError, OSError):
            pass


def stop_on_stdin_eof(stdin: Any, stop: threading.Event) -> None:
    """Set ``stop`` once the parent closes our stdin (the Electron shell does on quit, Windows included)."""

    def _watch() -> None:
        try:
            while stdin.read(65536):
                pass
        finally:
            stop.set()

    threading.Thread(target=_watch, name="velotrace-stdin", daemon=True).start()


def announce_ready(stdout: Any, url: str, data_dir: Path) -> None:
    """Tell the Electron shell where the UI is: the only line written to the original stdout."""
    stdout.write(json.dumps({"event": "ready", "url": url, "data_dir": str(data_dir)}) + "\n")
    stdout.flush()


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    shell = "--shell" in args
    # Captured before redirect_output: the shell reads the ready line from stdout and closes stdin to stop us.
    shell_stdin, shell_stdout = sys.stdin, sys.stdout

    sys.path.insert(0, str(BACKEND_APP))
    import core.instance_registry as core_instance_registry  # reads no settings: env is not ready yet

    existing = core_instance_registry.read_instance("velotrace")
    if existing:
        if shell:
            announce_ready(shell_stdout, existing["url"], resolve_data_dir())
        else:
            webbrowser.open(existing["url"])
        return 0

    stop = threading.Event()
    if shell:  # watched from the start, so quitting the shell during startup stops us right after the API is up
        stop_on_stdin_eof(shell_stdin, stop)
    data_dir = resolve_data_dir()
    data_dir.mkdir(parents=True, exist_ok=True)
    log_dir = data_dir / "logs"
    redirect_output(log_dir)
    version = app_version()
    secret_values = load_or_create_secrets(data_dir / "secrets.json", pgdata=data_dir / "pgdata")

    pg = Postgres(data_dir, secret_values["DB_PASSWORD"], log_dir)
    pg.stop_stale()
    backup_before_upgrade(data_dir, pg.pgdata, version)
    if not pg.exists():
        pg.init()
    pg.start()
    try:
        pg.ensure_database()
        port = pick_port(int(os.environ.get("VELOTRACE_PORT") or DEFAULT_PORT))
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
        configure_libmagic()
        os.chdir(BACKEND_APP)  # alembic.ini and migrations resolve relative to the backend folder

        import uvicorn

        import main as backend_main

        server = uvicorn.Server(
            uvicorn.Config(backend_main.app, host=HOST, port=port, log_level="info", access_log=False)
        )
        worker = threading.Thread(target=server.run, name="velotrace-api", daemon=True)
        worker.start()
        while not server.started:
            if not worker.is_alive():
                raise RuntimeError("VeloTrace API failed to start; see logs/launcher.log")
            time.sleep(0.2)

        record_started_version(data_dir, version)
        print(f"VeloTrace {version} listening on {url} (data: {data_dir})", flush=True)
        core_instance_registry.write_instance(
            "velotrace",
            url=url,
            health_url=f"{url}/api/v1/desktop/status",
            version=version,
            started_at=datetime.now().astimezone().isoformat(timespec="seconds"),
        )
        import modules.auth.onboarding.scheduled_jobs as onboarding_scheduled_jobs

        # First run: the desktop app has no setup or sign-in, so create its only account from this computer's user.
        try:
            name, username = local_identity()
            if onboarding_scheduled_jobs.create_desktop_owner_if_needed(
                name, username, system_language(), system_timezone()
            ):
                print("First run: created the local account", flush=True)
        except Exception as err:  # noqa: BLE001 - the setup page below is the way out, so start anyway
            print(f"First run: could not create the local account ({err}); opening the setup page", flush=True)
        # Fallback should the account still be missing: the setup page, with a fresh token filled in.
        setup_token = onboarding_scheduled_jobs.issue_onboarding_token_if_needed()
        start_url = f"{url}/onboarding?token={urllib.parse.quote(setup_token)}" if setup_token else url
        if setup_token:
            print(f"First run: finish setup at {start_url}", flush=True)

        install_signal_handlers(stop)
        try:
            if shell:
                announce_ready(shell_stdout, start_url, data_dir)
            else:
                webbrowser.open(start_url)
            while not stop.wait(0.5) and worker.is_alive():
                pass
        finally:
            core_instance_registry.remove_instance("velotrace")
            server.should_exit = True
            worker.join(timeout=30)
    finally:
        pg.stop()
    # Non-zero when the API died on its own, so the shell does not take it for a handover to a running instance.
    return 0 if stop.is_set() else 1


if __name__ == "__main__":
    raise SystemExit(main())
