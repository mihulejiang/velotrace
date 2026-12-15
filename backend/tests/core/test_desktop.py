"""Desktop build: the shared instance registry, `/env.js`, the health route and the loopback host check."""

import json
import os
from pathlib import Path
from unittest.mock import patch

import pytest
import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

import core.config as core_config
import core.desktop as core_desktop
import core.instance_registry as core_instance_registry


@pytest.fixture
def registry(tmp_path, monkeypatch):
    monkeypatch.setenv("VELO_REGISTRY_DIR", str(tmp_path))
    return tmp_path


def _write_velocut(url="http://127.0.0.1:8765"):
    return core_instance_registry.write_instance(
        "velocut", url=url, health_url=f"{url}/api/bridge/status", version="1.0.0", started_at="2026-12-03T00:00:00Z"
    )


class _Response:
    def __init__(self, body):
        self._body = body

    def json(self):
        return self._body


class TestRegistry:
    def test_round_trip_when_the_app_answers(self, registry):
        _write_velocut()
        with patch.object(core_instance_registry.requests, "get", return_value=_Response({"app": "velocut"})) as get:
            record = core_instance_registry.read_instance("velocut")

        assert record is not None
        assert record["url"] == "http://127.0.0.1:8765"
        get.assert_called_once_with(
            "http://127.0.0.1:8765/api/bridge/status",
            timeout=core_instance_registry.HEALTH_TIMEOUT_SECONDS,
            allow_redirects=False,
        )

    @pytest.mark.parametrize(
        "answer",
        [requests.ConnectionError("refused"), _Response({"app": "velotrace"}), _Response(["not", "a", "dict"])],
    )
    def test_a_record_whose_app_does_not_answer_as_itself_is_ignored(self, registry, answer):
        _write_velocut()
        kwargs = {"side_effect": answer} if isinstance(answer, Exception) else {"return_value": answer}
        with patch.object(core_instance_registry.requests, "get", **kwargs):
            assert core_instance_registry.read_instance("velocut") is None

    @pytest.mark.parametrize("url", ["http://example.com:8765", "http://LOCALHOST:8765"])
    def test_an_unapproved_host_is_ignored_without_a_request(self, registry, url):
        _write_velocut(url=url)
        with patch.object(core_instance_registry.requests, "get") as get:
            assert core_instance_registry.read_instance("velocut") is None
        get.assert_not_called()

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("url", "http://127.0.0.1:8765@attacker.example"),
            ("url", "http://127.0.0.1"),
            ("url", "http://127.0.0.1:"),
            ("url", "http://127.0.0.1:0"),
            ("url", "http://127.0.0.1:65536"),
            ("url", "http://127.0.0.1:bad"),
            ("url", "http://127.0.0.1:8765/subpath"),
            ("url", "https://127.0.0.1:8765"),
            ("url", "http://127.0.0.1:8765?query"),
            ("url", "http://127.0.0.1:8765#fragment"),
            ("url", "http://127.0.0.1:8765 "),
            ("url", "http://127.0.0.1:87\n65"),
            ("url", None),
            ("health_url", "http://localhost:8080:pw@evil.com/health"),
            ("health_url", "http://127.0.0.1:8766/health"),
            ("health_url", "http://localhost:8765/health"),
            ("health_url", "http://127.0.0.1:8765"),
            ("health_url", "http://127.0.0.1:8765//health"),
            ("health_url", "http://127.0.0.1:8765/health?query"),
            ("health_url", "http://127.0.0.1:8765/health#fragment"),
            ("health_url", "http://127.0.0.1:8765/hea\x00lth"),
            ("health_url", "http://127.0.0.1:8765/hea lth"),
            ("health_url", []),
        ],
    )
    def test_invalid_or_mismatched_addresses_are_never_probed(self, registry, field, value):
        path = _write_velocut()
        record = json.loads(path.read_text())
        record[field] = value
        path.write_text(json.dumps(record))

        with patch.object(core_instance_registry.requests, "get", return_value=_Response({"app": "velocut"})) as get:
            assert core_instance_registry.read_instance("velocut") is None
            assert core_instance_registry.read_instance("velocut", check_health=False) is None
        get.assert_not_called()

    @pytest.mark.parametrize("origin", ["http://127.0.0.1:8765", "http://localhost:65535"])
    def test_same_origin_health_path_with_normalized_base_url(self, registry, origin):
        path = _write_velocut()
        record = json.loads(path.read_text())
        record.update(url=f"{origin}/", health_url=f"{origin}/health")
        path.write_text(json.dumps(record))

        with patch.object(core_instance_registry.requests, "get", return_value=_Response({"app": "velocut"})) as get:
            instance = core_instance_registry.read_instance("velocut")
        assert instance is not None
        assert instance["url"] == origin
        get.assert_called_once_with(
            f"{origin}/health", timeout=core_instance_registry.HEALTH_TIMEOUT_SECONDS, allow_redirects=False
        )

    def test_another_format_version_is_ignored(self, registry):
        path = _write_velocut()
        record = json.loads(path.read_text())
        record["format_version"] = 2
        path.write_text(json.dumps(record))

        assert core_instance_registry.read_instance("velocut", check_health=False) is None

    def test_remove_leaves_a_record_another_process_wrote(self, registry):
        path = _write_velocut()
        record = json.loads(path.read_text())
        record["pid"] = os.getpid() + 1
        path.write_text(json.dumps(record))

        core_instance_registry.remove_instance("velocut")
        assert path.exists()

        record["pid"] = os.getpid()
        path.write_text(json.dumps(record))
        core_instance_registry.remove_instance("velocut")
        assert not path.exists()

    def test_velorealm_is_a_supported_app(self, registry):
        core_instance_registry.write_instance(
            "velorealm",
            url="http://127.0.0.1:8780",
            health_url="http://127.0.0.1:8780/api/status",
            version="0.1.0",
            started_at="2026-12-10T00:00:00Z",
        )
        with patch.object(core_instance_registry.requests, "get", return_value=_Response({"app": "velorealm"})):
            record = core_instance_registry.read_instance("velorealm")

        assert record is not None
        assert record["app"] == "velorealm"
        assert record["url"] == "http://127.0.0.1:8780"

    def test_an_unknown_app_is_refused(self, registry):
        with pytest.raises(ValueError, match="Unknown app"):
            core_instance_registry.read_instance("other")


