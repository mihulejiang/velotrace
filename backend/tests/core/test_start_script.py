"""Container startup, runtime frontend settings and storage defaults."""

import asyncio
import re
import shutil
from pathlib import Path

import pytest

from core.config import Settings

START_SH = Path(__file__).resolve().parents[3] / "docker" / "start.sh"

SHELL = shutil.which("sh")

pytestmark = pytest.mark.skipif(SHELL is None, reason="needs a POSIX shell")


def test_compose_defaults_pgdata_to_the_mounted_directory() -> None:
    compose = (START_SH.parents[1] / "docker-compose.yml.example").read_text()
    postgres = compose.split("\n  postgres:\n", 1)[1]

    assert "      PGDATA: ${PGDATA:-/var/lib/postgresql/data/pgdata}" in postgres
    assert ":/var/lib/postgresql/data:Z" in postgres


def _canonical_in_shell(value: str) -> str:
    """Run start.sh's ``canonical_velotrace_host`` on ``value`` in isolation.

    Args:
        value: The raw ``VELOTRACE_HOST``.

    Returns:
        What the function prints.
    """
    match = re.search(r"^canonical_velotrace_host\(\) \{\n.*?^\}\n", START_SH.read_text(), re.DOTALL | re.MULTILINE)
    assert match, "canonical_velotrace_host is missing from start.sh"

    async def run() -> str:
        process = await asyncio.create_subprocess_exec(
            SHELL, "-c", f'{match.group(0)}\ncanonical_velotrace_host "$1"', "sh", value, stdout=asyncio.subprocess.PIPE
        )
        stdout, _ = await process.communicate()
        assert process.returncode == 0
        return stdout.decode()

    return asyncio.run(run())


@pytest.mark.parametrize(
    "value",
    [
        "HTTPS://Host:443",
        "https://host",
        "http://Host:8080",
        "https://[::1]:443",
        "http://host:80",
        "https://[2001:DB8::1]:8443",
        "https://host:",
        "https://host:0",
        "https://host:000000",
        "http://host:080",
    ],
)
def test_shell_matches_backend_canonical_form(value: str) -> None:
    """The shell canonical form equals the Python validator's."""
    assert _canonical_in_shell(value) == Settings._validate_velotrace_host(value)


@pytest.mark.parametrize("value", ["https://host/", "ftp://host", "https://user@host", "host", "https://host:abc"])
def test_invalid_value_is_left_for_the_backend_to_reject(value: str) -> None:
    """An invalid value is passed through unchanged so the backend reports it."""
    assert _canonical_in_shell(value) == value


def test_non_ascii_host_is_left_for_the_backend_to_canonicalise() -> None:
    """A host with non-ASCII letters is passed through, because lower-casing it depends on the shell's locale."""
    value = "https://H\u00d4ST:0443"

    assert _canonical_in_shell(value) == value
    assert Settings._validate_velotrace_host(_canonical_in_shell(value)) == Settings._validate_velotrace_host(value)


def _run_start_script(tmp_path: Path, **env: str) -> tuple[int, str, str]:
    """Run start.sh as the API role with a stub ``uvicorn`` that prints what it was started with.

    Args:
        tmp_path: A scratch directory for the data, log and stub directories.
        **env: Extra environment variables for the script.

    Returns:
        The exit status, standard output and standard error.
    """
    stub_dir = tmp_path / "bin"
    stub_dir.mkdir()
    stub = stub_dir / "uvicorn"
    stub.write_text(
        '#!/bin/sh\necho "UVICORN $*"\necho "FORWARDED_ALLOW_IPS=$FORWARDED_ALLOW_IPS"\n'
        'cat "$FRONTEND_DIR/env.js" "$FRONTEND_DIR/index.html" 2>/dev/null || true\n'
    )
    stub.chmod(0o755)
    environment = {
        "PATH": f"{stub_dir}:/usr/bin:/bin",
        "TMPDIR": str(tmp_path),
        "APP_ROLE": "api",
        "BACKEND_DIR": str(tmp_path / "backend"),
        "DATA_DIR": str(tmp_path / "data"),
        "LOGS_DIR": str(tmp_path / "logs"),
        **env,
    }

    async def run() -> tuple[int, str, str]:
        process = await asyncio.create_subprocess_exec(
            SHELL,
            str(START_SH),
            env=environment,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=60)
        assert process.returncode is not None
        return process.returncode, stdout.decode(), stderr.decode()

    return asyncio.run(run())


@pytest.mark.parametrize("trusted_proxies", ["", "   ", " , "])
def test_start_refuses_behind_proxy_without_a_trusted_proxy(tmp_path: Path, trusted_proxies: str) -> None:
    """BEHIND_PROXY=true with no usable TRUSTED_PROXIES entry stops the start with exit status 1."""
    status, out, err = _run_start_script(tmp_path, BEHIND_PROXY="true", TRUSTED_PROXIES=trusted_proxies)

    assert status == 1
    assert "BEHIND_PROXY=true requires TRUSTED_PROXIES" in err
    assert "UVICORN" not in out


