"""Desktop build: the routes and the host check only the desktop build uses (see ``core.instance_registry``)."""

import json
from urllib.parse import urlsplit

from fastapi import APIRouter, FastAPI
from fastapi.responses import JSONResponse, Response
from starlette.middleware.trustedhost import TrustedHostMiddleware

import core.config as core_config
import core.instance_registry as core_instance_registry

#: Host names the desktop app answers on. It listens on 127.0.0.1 only; checking the name as well refuses a page whose
#: own domain was re-pointed at 127.0.0.1 (DNS rebinding), which could otherwise use the password-less sign-in.
ALLOWED_HOSTS = ("127.0.0.1", "localhost")


def desktop_cors_origins(host_url: str) -> list[str]:
    """Return loopback CORS origins matching ``host_url`` for both ``127.0.0.1`` and ``localhost``."""
    cleaned = host_url.rstrip("/")
    origins = [cleaned]
    parsed = urlsplit(cleaned)
    port_suffix = f":{parsed.port}" if parsed.port else ""
    if parsed.scheme in {"http", "https"}:
        if parsed.hostname == "127.0.0.1":
            alt = f"{parsed.scheme}://localhost{port_suffix}"
            if alt not in origins:
                origins.append(alt)
        elif parsed.hostname == "localhost":
            alt = f"{parsed.scheme}://127.0.0.1{port_suffix}"
            if alt not in origins:
                origins.append(alt)
    return origins


def install_host_check(app: FastAPI) -> None:
    """Refuse requests whose ``Host`` is not a loopback name (Starlette answers 400).

    Args:
        app: The application to guard.
    """
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(ALLOWED_HOSTS))


def discover_velocut_url() -> str | None:
    """Return the configured or dynamically discovered loopback VeloCut URL, or ``None``."""
    velocut_url = core_config.settings.VELOCUT_URL
    if not velocut_url:
        instance = core_instance_registry.read_instance("velocut")
        velocut_url = str(instance["url"]) if instance else None
    return velocut_url.rstrip("/") if velocut_url else None


def runtime_env() -> dict[str, str]:
    """Return the ``window.env`` the desktop SPA loads from ``/env.js``.

    ``DESKTOP`` tells the SPA it runs in the desktop app, which has no accounts to manage. ``VELOTRACE_HOST`` is
    left out so the SPA calls the API on the origin it was opened from (``127.0.0.1`` or ``localhost``). An explicit
    ``VELOCUT_URL`` setting wins; otherwise the running VeloCut is taken from the registry. ``COMMUNITY_HEATMAP_PATH``
    passes through as the community heatmap preset; the SPA checks it before use.

    Returns:
        The variables.
    """
    env = {"DESKTOP": "1"}
    velocut_url = discover_velocut_url()
    if velocut_url:
        env["VELOCUT_URL"] = velocut_url
    community_heatmap = (core_config.settings.COMMUNITY_HEATMAP_PATH or "").strip()
    if community_heatmap:
        env["COMMUNITY_HEATMAP_PATH"] = community_heatmap
    return env


# Included only when DESKTOP_MODE is on (see ``api.py``).
router = APIRouter()


@router.get(core_config.ROOT_PATH + "/desktop/status", include_in_schema=False)
def desktop_status(include_peer: bool = False) -> JSONResponse:
    """Answer desktop health checks locally; optionally report the currently discovered VeloCut URL.

    Health probes (launcher and peer registry) omit ``include_peer`` so this endpoint stays pure
    local I/O and can never cascade timeouts into a peer's health check. The SPA passes
    ``include_peer=1`` when probing for a freshly started VeloCut instance.
    """
    payload: dict[str, str | None] = {
        "app": "velotrace",
        "version": core_config.API_VERSION,
    }
    if include_peer:
        payload["velocut_url"] = discover_velocut_url()
    return JSONResponse(payload, headers={"Cache-Control": "no-store"})


@router.get("/env.js", include_in_schema=False)
def env_js() -> Response:
    """Serve the runtime ``window.env`` per page load, so a VeloCut started later is found on the next reload."""
    body = "window.env = " + json.dumps(runtime_env()).replace("<", "\\u003c") + ";\n"
    return Response(body, media_type="application/javascript", headers={"Cache-Control": "no-store"})
