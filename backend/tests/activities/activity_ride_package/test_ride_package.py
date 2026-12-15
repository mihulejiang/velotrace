"""Privacy of an owner's ride package when exported to another application."""

import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import core.database as core_database
import modules.activities.activity.constants as activity_constants
import modules.activities.activity_ride_package.router as ride_package_router
import modules.activities.activity_ride_package.service as service
import modules.activities.activity_streams.constants as streams
import modules.auth.dependencies as auth_dependencies

_USER = uuid.uuid4()
_RIDE = uuid.uuid4()
_START = datetime(2026, 11, 28, 3, 15, 38, tzinfo=UTC)
_PRIVACY_FLAGS = (
    "hide_hr",
    "hide_power",
    "hide_speed",
    "hide_cadence",
    "hide_elevation",
    "hide_map",
    "hide_location",
    "hide_start_time",
)


@pytest.fixture
def weight_lookup(monkeypatch):
    lookup = MagicMock(return_value=SimpleNamespace(weight_kg=66.4))
    monkeypatch.setattr(service.health_weight_integration, "get_latest_health_weight", lookup)
    return lookup


@pytest.fixture
def ride(monkeypatch, weight_lookup):
    activity = SimpleNamespace(
        name="Morning ride",
        activity_type=activity_constants.ActivityType.RIDE,
        start_time=_START,
        end_time=_START + timedelta(hours=1),
        timezone="Asia/Shanghai",
        distance=20000,
        elevation_gain=320,
        total_elapsed_time=3600,
        total_timer_time=3400,
        average_speed=5.9,
        average_hr=138,
        average_power=180,
    )
    samples = {
        streams.STREAM_TYPE_MAP: {"lat": 23.5, "lon": 113.6},
        streams.STREAM_TYPE_ELEVATION: {"ele": 210},
        streams.STREAM_TYPE_SPEED: {"vel": 7.2},
        streams.STREAM_TYPE_HR: {"hr": 152},
        streams.STREAM_TYPE_POWER: {"power": 220},
        streams.STREAM_TYPE_CADENCE: {"cad": 81},
    }
    track = [
        SimpleNamespace(stream_type=kind, stream_waypoints=[{"time": 2, **values}]) for kind, values in samples.items()
    ]
    track.append(
        SimpleNamespace(
            stream_type=streams.STREAM_TYPE_TEMPERATURE,
            stream_waypoints=[
                {"time": 5, "temp": 21},
                {"time": "2026-11-28T11:15:48+08:00", "temp": 22},
            ],
        )
    )
    monkeypatch.setattr(service.activity_integration, "owns_activity", lambda *_: True)
    monkeypatch.setattr(service.activity_integration, "get_readable_activity", lambda *_: activity)
    monkeypatch.setattr(service.activity_streams_integration, "get_streams_for_derivation", lambda *_: track)
    monkeypatch.setattr(service.users_integration, "get_user", lambda *_: SimpleNamespace(ftp=275, max_heart_rate=188))
    monkeypatch.setattr(service.users_integration, "local_today", lambda *_: _START.date())
    return activity


@pytest.mark.parametrize("mask_hidden", [False, True])
@pytest.mark.parametrize(
    ("scopes", "weight_kg"), [({"activities:read"}, None), ({"activities:read", "health:read"}, 66.4)]
)
def test_route_only_looks_up_weight_with_health_scope(ride, mock_db, weight_lookup, scopes, weight_kg, mask_hidden):
    ride.hide_start_time = True
    app = FastAPI()
    app.include_router(ride_package_router.router, prefix="/activities/{activity_id}")
    app.dependency_overrides[auth_dependencies.check_scopes] = lambda: None
    app.dependency_overrides[auth_dependencies.get_current_user_id] = lambda: _USER
    app.dependency_overrides[auth_dependencies.get_current_scopes] = lambda: frozenset(scopes)
    app.dependency_overrides[core_database.get_db] = lambda: mock_db

    params = {"mask_hidden": "true"} if mask_hidden else {}
    response = TestClient(app).get(f"/activities/{_RIDE}/ride-package", params=params)

    assert response.status_code == 200
    body = response.json()
    assert body["activity"]["hide_start_time"] is True
    if mask_hidden:
        assert body["points"] == []
        assert body["activity"]["start_time"] is body["activity"]["end_time"] is None
    else:
        assert body["points"][0]["time"] == "2026-11-28T03:15:40Z"
    assert body["athlete"] == {"ftp": 275, "max_heart_rate": 188, "weight_kg": weight_kg}
    if weight_kg is None:
        weight_lookup.assert_not_called()
    else:
        weight_lookup.assert_called_once_with(_USER, _START.date(), mock_db)


