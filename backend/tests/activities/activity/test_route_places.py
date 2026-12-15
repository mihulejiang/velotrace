"""Transaction boundaries around route geocoding."""

import uuid
from unittest.mock import MagicMock, patch

import pytest
from jasil.providers import GeocodedPlace, GeocodingOutcome
from sqlalchemy import event
from tests._helpers.db import create_sqlite_session_factory
from tests.activities.activity.test_sync import _activity

import modules.activities.activity.route_place_crud as route_place_crud
import modules.activities.activity.route_place_service as service


@pytest.mark.parametrize(("cached", "interrupted"), [(False, False), (True, False), (False, True)])
def test_lookups_run_outside_transactions_and_finished_points_are_committed(cached, interrupted):
    user_id, activity_id = uuid.uuid4(), uuid.uuid4()
    waypoints = [{"lat": 40 + i * 0.009, "lon": 116.0} for i in range(4)]
    samples = service.sample_route(waypoints)
    factory = create_sqlite_session_factory()
    with factory.begin() as setup:
        setup.add(_activity(user_id=user_id, id=activity_id))
        if cached:
            route_place_crud.save_point(
                activity_id, *samples[0], setup, names=("Start", None, None), next_lookup_at=None
            )

    commits = []
    geocoding = MagicMock()
    with (
        factory() as db,
        patch.object(
            service.activities_contributor_registry, "read_gps_waypoints", return_value={activity_id: waypoints}
        ),
        patch.object(route_place_crud, "save_point", wraps=route_place_crud.save_point) as save,
    ):
        event.listen(db, "after_commit", commits.append)

        def lookup(*args, **kwargs):
            assert commits == [db]
            assert not db.in_transaction()
            save.assert_not_called()
            if interrupted and geocoding.lookup.call_count == 2:
                raise RuntimeError("lookup interrupted")
            return GeocodingOutcome(place=GeocodedPlace(locality="Town"))

        geocoding.lookup.side_effect = lookup
        if interrupted:
            with pytest.raises(RuntimeError, match="lookup interrupted"):
                service.list_route_places(activity_id, user_id, geocoding, db)
        else:
            result = service.list_route_places(activity_id, user_id, geocoding, db)
            assert result.complete
        assert commits == [db, db]
        assert geocoding.lookup.call_count == (2 if interrupted else len(samples) - int(cached))

    with factory() as reader:
        places = route_place_crud.list_for_activity(activity_id, reader)
        expected = [("Start" if cached and distance == 0 else "Town") for distance, _, _ in samples]
        assert [row.locality for row in places] == (["Town"] if interrupted else expected)
    factory.kw["bind"].dispose()
