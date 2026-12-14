"""A hidden activity (a duplicate import waiting for review) stays out of the rider's totals."""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import insert
from tests._helpers.db import create_sqlite_session

import modules.activities.activity.heatmap_crud as heatmap_crud
import modules.activities.activity.models as activity_models
import modules.activities.activity.summary_crud as summary_crud
import modules.activities.activity.training_crud as training_crud

_USER = uuid.UUID(int=1)
_START = datetime(2024, 5, 10, 8, tzinfo=UTC)


def _ride(*, is_hidden: bool) -> dict[str, object]:
    return {
        "id": uuid.uuid4(),
        "user_id": _USER,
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