def test_default_owner_export_preserves_flags_metrics_and_utc_times(ride, mock_db, weight_lookup):
    for flag in _PRIVACY_FLAGS:
        setattr(ride, flag, True)
    ride.start_time = _START.replace(tzinfo=None)

    package = service.build_ride_package(_RIDE, _USER, mock_db, scopes={"activities:read"})

    summary = package.activity
    assert package.format_version == 1
    assert all(getattr(summary, flag) is True for flag in _PRIVACY_FLAGS)
    assert (summary.start_time, summary.end_time, summary.timezone) == (ride.start_time, ride.end_time, ride.timezone)
    assert (summary.average_hr_bpm, summary.average_power_w, summary.average_speed_mps, summary.elevation_gain_m) == (
        138,
        180,
        5.9,
        320,
    )
    assert package.athlete is not None
    assert (package.athlete.max_heart_rate, package.athlete.ftp, package.athlete.weight_kg) == (188, 275, None)
    weight_lookup.assert_not_called()
    assert [point.time for point in package.points] == [_START + timedelta(seconds=s) for s in (2, 5, 10)]
    assert package.points[0].model_dump(exclude_none=True) == {
        "time": _START + timedelta(seconds=2),
        "lat": 23.5,
        "lon": 113.6,
        "elevation_m": 210,
        "speed_mps": 7.2,
        "heart_rate_bpm": 152,
        "power_w": 220,
        "cadence_rpm": 81,
    }


def test_masked_export_omits_hidden_metrics_and_preserves_visible_samples_in_utc(ride, mock_db):
    for flag in _PRIVACY_FLAGS:
        setattr(ride, flag, flag != "hide_start_time")

    package = service.build_ride_package(_RIDE, _USER, mock_db, scopes={"activities:read"}, mask_hidden=True)

    summary = package.activity
    assert (summary.start_time, summary.end_time) == (ride.start_time, ride.end_time)
    assert summary.timezone is None
    assert summary.average_hr_bpm is summary.average_power_w is None
    assert summary.average_speed_mps is summary.elevation_gain_m is None
    assert package.athlete is None
    assert [point.model_dump(exclude_none=True) for point in package.points] == [
        {"time": _START + timedelta(seconds=5), "temperature_c": 21},
        {"time": _START + timedelta(seconds=10), "temperature_c": 22},
    ]


def test_hiding_heart_rate_preserves_unrelated_channels_and_references(ride, mock_db):
    ride.hide_hr = True

    package = service.build_ride_package(
        _RIDE, _USER, mock_db, scopes={"activities:read", "health:read"}, mask_hidden=True
    )

    assert package.activity.hide_hr and not package.activity.hide_power
    assert package.activity.average_hr_bpm is None
    assert package.activity.average_power_w == 180
    assert package.athlete is not None
    assert (package.athlete.max_heart_rate, package.athlete.ftp, package.athlete.weight_kg) == (None, 275, 66.4)
    assert package.points[0].heart_rate_bpm is None
    assert package.points[0].power_w == 220
    assert package.points[0].time == _START + timedelta(seconds=2)


def test_masking_hidden_start_omits_absolute_samples_even_without_a_start_time(ride, mock_db):
    ride.hide_start_time = True
    ride.start_time = None

    package = service.build_ride_package(_RIDE, _USER, mock_db, mask_hidden=True)

    assert package.activity.start_time is package.activity.end_time is None
    assert package.points == []