def test_start_honours_forwarded_headers_from_a_trusted_proxy(tmp_path: Path) -> None:
    """A valid TRUSTED_PROXIES entry starts uvicorn with proxy headers and that peer allowed."""
    status, out, _ = _run_start_script(tmp_path, BEHIND_PROXY="true", TRUSTED_PROXIES="10.0.0.1")

    assert status == 0
    assert "--proxy-headers" in out
    assert "FORWARDED_ALLOW_IPS=10.0.0.1" in out


def _start_with_frontend(tmp_path: Path, **env: str) -> tuple[str, str]:
    """Return stdout (including the runtime env.js and index.html) and stderr."""
    frontend = tmp_path / "dist"
    frontend.mkdir()
    (frontend / "index.html").write_text(
        '<meta http-equiv="Content-Security-Policy" '
        'content="default-src &#39;self&#39;; connect-src &#39;self&#39; https:">'
    )
    env.setdefault("VELOTRACE_HOST", "https://velotrace.example.com")
    status, out, err = _run_start_script(tmp_path, FRONTEND_DIR=str(frontend), **env)
    assert status == 0
    return out, err


def test_start_passes_the_community_heatmap_path_to_the_frontend(tmp_path: Path) -> None:
    out, _ = _start_with_frontend(tmp_path, COMMUNITY_HEATMAP_PATH="/heatmap-tiles/{z}/{x}/{y}.png")

    assert 'COMMUNITY_HEATMAP_PATH: "/heatmap-tiles/{z}/{x}/{y}.png"' in out


@pytest.mark.parametrize("path", ["https://tiles.example.com/{z}/{x}/{y}.png", "//evil.example/{z}", '/a"};alert(1)//'])
def test_start_drops_a_community_heatmap_path_that_is_not_a_clean_local_path(tmp_path: Path, path: str) -> None:
    out, _ = _start_with_frontend(tmp_path, COMMUNITY_HEATMAP_PATH=path)

    assert "COMMUNITY_HEATMAP_PATH" not in out


@pytest.mark.parametrize(
    ("sources", "expected"),
    [
        ("https://tiles.example.com", "https://tiles.example.com"),
        (
            "https://*.tiles.example.com,wss://*.realtime.example.com:8443",
            "https://*.tiles.example.com wss://*.realtime.example.com:8443",
        ),
        (
            " http://[::1]:8090\t, ,\tws://localhost:9000, wss://stream.example.com/events/v1,",
            "http://[::1]:8090 ws://localhost:9000 wss://stream.example.com/events/v1",
        ),
    ],
)
def test_start_appends_connect_sources_to_the_meta_csp(tmp_path: Path, sources: str, expected: str) -> None:
    out, err = _start_with_frontend(tmp_path, CSP_ADDITIONAL_CONNECT_SRC=sources)

    assert "CSP_ADDITIONAL_CONNECT_SRC" not in err
    meta = out.split('<meta http-equiv="Content-Security-Policy"', 1)[1]
    assert "connect-src 'self' https://velotrace.example.com wss://velotrace.example.com " in meta
    assert f' {expected}">' in meta


def test_start_rewrites_the_meta_csp_for_an_ipv6_host(tmp_path: Path) -> None:
    out, _ = _start_with_frontend(
        tmp_path,
        VELOTRACE_HOST="https://[2001:db8::1]:8443",
        CSP_ADDITIONAL_CONNECT_SRC="https://auth.example.com",
    )

    meta = out.split('<meta http-equiv="Content-Security-Policy"', 1)[1]
    assert "connect-src 'self' https://[2001:db8::1]:8443 wss://[2001:db8::1]:8443 " in meta
    assert ' https://auth.example.com">' in meta


def test_start_warns_and_skips_invalid_connect_sources_without_dropping_neighbours(tmp_path: Path) -> None:
    invalid = [
        "*",
        "https://*",
        "https://*.com",
        "https://sub.*.example.com",
        "https://*.tiles.example.com:65536",
        "wss://*.realtime.example.com:0",
        "https://bad.example; script-src 'unsafe-inline'",
        'https://bad.example/"><script>',
        "http://bad.example/path with spaces",
        "ws://bad.example/path\nhttps://other.example",
        "https://bad.example/\\path",
        "https://bad.example/a&b",
        "https://bad.example/a|b",
        "https://bad.example:65536",
        "http://bad.example:0",
        "https://[bad]",
        "https://-",
        "https://user@bad.example",
        "https:",
        "ftp://bad.example",
    ]
    sources = ",".join(["https://first.example", *invalid, "https://last.example"])
    out, err = _start_with_frontend(tmp_path, CSP_ADDITIONAL_CONNECT_SRC=sources)

    assert err.count("CSP_ADDITIONAL_CONNECT_SRC") == len(invalid)
    meta = out.split('<meta http-equiv="Content-Security-Policy"', 1)[1]
    assert ' https://first.example https://last.example">' in meta
    assert "bad.example" not in meta
    assert "<script>" not in meta
