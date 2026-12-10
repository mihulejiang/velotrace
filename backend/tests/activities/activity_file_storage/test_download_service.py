"""Unit tests for downloading an activity's original file or generated GPX 1.1 export."""

import uuid
from datetime import UTC, datetime
from unittest.mock import MagicMock

import gpxpy
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jasil.backends.storage_local import LocalStorage

import core.database as core_database
import core.dependencies as core_dependencies
import core.exceptions as core_exceptions
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.schema as activity_schema
import modules.activities.activity_file_storage.integration_service as integration_service
import modules.activities.activity_file_storage.router as file_router
import modules.activities.activity_file_storage.service as file_service
import modules.activities.activity_streams.constants as streams_constants
import modules.activities.activity_streams.schema as streams_schema
import modules.auth.dependencies as auth_dependencies

START = datetime(2026, 12, 10, 1, 30, 0, tzinfo=UTC)


def _activity(activity_id: uuid.UUID, *, name: str = "Morning Ride") -> activity_schema.ActivityRead:
    return activity_schema.ActivityRead(
        id=activity_id,
        user_id=uuid.uuid4(),
        distance=42_000,
        name=name,
        description="Great ride",
        activity_type=activity_constants.ActivityType.RIDE,
        start_time=START,
    )


def _stream(
    activity_id: uuid.UUID, stream_type: int, waypoints: list[dict[str, object]]
) -> streams_schema.ActivityStreamsRead:
    return streams_schema.ActivityStreamsRead(
        id=uuid.uuid4(),
        activity_id=activity_id,
        stream_type=stream_type,
        stream_waypoints=waypoints,
    )


def test_download_returns_retained_original_file_when_present(monkeypatch, tmp_path) -> None:
    activity_id = uuid.uuid4()
    user_id = uuid.uuid4()
    storage = LocalStorage(tmp_path)
    fit_bytes = b"\x0e\x10\x00\x00.FIT-payload"
    integration_service.store_activity_file(activity_id, ".fit", fit_bytes, storage)

    db = MagicMock()
    monkeypatch.setattr(file_service.activity_integration, "owns_activity", lambda *_: True)
    monkeypatch.setattr(
        file_service.activity_integration,
        "get_readable_activity",
        lambda *_: _activity(activity_id, name="环湖 / 晨骑: 100km"),
    )

    result = file_service.download_activity_file(activity_id, user_id, storage, db)

    assert result.data == fit_bytes
    assert result.media_type == "application/vnd.ant.fit"
    assert result.content_disposition.startswith("attachment; filename=\"2026-12-10-100km.fit\"; filename*=UTF-8''")
    assert "/" not in result.content_disposition
    db.commit.assert_called_once()


