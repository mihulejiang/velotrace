"""Migration 15's rewrites run against real PostgreSQL numerics."""

import uuid

import pytest
from sqlalchemy import select

import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.crud as activity_crud
import modules.activities.activity.models as activity_models
import modules.activities.activity_laps.crud as activity_laps_crud
import modules.activities.activity_laps.models as activity_laps_models
from tests._helpers.db import ensure_user

_USER = uuid.UUID(int=1)

_PRIVACY_FLAGS = (
    "hide_start_time",
    "hide_location",
    "hide_map",
    "hide_hr",
    "hide_power",
    "hide_cadence",
    "hide_elevation",
    "hide_speed",
    "hide_pace",
    "hide_laps",
    "hide_workout_sets_steps",
    "hide_gear",
)


def _add(factory, name: str, average_speed: float | None) -> uuid.UUID:
    ensure_user(factory, _USER)
    with factory() as db:
        activity = activity_crud.create_activity(
            activity_contracts.ActivityCore(
                user_id=_USER,
                name=name,
                distance=21431,
                activity_type=1,
                start_time="2026-12-02T07:07:00",
                end_time="2026-12-02T08:08:46",
                timezone="UTC",
                total_elapsed_time=3706.0,
                total_timer_time=3706.0,
                average_speed=average_speed,
                visibility=0,
                **{flag: False for flag in _PRIVACY_FLAGS},
            ),
            db,
        )
        activity_laps_crud.create_activity_laps(
            [
                {
                    "start_time": "2026-12-02T07:07:00",
                    "total_elapsed_time": 200.0,
                    "total_timer_time": 200.0,
                    "total_distance": 1000.0,
                    "enhanced_avg_speed": 7.0,
                    "enhanced_avg_pace": 1 / 7.0,
                }
            ],
            activity.id,
            db,
        )
        db.commit()
        return activity.id


def _speeds(factory, activity_id: uuid.UUID):
    with factory() as db:
        activity = db.get(activity_models.Activity, activity_id)
        laps = activity_laps_models.ActivityLaps
        lap = db.scalars(select(laps).where(laps.activity_id == activity_id)).one()
        return activity.average_speed, activity.version, lap.enhanced_avg_speed, lap.enhanced_avg_pace


def test_rewrites_the_named_rides_and_laps_as_distance_over_time_and_leaves_the_rest(pg_factory):
    gpx = _add(pg_factory, "GPX", 7.2955548454)
    fit = _add(pg_factory, "FIT", 7.2955548454)
    _, version_before, _, _ = _speeds(pg_factory, gpx)

    with pg_factory() as db:
        activity_crud.rewrite_average_speed_from_timer_time([gpx], db)
        activity_laps_crud.rewrite_lap_average_speed_from_timer_time([gpx], db)
        db.commit()

    speed, version, lap_speed, lap_pace = _speeds(pg_factory, gpx)
    assert float(speed) == pytest.approx(21431 / 3706, rel=1e-6)
    assert version == version_before
    assert float(lap_speed) == pytest.approx(5.0)
    assert float(lap_pace) == pytest.approx(0.2)
    assert float(_speeds(pg_factory, fit)[0]) == pytest.approx(7.2955548454)


def test_a_ride_with_no_stored_average_speed_keeps_none(pg_factory):
    gpx = _add(pg_factory, "GPX", None)

    with pg_factory() as db:
        activity_crud.rewrite_average_speed_from_timer_time([gpx], db)
        db.commit()

    assert _speeds(pg_factory, gpx)[0] is None
