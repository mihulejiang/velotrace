"""Unit tests for the ride package an outside editing tool reads."""

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

import core.exceptions as core_exceptions
import modules.activities.activity.constants as activity_constants
import modules.activities.activity_ride_package.service as service
import modules.activities.activity_streams.constants as streams_constants

START = datetime(2026, 11, 28, 3, 15, 38, tzinfo=UTC)


def test_merge_streams_puts_every_stream_value_at_its_moment() -> None:
    """Samples of different streams at the same moment land on one point; a moment only one stream has stays."""
    points = service.merge_streams(
        {
            streams_constants.STREAM_TYPE_MAP: [
                {"time": "2026-11-28T03:15:38", "lat": 23.5, "lon": 113.6},
                {"time": "2026-11-28T03:15:39", "lat": 23.5001, "lon": 113.6001},
            ],
            streams_constants.STREAM_TYPE_HR: [{"time": "2026-11-28T03:15:39", "hr": 131}],
            streams_constants.STREAM_TYPE_POWER: [{"time": "2026-11-28T03:15:40", "power": 210}],
        },
        START,
    )
    assert [p.time for p in points] == [
        START,
        datetime(2026, 11, 28, 3, 15, 39, tzinfo=UTC),
        datetime(2026, 11, 28, 3, 15, 40, tzinfo=UTC),
    ]
    assert (points[1].lat, points[1].heart_rate_bpm, points[1].power_w) == (23.5001, 131.0, None)
    assert (points[2].lat, points[2].power_w) == (None, 210.0)


def test_merge_streams_places_seconds_from_the_start_and_keeps_an_offset() -> None:
    """A Strava stream counts seconds from the start; an explicit offset is converted to UTC."""
    points = service.merge_streams(
        {
            streams_constants.STREAM_TYPE_SPEED: [{"time": 5, "vel": 8.4}],
            streams_constants.STREAM_TYPE_ELEVATION: [{"time": "2026-11-28T11:15:43+08:00", "ele": 41.2}],
        },
        START,
    )
    assert len(points) == 1
    assert points[0].time == datetime(2026, 11, 28, 3, 15, 43, tzinfo=UTC)
    assert (points[0].speed_mps, points[0].elevation_m) == (8.4, 41.2)


def test_merge_streams_drops_what_cannot_be_placed_or_is_not_a_number() -> None:
    """No time, an unreadable time, seconds without a start, or a non-numeric value add no point."""
    waypoints = {
        streams_constants.STREAM_TYPE_CADENCE: [
            {"cad": 80},
            {"time": "yesterday", "cad": 80},
            {"time": "2026-11-28T03:15:38", "cad": True},
            {"time": "2026-11-28T03:15:38", "cad": None},
        ],
        streams_constants.STREAM_TYPE_SPEED: [{"time": 3, "vel": 7.0}],
    }
    assert service.merge_streams(waypoints, None) == []


def test_build_ride_package_refuses_an_activity_the_caller_does_not_own(monkeypatch) -> None:
    monkeypatch.setattr(service.activity_integration, "owns_activity", lambda *_: False)
    with pytest.raises(core_exceptions.NotFoundError):
        service.build_ride_package(uuid.uuid4(), uuid.uuid4(), db=None)  # type: ignore[arg-type]


def test_build_ride_package_summarizes_the_ride_and_links_back(monkeypatch) -> None:
    ride = uuid.uuid4()
    activity = SimpleNamespace(
        name="流溪河骑行",
        activity_type=activity_constants.ActivityType.RIDE,
        start_time=START,
        end_time=datetime(2026, 11, 28, 6, 0, tzinfo=UTC),
        timezone="Asia/Shanghai",
        distance=86_400,
        elevation_gain=512,
        total_elapsed_time=9862.0,
        total_timer_time=8800.0,
        average_speed=9.8,
        average_hr=138,
        average_power=None,
    )
    monkeypatch.setattr(service.activity_integration, "owns_activity", lambda *_: True)
    monkeypatch.setattr(service.activity_integration, "get_readable_activity", lambda *_: activity)
    streams = [
        SimpleNamespace(
            stream_type=streams_constants.STREAM_TYPE_MAP,
            stream_waypoints=[{"time": "2026-11-28T03:15:38", "lat": 23.5, "lon": 113.6}],
        ),
        SimpleNamespace(
            stream_type=streams_constants.STREAM_TYPE_TEMPERATURE,
            stream_waypoints=[{"time": "2026-11-28T03:15:38", "temp": 21.5}],
        ),
    ]
    monkeypatch.setattr(
        service.activity_streams_integration,
        "get_streams_for_derivation",
        lambda _id, _db: streams,
    )
    monkeypatch.setattr(
        service.users_integration,
        "get_user",
        lambda _uid, _db: SimpleNamespace(ftp=275, max_heart_rate=188),
    )
    monkeypatch.setattr(service.users_integration, "local_today", lambda _uid, _db: START.date())
    monkeypatch.setattr(
        service.health_weight_integration,
        "get_latest_health_weight",
        lambda _uid, _day, _db: SimpleNamespace(weight_kg=66.4),
    )
    monkeypatch.setattr(service.core_config.settings, "VELOTRACE_HOST", "https://ride.example.test/")

    package = service.build_ride_package(ride, uuid.uuid4(), db=None)  # type: ignore[arg-type]

    assert package.format == "velotrace.ride-package"
    assert package.format_version == 1
    assert package.web_url == f"https://ride.example.test/activity/{ride}"
    assert (package.activity.id, package.activity.distance_m, package.activity.average_hr_bpm) == (ride, 86_400, 138)
    assert package.athlete is not None
    assert (package.athlete.ftp, package.athlete.max_heart_rate, package.athlete.weight_kg) == (275, 188, 66.4)
    assert [(p.lat, p.lon, p.temperature_c) for p in package.points] == [(23.5, 113.6, 21.5)]


def test_build_ride_package_omits_athlete_when_no_metrics_exist(monkeypatch) -> None:
    ride = uuid.uuid4()
    activity = SimpleNamespace(
        name="Easy spin",
        activity_type=activity_constants.ActivityType.RIDE,
        start_time=START,
        end_time=None,
        timezone=None,
        distance=10_000,
        elevation_gain=None,
        total_elapsed_time=None,
        total_timer_time=None,
        average_speed=None,
        average_hr=None,
        average_power=None,
    )
    monkeypatch.setattr(service.activity_integration, "owns_activity", lambda *_: True)
    monkeypatch.setattr(service.activity_integration, "get_readable_activity", lambda *_: activity)
    monkeypatch.setattr(service.activity_streams_integration, "get_streams_for_derivation", lambda *_: [])
    monkeypatch.setattr(
        service.users_integration, "get_user", lambda *_: SimpleNamespace(ftp=None, max_heart_rate=None)
    )
    monkeypatch.setattr(service.users_integration, "local_today", lambda *_: START.date())
    monkeypatch.setattr(service.health_weight_integration, "get_latest_health_weight", lambda *_: None)
    monkeypatch.setattr(service.core_config.settings, "VELOTRACE_HOST", "http://127.0.0.1:8080")

    package = service.build_ride_package(ride, uuid.uuid4(), db=None)  # type: ignore[arg-type]

    assert package.athlete is None
