"""Unit tests for explorer tiles and the Eddington number."""

import uuid

import modules.activities.activity.eddington_service as eddington_service
import modules.activities.activity.explorer_service as explorer_service


def _block(x0: int, y0: int, w: int, h: int) -> set[tuple[int, int]]:
    return {(x, y) for x in range(x0, x0 + w) for y in range(y0, y0 + h)}


def test_a_point_maps_to_the_standard_zoom_14_tile() -> None:
    # Tiananmen, Beijing: z14 tile 13489/6208 by the OSM slippy-map formula.
    x, y = explorer_service.lonlat_to_tile(116.3975, 39.9087)
    assert (int(x), int(y)) == (13489, 6208)


def test_a_sparse_track_fills_the_tiles_between_samples() -> None:
    # Two samples ~10 tiles apart along one row: every tile in between is crossed.
    tiles = explorer_service.tiles_of_track([(116.30, 39.90), (116.52, 39.90)])
    xs = sorted(x for x, _ in tiles)
    assert xs == list(range(xs[0], xs[-1] + 1))
    assert len({y for _, y in tiles}) == 1


def test_max_cluster_counts_tiles_whose_four_neighbours_are_explored() -> None:
    tiles = _block(0, 0, 5, 5) | _block(10, 10, 3, 3)
    cluster = explorer_service.max_cluster(tiles)
    # Inner 3x3 of the 5x5 block; the 3x3 block only has its centre (1 tile).
    assert cluster == _block(1, 1, 3, 3)


def test_max_square_finds_the_largest_full_square() -> None:
    tiles = _block(0, 0, 4, 6) | _block(20, 20, 5, 5) - {(22, 22)}
    assert explorer_service.max_square(tiles) == (0, 0, 4)
    assert explorer_service.max_square(_block(3, 7, 2, 2)) == (3, 7, 2)
    assert explorer_service.max_square(set()) is None


def test_build_explorer_scores_the_rides(monkeypatch) -> None:
    ride = uuid.uuid4()

    class Row:
        id = ride

    monkeypatch.setattr(explorer_service.activity_heatmap_crud, "list_heatmap_activities", lambda *a, **k: [Row()])
    monkeypatch.setattr(
        explorer_service.activities_contributor_registry,
        "read_gps_waypoints",
        lambda ids, db: {ride: [{"lat": 39.90, "lon": 116.30}, {"lat": None, "lon": 1}, {"lat": 39.90, "lon": 116.52}]},
    )
    result = explorer_service.build_explorer(uuid.uuid4(), db=None)  # type: ignore[arg-type]
    assert result.rides == 1
    assert result.tile_count == len(result.tiles) >= 10
    assert result.square_size == 1 and result.cluster_size == 0


def _stub_rides(monkeypatch, available: int) -> list[int]:
    """Serve ``available`` one-point rides from the heatmap query, honouring its ``limit``; return the limits asked."""
    rides = [uuid.uuid4() for _ in range(available)]
    limits: list[int] = []

    class Row:
        def __init__(self, ride_id: uuid.UUID) -> None:
            self.id = ride_id

    def list_heatmap_activities(*args, limit: int, **kwargs) -> list[Row]:
        limits.append(limit)
        return [Row(ride_id) for ride_id in rides[:limit]]

    monkeypatch.setattr(explorer_service.activity_heatmap_crud, "list_heatmap_activities", list_heatmap_activities)
    monkeypatch.setattr(
        explorer_service.activities_contributor_registry,
        "read_gps_waypoints",
        lambda ids, db: {ride_id: [{"lat": 39.90, "lon": 116.30}] for ride_id in ids},
    )
    return limits


def test_build_explorer_with_exactly_the_maximum_rides_is_not_truncated(monkeypatch) -> None:
    monkeypatch.setattr(explorer_service, "MAX_EXPLORER_RIDES", 3)
    _stub_rides(monkeypatch, available=3)
    result = explorer_service.build_explorer(uuid.uuid4(), db=None)  # type: ignore[arg-type]
    assert result.rides == 3
    assert result.truncated is False


def test_build_explorer_with_more_than_the_maximum_rides_counts_the_maximum_and_is_truncated(monkeypatch) -> None:
    monkeypatch.setattr(explorer_service, "MAX_EXPLORER_RIDES", 3)
    limits = _stub_rides(monkeypatch, available=5)
    result = explorer_service.build_explorer(uuid.uuid4(), db=None)  # type: ignore[arg-type]
    assert limits == [4]
    assert result.rides == 3
    assert result.truncated is True


def test_eddington_number() -> None:
    assert eddington_service.eddington([]) == 0
    assert eddington_service.eddington([5, 5, 5]) == 3
    assert eddington_service.eddington([100, 3, 2, 1]) == 2
    assert eddington_service.eddington([10] * 12) == 10


def test_build_eddington_reports_days_needed_for_the_next_number(monkeypatch) -> None:
    # 12 days of 21 km and 3 days of 40 km: E = 15 km.
    meters = [21_000.0] * 12 + [40_000.0] * 3
    monkeypatch.setattr(eddington_service.activity_summary_crud, "get_daily_distances", lambda *a, **k: meters)
    result = eddington_service.build_eddington(uuid.uuid4(), db=None)  # type: ignore[arg-type]

    assert result.ride_days == 15
    assert result.km.number == 15
    assert result.km.next_target == 16
    assert result.km.days_at_next == 15 and result.km.days_needed == 1
    assert result.km.days_at_least[0] == 15 and result.km.days_at_least[20] == 15
    assert result.mi.number == 13  # 21 km = 13.05 mi
