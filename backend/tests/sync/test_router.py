"""Tests for ``GET /sync``: the page shape, the problem types and the parameters it passes on."""

import json
import uuid
from datetime import UTC, datetime
from unittest.mock import MagicMock, patch

import jasil.testing as jasil_testing
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import core.cryptography as core_cryptography
import core.database as core_database
import core.exceptions as core_exceptions
import core.sync as core_sync
import modules.auth.dependencies as auth_dependencies
import modules.sync.router as sync_router
import modules.sync.schema as sync_schema
import modules.sync.service as sync_service

USER = uuid.UUID("2f6d8b52-47a0-4c3e-9a51-0c1e5d7b8a90")

_SYNC = "modules.sync.service.sync"


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(sync_router.router, prefix="/sync")
    core_exceptions.register_exception_handlers(app)
    app.dependency_overrides[auth_dependencies.check_scopes] = lambda: None
    app.dependency_overrides[auth_dependencies.get_current_user_id] = lambda: USER
    app.dependency_overrides[auth_dependencies.get_current_scopes] = lambda: frozenset({"health:read"})
    app.dependency_overrides[core_database.get_db] = lambda: MagicMock()
    return TestClient(app)


def test_the_page_and_the_parameters_reach_the_service():
    page = sync_schema.SyncPage(changes=[], next_cursor="next", has_more=False)
    with patch(_SYNC, return_value=page) as sync:
        response = _client().get("/sync", params=[("cursor", "c"), ("types", "health_weight"), ("types", "gear")])

    assert response.status_code == 200
    assert response.json() == {"changes": [], "next_cursor": "next", "has_more": False}
    args, kwargs = sync.call_args
    assert args[:2] == (USER, frozenset({"health:read"}))
    assert kwargs["cursor"] == "c"
    assert kwargs["types"] == [sync_schema.SyncType.HEALTH_WEIGHT, sync_schema.SyncType.GEAR]
    assert kwargs["num_records"] == 100
    assert kwargs["require_scopes"] is auth_dependencies.require_scopes
    assert "now" not in kwargs


def test_router_uses_the_database_clock_for_the_cursor():
    client = _client()
    db = MagicMock()
    client.app.dependency_overrides[core_database.get_db] = lambda: db
    stamp = datetime(2025, 3, 4, tzinfo=UTC)
    with patch.object(core_sync, "current_database_time", return_value=stamp) as clock:
        response = client.get("/sync", params={"types": "health_weight"})

    assert response.status_code == 200
    clock.assert_called_once_with(db)
    assert sync_service._decode(response.json()["next_cursor"]).issued_at == stamp


def test_an_expired_cursor_is_410_sync_expired():
    with patch(_SYNC, side_effect=core_exceptions.SyncExpiredError()):
        response = _client().get("/sync", params={"cursor": "old"})

    assert response.status_code == 410
    assert response.json()["type"] == "urn:velotrace:error:sync-expired"


def test_an_unknown_type_and_an_oversized_page_are_refused():
    client = _client()

    assert client.get("/sync", params={"types": "nope"}).status_code == 422
    assert client.get("/sync", params={"num_records": 5000}).status_code == 422


def _cursor(**raw) -> str:
    return core_cryptography.encrypt_token_fernet(json.dumps({"t": datetime.now(UTC).isoformat(), **raw}))


@pytest.mark.parametrize("inherited", [False, True], ids=["explicit", "cursor"])
def test_scope_denial_challenges_all_required_scopes_and_audits_only_missing_ones(inherited):
    types = ["gear_component", "health_weight", "gear", "activity"]
    params = {"cursor": _cursor(f=sync_service._CURSOR_FORMAT, u=str(USER), y=types)} if inherited else {"types": types}
    with jasil_testing.capture_audit() as audit:
        response = _client().get("/sync", params=params)

    assert response.status_code == 403
    assert response.headers["WWW-Authenticate"] == (
        'Bearer error="insufficient_scope", scope="activities:read gears:read health:read"'
    )
    assert response.json()["missing_scopes"] == ["activities:read", "gears:read"]
    entry = audit.assert_audited("auth.scope.denied", outcome="denied")
    assert entry.details == {"missing_scopes": ["activities:read", "gears:read"]}
    assert len(audit.entries) == 1


@pytest.mark.parametrize("version", [{}, {"f": 4}], ids=["unversioned", "v4"])
def test_a_cursor_of_the_old_format_is_410_sync_expired(version):
    old = _cursor(s=datetime.now(UTC).isoformat(), r=0, i=str(uuid.uuid4()), **version)

    response = _client().get("/sync", params={"cursor": old})

    assert response.status_code == 410
    assert response.json()["type"] == "urn:velotrace:error:sync-expired"


def test_a_cursor_with_a_malformed_id_is_400():
    bad = _cursor(
        f=sync_service._CURSOR_FORMAT,
        u=str(USER),
        y=["health_weight"],
        s=datetime.now(UTC).isoformat(),
        r=2,
        i="not-a-uuid",
    )

    response = _client().get("/sync", params={"cursor": bad, "types": "health_weight"})

    assert response.status_code == 400


def test_a_cursor_continues_the_filtered_walk_without_repeating_types():
    client = _client()
    client.app.dependency_overrides[auth_dependencies.get_current_scopes] = lambda: {
        source.scope for source in sync_service._TYPES
    }
    first = client.get("/sync", params={"types": "activity"})
    assert first.status_code == 200

    second = client.get("/sync", params={"cursor": first.json()["next_cursor"]})

    assert second.status_code == 200
    assert sync_service._decode(second.json()["next_cursor"]).types == {"activity"}


def test_cursor_rejections_do_not_query_the_clock():
    client = _client()
    client.app.dependency_overrides[auth_dependencies.get_current_scopes] = lambda: {"activities:read", "gears:read"}
    first = client.get("/sync", params={"types": "activity"})
    assert first.status_code == 200
    cursor = first.json()["next_cursor"]
    with patch.object(core_sync, "current_database_time") as clock:
        assert client.get("/sync", params={"cursor": "bad", "types": "health_weight"}).status_code == 400
        assert client.get("/sync", params={"cursor": cursor, "types": "health_weight"}).status_code == 403
        assert client.get("/sync", params={"cursor": _cursor(f=4)}).status_code == 410
        assert client.get("/sync", params={"cursor": "bad"}).status_code == 400
        widened = client.get("/sync", params={"cursor": cursor, "types": ["activity", "gear"]})
        assert widened.status_code == 400
        assert widened.json()["detail"] == "Invalid sync cursor"
        client.app.dependency_overrides[auth_dependencies.get_current_scopes] = lambda: {"gears:read"}
        revoked = client.get("/sync", params={"cursor": cursor})
        assert revoked.status_code == 403
        assert revoked.json()["detail"] == "Missing permissions: activities:read"
        client.app.dependency_overrides[auth_dependencies.get_current_user_id] = uuid.uuid4
        assert client.get("/sync", params={"cursor": cursor, "types": "activity"}).status_code == 400
    clock.assert_not_called()
