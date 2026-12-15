"""A hidden activity (a duplicate import waiting for review) stays out of the rider's totals."""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace

import pytest
from sqlalchemy import delete, insert
from tests._helpers.db import create_sqlite_session

import modules.activities.activity.crud as activity_crud
import modules.activities.activity.footprint_photo_crud as footprint_photo_crud
import modules.activities.activity.heatmap_crud as heatmap_crud
import modules.activities.activity.models as activity_models
import modules.activities.activity.service as activity_service
import modules.activities.activity.summary_crud as summary_crud
import modules.activities.activity.training_crud as training_crud
import modules.gears.contracts as gears_contracts

_USER = uuid.UUID(int=1)
_GEAR = uuid.UUID(int=2)
_START = datetime(2024, 5, 10, 8, tzinfo=UTC)


def _ride(*, is_hidden: bool) -> dict[str, object]:
    return {
        "id": uuid.uuid4(),
        "user_id": _USER,
        "gear_id": _GEAR,
        "activity_type": 4,
        "distance": 40000,
        "elevation_gain": 500,
        "start_time": _START,
        "end_time": datetime(2024, 5, 10, 10, tzinfo=UTC),
        "created_at": datetime(2024, 5, 10, 10, tzinfo=UTC),
        "total_elapsed_time": Decimal("7200"),
        "total_timer_time": Decimal("7000"),
        "normalized_power": 200,
        "visibility": 0,
        "is_hidden": is_hidden,
        "hide_start_time": False,
        "hide_location": False,
        "hide_map": False,
        "hide_hr": False,
        "hide_power": False,
        "hide_cadence": False,
        "hide_elevation": False,
        "hide_speed": False,
        "hide_pace": False,
        "hide_laps": False,
        "hide_workout_sets_steps": False,
        "hide_gear": False,
    }


@pytest.fixture
def db():
    """One ride imported twice: the original and its hidden duplicate."""
    session = create_sqlite_session()
    connection = session.connection().connection.driver_connection
    connection.create_function("timezone", 2, lambda _timezone, value: value)
    original, duplicate = _ride(is_hidden=False), _ride(is_hidden=True)
    session.execute(insert(activity_models.Activity), [original, duplicate])
    session.commit()
    session.info["original_id"] = original["id"]
    try:
        yield session
    finally:
        session.close()
        session.bind.dispose()


def test_summary_counts_the_ride_once(db):
    yearly = summary_crud.get_yearly_summary(user_id=_USER, year=2024, db=db)
    lifetime = summary_crud.get_lifetime_summary(user_id=_USER, db=db)
    days = summary_crud.get_daily_distances(_USER, db)

    assert (yearly.activity_count, yearly.total_distance) == (1, 40000)
    assert (lifetime.activity_count, lifetime.total_distance) == (1, 40000)
    assert [float(day) for day in days] == [40000]


def test_training_load_counts_the_ride_once(db):
    refs = training_crud.get_training_refs(_USER, date(2024, 5, 1), date(2024, 5, 31), db)
    records = training_crud.get_record_refs(_USER, db)

    assert [ref.id for ref in refs] == [db.info["original_id"]]
    assert {ref.id for ref in records.values()} == {db.info["original_id"]}


def test_heatmap_draws_the_ride_once(db):
    rows = heatmap_crud.list_heatmap_activities(_USER, db)

    assert [row.id for row in rows] == [db.info["original_id"]]


def test_owner_stats_count_the_ride_once(db):
    totals = activity_crud.sum_user_activities_per_timeframe_by_type(_USER, _START, _START, db, user_is_owner=True)

    assert [(row.activity_type, row.distance, row.time) for row in totals] == [(4, 40000, 7000)]


def test_owner_profile_excludes_duplicates_while_the_activity_list_counts_both(db, monkeypatch):
    monkeypatch.setattr(
        activity_service.users_integration, "get_user", lambda *_: SimpleNamespace(first_day_of_week="monday")
    )

    summary = activity_service.user_profile_summary(_USER, _USER, db, anchor=_START.date())

    assert (summary.month_activity_count, summary.month_stats.bike.distance) == (1, 40000)
    assert activity_crud.count_user_activities(_USER, db, user_is_owner=True) == 2


def test_gear_usage_counts_the_ride_once(db):
    assert activity_crud.sum_gear_usage(_GEAR, _USER, db) == gears_contracts.UsageTotals(distance=40000, time=7000)


def test_gear_window_counts_the_ride_once(db):
    window = gears_contracts.UsageWindow(key=uuid.uuid4(), start_date=_START.date(), end_date=_START.date())

    assert activity_crud.sum_gear_usage_by_window(_GEAR, _USER, [window], db) == {
        window.key: gears_contracts.UsageTotals(distance=40000, time=7000)
    }


def test_photo_windows_include_the_ride_once(db):
    assert len(footprint_photo_crud.list_ride_windows(_USER, db)) == 1


@pytest.mark.parametrize(("taken_at", "taken_local"), [(_START, None), (None, _START.replace(tzinfo=None))])
def test_photo_cannot_match_a_hidden_duplicate_after_removing_the_original(db, taken_at, taken_local):
    db.execute(delete(activity_models.Activity).where(activity_models.Activity.id == db.info["original_id"]))

    assert footprint_photo_crud.find_covering_activity(_USER, taken_at, taken_local, db) is None
