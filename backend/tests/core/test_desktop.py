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

    def test_a_record_off_loopback_is_ignored_without_a_request(self, registry):
        _write_velocut(url="http://example.com:8765")
        with patch.object(core_instance_registry.requests, "get") as get:
            assert core_instance_registry.read_instance("velocut") is None
        get.assert_not_called()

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

    def test_an_unknown_app_is_refused(self, registry):
        with pytest.raises(ValueError, match="Unknown app"):
            core_instance_registry.read_instance("other")


class TestRoutes:
    @pytest.fixture
    def client(self):
        app = FastAPI()
        app.include_router(core_desktop.router)
        return TestClient(app)

    def test_status_names_the_app(self, client):
        response = client.get(core_config.ROOT_PATH + "/desktop/status")

        assert response.json() == {"app": "velotrace", "version": core_config.API_VERSION}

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
