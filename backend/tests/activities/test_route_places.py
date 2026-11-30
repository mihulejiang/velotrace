"""Unit tests for the place names along an activity route (ride film place cards)."""

import itertools
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from jasil.providers import GeocodedPlace, GeocodingOutcome

import core.exceptions as core_exceptions
import modules.activities.activity.route_place_service as service

ACTIVITY = uuid.uuid4()
USER = uuid.uuid4()


def _north(km: float, step_m: float = 100) -> list[dict]:
    """Waypoints heading north from 40N 116E, one every `step_m` metres, for `km` kilometres."""
    n = int(km * 1000 / step_m)
    return [{"lat": 40 + i * step_m / 111_195, "lon": 116.0} for i in range(n + 1)]


class _Db:
    def __init__(self) -> None:
        self.commits = 0

    def commit(self) -> None:
        self.commits += 1


@pytest.fixture
def store(monkeypatch):
    """In-memory route_place_crud with the activity owned and a 12 km route."""
    rows: dict[int, SimpleNamespace] = {}

    def save_point(activity_id, distance_m, lat, lon, db, *, names, next_lookup_at):
        locality, sublocality, region = names if names is not None else (None, None, None)
        rows[distance_m] = SimpleNamespace(
            distance_m=distance_m,
            latitude=lat,
            longitude=lon,
            locality=locality,
            sublocality=sublocality,
            region=region,
            resolved=names is not None,
            next_lookup_at=next_lookup_at,
        )

    monkeypatch.setattr(service.activity_service, "owns_activity", lambda a, u, db: u == USER)
    monkeypatch.setattr(
        service.activity_streams_integration,
        "get_stream_for_derivation",
        lambda *_: SimpleNamespace(stream_waypoints=_north(12)),
    )
    monkeypatch.setattr(
        service.route_place_crud, "list_for_activity", lambda *_: sorted(rows.values(), key=lambda r: r.distance_m)
    )
    monkeypatch.setattr(service.route_place_crud, "save_point", save_point)
    return rows


def _provider(*outcomes: GeocodingOutcome) -> MagicMock:
    provider = MagicMock()
    provider.lookup.side_effect = list(outcomes)
    return provider


def test_sample_route_spaces_points_evenly_with_start_and_finish() -> None:
    samples = service.sample_route(_north(12))
    distances = [d for d, _, _ in samples]
    assert distances[0] == 0
    assert distances[-1] == pytest.approx(12_000, abs=2)
    assert len(samples) == 13
    gaps = [b - a for a, b in itertools.pairwise(distances)]
    assert all(abs(g - 1000) <= 2 for g in gaps)


def test_sample_route_spacing_bounds() -> None:
    assert len(service.sample_route(_north(2))) == 3  # 800 m minimum spacing: 0, 800, 2000
    long_ride = service.sample_route(_north(200, step_m=500))
    assert all(b - a <= 10_000 + 2 for (a, _, _), (b, _, _) in itertools.pairwise(long_ride))
    assert service.sample_route([{"lat": 40, "lon": 116}]) == []
    assert service.sample_route([{"lat": None, "lon": 116}, {"lat": 40, "lon": 116}]) == []


def test_looks_up_every_point_once_and_reports_complete(store) -> None:
    place = GeocodedPlace(locality="北京市", sublocality="海淀区", region="北京市")
    provider = _provider(*[GeocodingOutcome(place=place)] * 13)
    result = service.list_route_places(ACTIVITY, USER, provider, _Db())
    assert result.complete is True
    assert len(result.places) == 13
    assert result.places[0].sublocality == "海淀区"
    assert provider.lookup.call_count == 13
    again = service.list_route_places(ACTIVITY, USER, _provider(), _Db())
    assert again.complete is True


def test_nothing_there_is_answered_but_asked_again_a_day_later(store) -> None:
    provider = _provider(*[GeocodingOutcome()] * 13)
    result = service.list_route_places(ACTIVITY, USER, provider, _Db())
    assert result.complete is True
    assert all(p.locality is None for p in result.places)
    assert service.list_route_places(ACTIVITY, USER, _provider(), _Db()).complete is True
    # Geocoding switched off answers "nothing here" too; once the day is up the points are asked again.
    for row in store.values():
        row.next_lookup_at = datetime.now(UTC) - timedelta(seconds=1)
    found = _provider(*[GeocodingOutcome(place=GeocodedPlace(locality="C"))] * 13)
    result = service.list_route_places(ACTIVITY, USER, found, _Db())
    assert found.lookup.call_count == 13
    assert {p.locality for p in result.places} == {"C"}


def test_held_back_lookup_stops_the_pass_and_waits_for_its_retry_time(store) -> None:
    retry_at = datetime.now(UTC) + timedelta(minutes=5)
    provider = _provider(
        GeocodingOutcome(place=GeocodedPlace(locality="A")),
        GeocodingOutcome(retry_at=retry_at),
    )
    result = service.list_route_places(ACTIVITY, USER, provider, _Db())
    assert result.complete is False
    assert [p.distance_m for p in result.places] == [0]
    assert provider.lookup.call_count == 2
    # The held-back point is skipped until its retry time; the next ones are asked.
    later = _provider(*[GeocodingOutcome(place=GeocodedPlace(locality="B"))] * 11)
    result = service.list_route_places(ACTIVITY, USER, later, _Db())
    assert later.lookup.call_count == 11
    assert result.complete is False
    assert len(result.places) == 12


def test_time_budget_leaves_the_rest_for_the_next_request(store) -> None:
    provider = _provider(GeocodingOutcome(place=GeocodedPlace(locality="A")))
    result = service.list_route_places(ACTIVITY, USER, provider, _Db(), budget_seconds=0)
    assert provider.lookup.call_count == 0
    assert result.complete is False


def test_someone_elses_activity_is_not_found(store) -> None:
    with pytest.raises(core_exceptions.NotFoundError):
        service.list_route_places(ACTIVITY, uuid.uuid4(), _provider(), _Db())