class TestRoutes:
    @pytest.fixture
    def client(self):
        app = FastAPI()
        app.include_router(core_desktop.router)
        return TestClient(app)

    def test_status_default_is_pure_local_without_peer_io(self, client):
        with (
            patch.object(core_desktop.core_instance_registry, "read_instance") as read_instance,
            patch.object(core_desktop.core_config.settings, "VELOCUT_URL", None),
        ):
            response = client.get(core_config.ROOT_PATH + "/desktop/status")

        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {"app": "velotrace", "version": core_config.API_VERSION}
        read_instance.assert_not_called()

    def test_status_names_the_app_and_discovered_velocut_when_requested(self, client):
        with (
            patch.object(
                core_desktop.core_instance_registry, "read_instance", return_value={"url": "http://127.0.0.1:8765"}
            ),
            patch.object(core_desktop.core_config.settings, "VELOCUT_URL", None),
        ):
            response = client.get(core_config.ROOT_PATH + "/desktop/status?include_peer=1")

        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {
            "app": "velotrace",
            "version": core_config.API_VERSION,
            "velocut_url": "http://127.0.0.1:8765",
        }

    def test_status_reports_null_velocut_when_absent(self, client):
        with (
            patch.object(core_desktop.core_instance_registry, "read_instance", return_value=None),
            patch.object(core_desktop.core_config.settings, "VELOCUT_URL", None),
        ):
            response = client.get(core_config.ROOT_PATH + "/desktop/status?include_peer=1")

        assert response.json() == {"app": "velotrace", "version": core_config.API_VERSION, "velocut_url": None}

    def test_desktop_cors_origins_includes_both_loopback_names(self):
        assert core_desktop.desktop_cors_origins("http://127.0.0.1:8080") == [
            "http://127.0.0.1:8080",
            "http://localhost:8080",
        ]
        assert core_desktop.desktop_cors_origins("http://localhost:8081/") == [
            "http://localhost:8081",
            "http://127.0.0.1:8081",
        ]

    def test_env_js_carries_the_running_velocut(self, client):
        with (
            patch.object(
                core_desktop.core_instance_registry, "read_instance", return_value={"url": "http://127.0.0.1:8766"}
            ),
            patch.object(core_desktop.core_config.settings, "VELOCUT_URL", None),
        ):
            response = client.get("/env.js")

        assert response.headers["cache-control"] == "no-store"
        assert response.headers["content-type"].startswith("application/javascript")
        assert response.text == 'window.env = {"DESKTOP": "1", "VELOCUT_URL": "http://127.0.0.1:8766"};\n'

    def test_an_explicit_setting_wins_over_the_registry(self, client):
        with (
            patch.object(core_desktop.core_instance_registry, "read_instance") as read_instance,
            patch.object(core_desktop.core_config.settings, "VELOCUT_URL", "http://127.0.0.1:9000"),
        ):
            response = client.get("/env.js")

        assert response.text == 'window.env = {"DESKTOP": "1", "VELOCUT_URL": "http://127.0.0.1:9000"};\n'
        read_instance.assert_not_called()

    def test_env_js_without_velocut_leaves_out_the_backend_host(self, client):
        with (
            patch.object(core_desktop.core_instance_registry, "read_instance", return_value=None),
            patch.object(core_desktop.core_config.settings, "VELOCUT_URL", None),
        ):
            response = client.get("/env.js")

        assert response.text == 'window.env = {"DESKTOP": "1"};\n'

    def test_env_js_carries_the_community_heatmap_preset(self, client):
        url = "http://127.0.0.1:4269/rides/{z}/{x}/{y}.png"
        with (
            patch.object(core_desktop.core_instance_registry, "read_instance", return_value=None),
            patch.object(core_desktop.core_config.settings, "VELOCUT_URL", None),
            patch.object(core_desktop.core_config.settings, "COMMUNITY_HEATMAP_PATH", url),
        ):
            response = client.get("/env.js")

        assert response.text == 'window.env = {"DESKTOP": "1", "COMMUNITY_HEATMAP_PATH": "' + url + '"};\n'


