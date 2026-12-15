"""Desktop build: the shared instance registry through which VeloTrace and VeloCut find each other.

VeloTrace and VeloCut are separate repositories that talk over HTTP. Each desktop launcher writes a small JSON file
to a shared registry directory, and the other reads it and checks the address before using it. The format,
``velo.instance`` version 1, is described in both repositories (here in ``docs/integrate/velocut-bridge.md``); a change
to it must land in both.

    {"format": "velo.instance", "format_version": 1, "app": "velocut", "version": "1.0.0",
     "url": "http://127.0.0.1:8765", "health_url": "http://127.0.0.1:8765/api/bridge/status",
     "pid": 12345, "started_at": "2026-12-03T10:00:00+08:00"}

The registry lives in ``~/Library/Application Support/Velo/instances`` on macOS, ``%LOCALAPPDATA%\\Velo\\instances`` on
Windows and ``$XDG_DATA_HOME/Velo/instances`` elsewhere; ``VELO_REGISTRY_DIR`` overrides it.
"""

import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import requests

FORMAT = "velo.instance"
FORMAT_VERSION = 1
HEALTH_TIMEOUT_SECONDS = 1.5
_APPS = ("velocut", "velorealm", "velotrace")


def platform_data_root() -> Path:
    """Return the per-user application data root (without an application name).

    Windows uses LOCALAPPDATA: activity files and the database must not travel with a roaming profile.

    Returns:
        The directory.
    """
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    return Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))


def registry_dir() -> Path:
    """Return the shared instance registry directory.

    Returns:
        The directory, which may not exist yet.
    """
    override = (os.environ.get("VELO_REGISTRY_DIR") or "").strip()
    return Path(override).expanduser() if override else platform_data_root() / "Velo" / "instances"


def _instance_path(app: str) -> Path:
    if app not in _APPS:
        raise ValueError(f"Unknown app: {app}")
    return registry_dir() / f"{app}.json"


def write_instance(app: str, *, url: str, health_url: str, version: str, started_at: str) -> Path:
    """Write this process's registry record atomically.

    Args:
        app: ``velotrace``, ``velocut`` or ``velorealm``.
        url: The loopback origin the app serves on.
        health_url: A URL that answers ``{"app": <app>}`` while the app runs.
        version: The app version.
        started_at: ISO 8601 start time.

    Returns:
        The record's path.
    """
    target = _instance_path(app)
    target.parent.mkdir(parents=True, exist_ok=True)
    record = {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "app": app,
        "version": version,
        "url": url.rstrip("/"),
        "health_url": health_url,
        "pid": os.getpid(),
        "started_at": started_at,
    }
    tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex[:8]}.tmp")
    tmp.write_text(json.dumps(record, indent=2), encoding="utf-8")
    os.replace(tmp, target)
    return target


def remove_instance(app: str) -> None:
    """Delete the registry record if this process wrote it, leaving a newer instance's record alone.

    Args:
        app: ``velotrace``, ``velocut`` or ``velorealm``.
    """
    target = _instance_path(app)
    try:
        record = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if record.get("pid") == os.getpid():
        target.unlink(missing_ok=True)


def _is_valid_loopback_http_url(raw_url: str, *, allow_path: bool) -> bool:
    """Accept a loopback HTTP origin with an explicit port, requiring a path only for the health check."""
    # Check the raw characters first: urlsplit strips some controls and whitespace.
    if not isinstance(raw_url, str) or not raw_url or any(c.isspace() or not c.isprintable() for c in raw_url):
        return False
    try:
        parts = urlsplit(raw_url)
        port = parts.port
    except ValueError:
        return False
    if (
        parts.scheme != "http"
        or parts.username is not None
        or parts.password is not None
        or "@" in parts.netloc
        or parts.hostname not in ("127.0.0.1", "localhost")
        or parts.netloc != parts.netloc.lower()
        or port is None
        or not 1 <= port <= 65535
        or "?" in raw_url
        or "#" in raw_url
    ):
        return False
    if allow_path:
        return parts.path.startswith("/") and not parts.path.startswith("//")
    return parts.path == ""


def _healthy(health_url: str, app: str) -> bool:
    try:
        response = requests.get(health_url, timeout=HEALTH_TIMEOUT_SECONDS, allow_redirects=False)
        body = response.json()
    except (requests.RequestException, ValueError):
        return False
    return isinstance(body, dict) and body.get("app") == app


def read_instance(app: str, *, check_health: bool = True) -> dict[str, Any] | None:
    """Read the other app's registry record.

    Args:
        app: ``velotrace``, ``velocut`` or ``velorealm``.
        check_health: Whether to confirm the app answers on its health URL.

    Returns:
        The record, or ``None`` when it is missing, malformed, not on loopback or not answering.
    """
    path = _instance_path(app)
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or record.get("format") != FORMAT or record.get("app") != app:
        return None
    if record.get("format_version") != FORMAT_VERSION:
        return None
    url = record.get("url")
    health_url = record.get("health_url", "")
    if not isinstance(url, str):
        return None
    url = url.rstrip("/")
    if not _is_valid_loopback_http_url(url, allow_path=False):
        return None
    if not _is_valid_loopback_http_url(health_url, allow_path=True):
        return None
    origin, health = urlsplit(url), urlsplit(health_url)
    if (origin.scheme, origin.hostname, origin.port) != (health.scheme, health.hostname, health.port):
        return None
    if check_health and not _healthy(health_url, app):
        return None
    record["url"] = url
    return record
