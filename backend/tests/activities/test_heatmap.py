"""Unit tests for the activity heatmap service helpers."""

import itertools
import math

import modules.activities.activity.heatmap_service as heatmap_service


def test_extract_simplified_points_filters_invalid_and_preserves_endpoints() -> None:
    """Invalid coordinates are dropped and resampling preserves start and end points."""
    waypoints = [
        {"lat": None, "lon": 116.3},
        {"lat": 95.0, "lon": 116.3},
        {"lat": float("nan"), "lon": 116.3},
        *[{"lat": 39.9 + i * 0.0005, "lon": 116.3 + i * 0.0005} for i in range(100)],
    ]
    pts = heatmap_service._extract_simplified_points(waypoints, max_points=25)
    assert len(pts) == 25
    assert pts[0] == (116.3, 39.9)
    assert pts[-1] == (round(116.3 + 99 * 0.0005, 5), round(39.9 + 99 * 0.0005, 5))
    assert all(math.isfinite(lon) and math.isfinite(lat) for lon, lat in pts)


def test_extract_simplified_points_spaces_points_evenly_by_distance() -> None:
    """Points are evenly spaced along the track, however unevenly the recorder logged them."""
    # Dense logging at the start (a stop), sparse afterwards.
    waypoints = [{"lat": 31.2, "lon": 121.4 + i * 0.000001} for i in range(50)]
    waypoints += [{"lat": 31.2, "lon": 121.4 + i * 0.001} for i in range(1, 6)]
    pts = heatmap_service._extract_simplified_points(waypoints, max_points=500)
    gaps = [heatmap_service._haversine_m(a, b) for a, b in itertools.pairwise(pts)]
    assert min(gaps) > 20
    assert max(gaps) - min(gaps) < 2


def test_extract_simplified_points_never_spaces_points_closer_than_the_minimum() -> None:
    """A short track gets as many points as the minimum spacing allows, not max_points."""
    waypoints = [{"lat": 31.2 + i * 0.001, "lon": 121.4} for i in range(3)]
    pts = heatmap_service._extract_simplified_points(waypoints, max_points=500)
    assert len(pts) == math.floor(heatmap_service._haversine_m(pts[0], pts[-1]) / 25) + 1


def test_route_preview_refuses_an_activity_the_user_does_not_own(monkeypatch) -> None:
    import uuid

    import pytest

    import core.exceptions as core_exceptions

    monkeypatch.setattr(heatmap_service.activity_heatmap_crud, "is_activity_owned_by", lambda *_: False)
    with pytest.raises(core_exceptions.NotFoundError):
        heatmap_service.build_route_preview(uuid.uuid4(), uuid.uuid4(), db=None)  # type: ignore[arg-type]


def test_route_preview_simplifies_the_track_and_empties_a_track_without_gps(monkeypatch) -> None:
    import uuid

    ride, empty = uuid.uuid4(), uuid.uuid4()
    waypoints = [{"lat": 40.0 + i * 0.001, "lon": 116.0} for i in range(1000)]
    monkeypatch.setattr(heatmap_service.activity_heatmap_crud, "is_activity_owned_by", lambda *_: True)
    monkeypatch.setattr(
        heatmap_service.activities_contributor_registry,
        "read_gps_waypoints",
        lambda ids, _db: {ride: waypoints} if ids == [ride] else {},
    )

    preview = heatmap_service.build_route_preview(uuid.uuid4(), ride, db=None)  # type: ignore[arg-type]
    assert 2 <= len(preview.points) <= heatmap_service.ROUTE_PREVIEW_MAX_POINTS
    assert preview.points[0] == (116.0, 40.0)
    assert heatmap_service.build_route_preview(uuid.uuid4(), empty, db=None).points == []  # type: ignore[arg-type]


def test_build_heatmap_returns_every_recorded_point_by_default(monkeypatch) -> None:
    import uuid
    from types import SimpleNamespace

    ride = uuid.uuid4()
    # 1 Hz samples, including a stop that repeats the same position.
    waypoints = [{"lat": 40.0 + i * 0.00005, "lon": 116.0} for i in range(300)] + [
        {"lat": 40.015, "lon": 116.0} for _ in range(50)
    ]
    # Adjacent samples on a tight bend must remain distinct even within the same fifth decimal.
    waypoints[1] = {"lat": 40.000001234, "lon": 116.000003456}
    waypoints[2] = {"lat": 40.000002345, "lon": 116.000001234}
    row = SimpleNamespace(
        id=ride,
        name="Ride",
        activity_type="ride",
        start_time=None,
        timezone=None,
        distance=1650.0,
        elevation_gain=None,
        total_timer_time=None,
        average_speed=None,
        average_hr=None,
        average_power=None,
    )
    monkeypatch.setattr(heatmap_service.activity_heatmap_crud, "list_heatmap_activities", lambda *_a, **_k: [row])
    monkeypatch.setattr(
        heatmap_service.activities_contributor_registry,
        "read_gps_waypoints",
        lambda ids, _db: {ride: waypoints},
    )

    raw = heatmap_service.build_heatmap(uuid.uuid4(), db=None)  # type: ignore[arg-type]
    assert len(raw.tracks[0].points) == 350
    assert raw.total_points == 350
    assert raw.tracks[0].points == [(point["lon"], point["lat"]) for point in waypoints]

    resampled = heatmap_service.build_heatmap(uuid.uuid4(), db=None, max_points_per_track=50)  # type: ignore[arg-type]
    assert len(resampled.tracks[0].points) <= 50


def test_build_heatmap_reports_truncation_only_when_more_rides_match_than_the_limit(monkeypatch) -> None:
    import uuid
    from types import SimpleNamespace

    def ride():
        return SimpleNamespace(
            id=uuid.uuid4(),
            name="Ride",
            activity_type="ride",
            start_time=None,
            timezone=None,
            distance=100.0,
            elevation_gain=None,
            total_timer_time=None,
            average_speed=None,
            average_hr=None,
            average_power=None,
        )

    matching = [ride() for _ in range(3)]
    monkeypatch.setattr(
        heatmap_service.activity_heatmap_crud,
        "list_heatmap_activities",
        lambda *_a, limit, **_k: matching[:limit],
    )
    monkeypatch.setattr(
        heatmap_service.activities_contributor_registry,
        "read_gps_waypoints",
        lambda ids, _db: {i: [{"lat": 40.0, "lon": 116.0}, {"lat": 40.001, "lon": 116.0}] for i in ids},
    )

    exact = heatmap_service.build_heatmap(uuid.uuid4(), db=None, limit=3)  # type: ignore[arg-type]
    over = heatmap_service.build_heatmap(uuid.uuid4(), db=None, limit=2)  # type: ignore[arg-type]

    assert (exact.total_activities, exact.truncated) == (3, False)
    assert (over.total_activities, over.truncated) == (2, True)