def test_download_generates_valid_gpx11_with_sensors_and_segments_when_no_original(monkeypatch, tmp_path) -> None:
    activity_id = uuid.uuid4()
    user_id = uuid.uuid4()
    storage = LocalStorage(tmp_path)
    db = MagicMock()

    monkeypatch.setattr(file_service.activity_integration, "owns_activity", lambda *_: True)
    monkeypatch.setattr(
        file_service.activity_integration,
        "get_readable_activity",
        lambda *_: _activity(activity_id, name="Strava Climb"),
    )
    monkeypatch.setattr(
        file_service.activity_streams_integration,
        "get_streams_for_derivation",
        lambda _aid, _db: [
            _stream(
                activity_id,
                streams_constants.STREAM_TYPE_MAP,
                [
                    {"time": 0, "lat": 31.2304, "lon": 121.4737},
                    {"time": 5, "lat": 31.2310, "lon": 121.4745},
                    {"time": "2026-12-10T01:31:00Z", "lat": 31.2350, "lon": 121.4800, "segment_start": True},
                ],
            ),
            _stream(
                activity_id,
                streams_constants.STREAM_TYPE_ELEVATION,
                [{"time": 0, "ele": 12.5}, {"time": 5, "ele": 18.0}],
            ),
            _stream(activity_id, streams_constants.STREAM_TYPE_HR, [{"time": 5, "hr": 152}]),
            _stream(activity_id, streams_constants.STREAM_TYPE_POWER, [{"time": 5, "power": 245.4}]),
            _stream(activity_id, streams_constants.STREAM_TYPE_CADENCE, [{"time": 5, "cad": 88}]),
            _stream(activity_id, streams_constants.STREAM_TYPE_TEMPERATURE, [{"time": 5, "temp": 19.5}]),
        ],
    )

    result = file_service.download_activity_file(activity_id, user_id, storage, db)

    assert result.media_type == "application/gpx+xml"
    assert 'filename="2026-12-10-Strava-Climb.gpx"' in result.content_disposition

    parsed = gpxpy.parse(result.data.decode("utf-8"))
    assert parsed.name == "Strava Climb"
    assert len(parsed.tracks) == 1
    assert parsed.tracks[0].name == "Strava Climb"
    assert parsed.tracks[0].description == "Great ride"
    assert len(parsed.tracks[0].segments) == 2
    assert len(parsed.tracks[0].segments[0].points) == 2
    assert len(parsed.tracks[0].segments[1].points) == 1
    p1 = parsed.tracks[0].segments[0].points[1]
    assert p1.latitude == pytest.approx(31.2310)
    assert p1.longitude == pytest.approx(121.4745)
    assert p1.elevation == pytest.approx(18.0)
    assert p1.time == datetime(2026, 12, 10, 1, 30, 5, tzinfo=UTC)
    xml_text = result.data.decode("utf-8")
    assert "<power>245</power>" in xml_text
    assert "<gpxtpx:hr>152</gpxtpx:hr>" in xml_text
    assert "<gpxtpx:cad>88</gpxtpx:cad>" in xml_text
    assert "<gpxtpx:atemp>19.5</gpxtpx:atemp>" in xml_text


def test_download_refuses_non_owner_with_not_found(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(file_service.activity_integration, "owns_activity", lambda *_: False)

    with pytest.raises(core_exceptions.NotFoundError):
        file_service.download_activity_file(uuid.uuid4(), uuid.uuid4(), LocalStorage(tmp_path), MagicMock())


def test_download_returns_not_found_when_no_file_and_no_gps_stream(monkeypatch, tmp_path) -> None:
    activity_id = uuid.uuid4()
    monkeypatch.setattr(file_service.activity_integration, "owns_activity", lambda *_: True)
    monkeypatch.setattr(
        file_service.activity_integration,
        "get_readable_activity",
        lambda *_: _activity(activity_id, name="Indoor Trainer"),
    )
    monkeypatch.setattr(
        file_service.activity_streams_integration,
        "get_streams_for_derivation",
        lambda _aid, _db: [_stream(activity_id, streams_constants.STREAM_TYPE_POWER, [{"time": 0, "power": 200}])],
    )

    with pytest.raises(core_exceptions.NotFoundError, match="No original file or GPS track"):
        file_service.download_activity_file(activity_id, uuid.uuid4(), LocalStorage(tmp_path), MagicMock())


def test_router_serves_download_with_no_store_and_content_disposition(monkeypatch) -> None:
    activity_id = uuid.uuid4()
    user_id = uuid.uuid4()
    app = FastAPI()
    app.include_router(file_router.router, prefix="/api/v1/activities/{activity_id}")
    app.dependency_overrides[auth_dependencies.get_current_user_id] = lambda: user_id
    app.dependency_overrides[auth_dependencies.check_scopes] = lambda: None
    app.dependency_overrides[core_dependencies.get_storage] = lambda: MagicMock()
    app.dependency_overrides[core_database.get_db] = lambda: MagicMock()

    monkeypatch.setattr(
        file_router.activity_file_storage_service,
        "download_activity_file",
        lambda aid, uid, storage, db: file_service.ActivityFileDownload(
            data=b"<gpx/>",
            media_type="application/gpx+xml",
            content_disposition="attachment; filename=\"ride.gpx\"; filename*=UTF-8''ride.gpx",
        ),
    )

    response = TestClient(app).get(f"/api/v1/activities/{activity_id}/file")

    assert response.status_code == 200
    assert response.content == b"<gpx/>"
    assert response.headers["content-type"].startswith("application/gpx+xml")
    assert response.headers["content-disposition"] == "attachment; filename=\"ride.gpx\"; filename*=UTF-8''ride.gpx"
    assert response.headers["cache-control"] == "no-store"
