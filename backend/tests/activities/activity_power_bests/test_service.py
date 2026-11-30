"""Tests for the power-bests service."""

import uuid
from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from modules.activities.activity.contracts import ActivityOwnerRef, ActivityTrainingRef

_SVC = "modules.activities.activity_power_bests.service"
OWNER = uuid.UUID(int=1)
OTHER = uuid.UUID(int=2)
RIDE_A = uuid.UUID(int=10)
RIDE_B = uuid.UUID(int=11)


def _ride(activity_id: uuid.UUID, day: int) -> ActivityTrainingRef:
    return ActivityTrainingRef(
        id=activity_id, name=f"ride {day}", local_date=date(2026, 11, day), timer_seconds=3600, distance_m=30000
    )


class TestComputePowerBests:
    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.activity_streams_integration")
    @patch(f"{_SVC}.activity_integration")
    def test_stores_bests_from_the_power_stream(self, activity, streams, crud):
        from modules.activities.activity_power_bests.service import compute_power_bests

        activity.filter_existing_activity_ids.return_value = {RIDE_A}
        streams.get_stream_for_derivation.return_value = SimpleNamespace(
            stream_waypoints=[
                {"time": "2026-11-20T07:00:00", "power": 250},
                {"time": "2026-11-20T07:00:04", "power": 250},
            ]
        )
        db = MagicMock()

        assert compute_power_bests(RIDE_A, OWNER, db) is True

        crud.upsert_power_bests.assert_called_once_with(RIDE_A, OWNER, {1: 250, 5: 250}, db)
        db.commit.assert_called_once()

    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.activity_streams_integration")
    @patch(f"{_SVC}.activity_integration")
    def test_a_ride_without_power_gets_an_empty_row(self, activity, streams, crud):
        from modules.activities.activity_power_bests.service import compute_power_bests

        activity.filter_existing_activity_ids.return_value = {RIDE_A}
        streams.get_stream_for_derivation.return_value = None

        compute_power_bests(RIDE_A, OWNER, MagicMock())

        assert crud.upsert_power_bests.call_args.args[2] == {}

    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.activity_integration")
    def test_skips_a_deleted_activity(self, activity, crud):
        from modules.activities.activity_power_bests.service import compute_power_bests

        activity.filter_existing_activity_ids.return_value = set()

        assert compute_power_bests(RIDE_A, OWNER, MagicMock()) is False
        crud.upsert_power_bests.assert_not_called()


class TestBackfill:
    @patch(f"{_SVC}.compute_power_bests", return_value=True)
    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.activity_integration")
    def test_computes_only_the_missing_ones_page_by_page(self, activity, crud, compute):
        from modules.activities.activity_power_bests.service import backfill_missing_power_bests

        activity.list_activities_with_power.side_effect = [
            [ActivityOwnerRef(id=RIDE_A, user_id=OWNER), ActivityOwnerRef(id=RIDE_B, user_id=OWNER)],
            [],
        ]
        crud.get_computed_ids.return_value = {RIDE_A}
        db = MagicMock()

        assert backfill_missing_power_bests(db) == 1

        compute.assert_called_once_with(RIDE_B, OWNER, db)
        assert activity.list_activities_with_power.call_args_list[1].kwargs["after_id"] == RIDE_B


class TestReadActivityPowerCurve:
    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.activity_integration")
    def test_owner_reads_the_curve_shortest_first(self, activity, crud):
        from modules.activities.activity_power_bests.service import read_activity_power_curve

        activity.resolve_readable_parent.return_value = SimpleNamespace(user_id=OWNER, hide_power=True)
        crud.get_power_bests.return_value = {60: 300, 1: 800}

        curve = read_activity_power_curve(RIDE_A, OWNER, MagicMock())

        assert [(p.duration_seconds, p.watts) for p in curve.points] == [(1, 800), (60, 300)]

    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.activity_integration")
    def test_hidden_power_reads_empty_to_others(self, activity, crud):
        from modules.activities.activity_power_bests.service import read_activity_power_curve

        activity.resolve_readable_parent.return_value = SimpleNamespace(user_id=OWNER, hide_power=True)

        assert read_activity_power_curve(RIDE_A, OTHER, MagicMock()).points == []
        crud.get_power_bests.assert_not_called()

    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.activity_integration")
    def test_unreadable_ride_reads_empty(self, activity, crud):
        from modules.activities.activity_power_bests.service import read_activity_power_curve

        activity.resolve_readable_parent.return_value = None

        assert read_activity_power_curve(RIDE_A, OTHER, MagicMock()).points == []


class TestReadPowerCurve:
    @patch(f"{_SVC}.power_bests_crud")
    @patch(f"{_SVC}.users_integration")
    @patch(f"{_SVC}.activity_integration")
    def test_best_per_duration_with_the_ride_that_set_it(self, activity, users, crud):
        from modules.activities.activity_power_bests.service import read_power_curve

        users.local_today.return_value = date(2026, 11, 30)
        activity.list_training_refs.return_value = [_ride(RIDE_A, 20), _ride(RIDE_B, 23)]
        crud.get_power_bests_for_activities.return_value = {RIDE_A: {1: 900, 60: 400}, RIDE_B: {1: 950, 60: 400}}

        curve = read_power_curve(OWNER, MagicMock())

        assert curve.end_date == date(2026, 11, 30)
        assert curve.rides_with_power == 2
        by_duration = {p.duration_seconds: p for p in curve.points}
        assert (by_duration[1].watts, by_duration[1].activity_id) == (950, RIDE_B)
        # A tie goes to the earlier ride.
        assert (by_duration[60].watts, by_duration[60].activity_id) == (400, RIDE_A)
        assert set(by_duration) == {1, 60}