class TestHostCheck:
    @pytest.fixture
    def app(self):
        app = FastAPI()

        @app.get("/ping")
        def ping() -> dict:
            return {"ok": True}

        core_desktop.install_host_check(app)
        return app

    @pytest.mark.parametrize("base_url", ["http://127.0.0.1:8080", "http://localhost:8081"])
    def test_loopback_names_are_served(self, app, base_url):
        assert TestClient(app, base_url=base_url).get("/ping").status_code == 200

    @pytest.mark.parametrize("host", ["attacker.example:8080", "192.168.1.5:8080", "testserver"])
    def test_any_other_host_name_is_refused(self, app, host):
        response = TestClient(app, base_url="http://127.0.0.1:8080").get("/ping", headers={"Host": host})

        assert response.status_code == 400

    def test_create_app_installs_it_in_desktop_mode(self):
        # main.py builds the app on import, so the wiring is read from its source.
        main_source = (Path(__file__).resolve().parents[2] / "app" / "main.py").read_text()
        source = main_source[main_source.index("def create_app") :]

        assert "if core_config.settings.DESKTOP_MODE:\n        core_desktop.install_host_check(fastapi_app)" in source


class TestDesktopLauncherSafety:
    """Safety checks for desktop/launcher.py secrets protection, backup pruning and log rotation."""

    @staticmethod
    def _load_launcher():
        import importlib.util

        launcher_path = Path(__file__).resolve().parents[3] / "desktop" / "launcher.py"
        spec = importlib.util.spec_from_file_location("velotrace_desktop_launcher_test", launcher_path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    def test_refuses_to_overwrite_corrupt_secrets_json(self, tmp_path):
        launcher = self._load_launcher()
        secrets_path = tmp_path / "secrets.json"
        secrets_path.write_text("{corrupt json", encoding="utf-8")

        with pytest.raises(RuntimeError, match="Refusing to overwrite"):
            launcher.load_or_create_secrets(secrets_path, pgdata=tmp_path / "pgdata")
        assert secrets_path.read_text(encoding="utf-8") == "{corrupt json"

    def test_refuses_to_generate_secrets_when_pgdata_already_exists(self, tmp_path):
        launcher = self._load_launcher()
        pgdata = tmp_path / "pgdata"
        pgdata.mkdir()
        (pgdata / "PG_VERSION").write_text("18\n", encoding="utf-8")

        with pytest.raises(RuntimeError, match="PostgreSQL cluster already exists"):
            launcher.load_or_create_secrets(tmp_path / "secrets.json", pgdata=pgdata)
        assert not (tmp_path / "secrets.json").exists()

    def test_backup_prunes_by_mtime_and_defers_state_write(self, tmp_path):
        launcher = self._load_launcher()
        pgdata = tmp_path / "pgdata"
        pgdata.mkdir()
        (pgdata / "PG_VERSION").write_text("18\n", encoding="utf-8")
        (tmp_path / "launcher-state.json").write_text(json.dumps({"version": "0.9.0"}), encoding="utf-8")

        backups = tmp_path / "backups"
        backups.mkdir()
        # Oldest mtime has lexicographically higher name (0.9.9 > 0.10.0) to verify mtime ordering wins.
        old = backups / "pgdata-0.9.9-20260101-000000"
        newer_a = backups / "pgdata-0.10.0-20260201-000000"
        newer_b = backups / "pgdata-0.10.1-20260301-000000"
        for idx, folder in enumerate((old, newer_a, newer_b)):
            folder.mkdir()
            ts = 1_700_000_000 + idx * 100
            os.utime(folder, (ts, ts))

        launcher.backup_before_upgrade(tmp_path, pgdata, "0.22.0")
        assert not old.exists()
        assert newer_a.exists()
        assert newer_b.exists()
        # Version file must NOT be updated before migrations succeed.
        assert json.loads((tmp_path / "launcher-state.json").read_text(encoding="utf-8")) == {"version": "0.9.0"}

        launcher.record_started_version(tmp_path, "0.22.0")
        assert json.loads((tmp_path / "launcher-state.json").read_text(encoding="utf-8")) == {"version": "0.22.0"}

    def test_rotating_log_stream_rotates_and_redacts_ws_tickets(self, tmp_path):
        launcher = self._load_launcher()
        log_path = tmp_path / "launcher.log"
        stream = launcher._RotatingLogStream(log_path, max_bytes=64, backup_count=2)
        try:
            stream.write("GET /api/v1/ws?ticket=super-secret-token-123&foo=bar\n")
            stream.writelines(["line-2-" + ("x" * 80) + "\n"])
        finally:
            stream.close()

        all_text = "".join(p.read_text(encoding="utf-8") for p in tmp_path.glob("launcher.log*"))
        assert "super-secret-token-123" not in all_text
        assert "ticket=[REDACTED]&foo=bar" in all_text
        assert (tmp_path / "launcher.log.1").exists()

    def test_rotating_log_stream_reopens_handle_if_rename_fails(self, tmp_path):
        launcher = self._load_launcher()
        log_path = tmp_path / "launcher.log"
        stream = launcher._RotatingLogStream(log_path, max_bytes=16, backup_count=2)
        try:
            stream.write("0123456789abcdef\n")
            with patch.object(launcher.os, "replace", side_effect=PermissionError("locked")):
                stream.write("still-writable\n")
            assert not stream._stream.closed
        finally:
            stream.close()

        assert "still-writable" in log_path.read_text(encoding="utf-8")

    def test_system_timezone_on_windows_maps_registry_key_to_iana(self, monkeypatch):
        launcher = self._load_launcher()

        class _FakeKey:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

        fake_winreg = type(
            "FakeWinreg",
            (),
            {
                "HKEY_LOCAL_MACHINE": object(),
                "OpenKey": staticmethod(lambda _root, _subkey: _FakeKey()),
                "QueryValueEx": staticmethod(lambda _key, _name: ("China Standard Time", 1)),
            },
        )()
        monkeypatch.setattr(launcher.sys, "platform", "win32")
        monkeypatch.setitem(__import__("sys").modules, "winreg", fake_winreg)
        # Ensure datetime local tzinfo does not carry a ZoneInfo .key on POSIX hosts during the mock.
        fake_now = type(
            "FakeDatetime",
            (),
            {
                "now": staticmethod(
                    lambda: type("Dt", (), {"astimezone": lambda self: type("A", (), {"tzinfo": None})()})()
                )
            },
        )
        monkeypatch.setattr(launcher, "datetime", fake_now)

        assert launcher.system_timezone() == "Asia/Shanghai"

    def test_system_timezone_on_windows_falls_back_to_tzutil_and_strips_dstoff(self, monkeypatch):
        launcher = self._load_launcher()
        monkeypatch.setattr(launcher.sys, "platform", "win32")
        monkeypatch.setitem(__import__("sys").modules, "winreg", None)
        fake_now = type(
            "FakeDatetime",
            (),
            {
                "now": staticmethod(
                    lambda: type("Dt", (), {"astimezone": lambda self: type("A", (), {"tzinfo": None})()})()
                )
            },
        )
        monkeypatch.setattr(launcher, "datetime", fake_now)
        completed = type("Completed", (), {"returncode": 0, "stdout": "Pacific Standard Time_dstoff\n"})()
        with patch.object(launcher.subprocess, "run", return_value=completed) as run_mock:
            assert launcher.system_timezone() == "America/Los_Angeles"
        run_mock.assert_called_once()

    def test_system_timezone_on_windows_returns_none_for_unknown_key(self, monkeypatch):
        launcher = self._load_launcher()
        monkeypatch.setattr(launcher.sys, "platform", "win32")
        monkeypatch.setitem(__import__("sys").modules, "winreg", None)
        fake_now = type(
            "FakeDatetime",
            (),
            {
                "now": staticmethod(
                    lambda: type("Dt", (), {"astimezone": lambda self: type("A", (), {"tzinfo": None})()})()
                )
            },
        )
        monkeypatch.setattr(launcher, "datetime", fake_now)
        completed = type("Completed", (), {"returncode": 0, "stdout": "Mars Standard Time\n"})()
        with patch.object(launcher.subprocess, "run", return_value=completed):
            assert launcher.system_timezone() is None
