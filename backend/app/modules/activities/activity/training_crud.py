"""Reads behind training analysis: the rides a training-load window covers, and the record rides."""

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import Row, Select, func, select
from sqlalchemy.orm import InstrumentedAttribute, Session
from sqlalchemy.sql.elements import ColumnElement

import modules.activities.activity.constants as activity_constants
import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.models as activity_models
import modules.activities.activity.query as activity_query

_Activity = activity_models.Activity

# SQLAlchemy 2.1 types a statement and its rows by their column types, one parameter per column.
_TrainingSelect = Select[uuid.UUID, str | None, date, Decimal, int, int | None, int | None, int | None]
_TrainingRow = Row[uuid.UUID, str | None, date, Decimal, int, int | None, int | None, int | None]


def _training_select(user_id: uuid.UUID) -> _TrainingSelect:
    """The training columns of a user's visible rides, with each ride's local start date.

    A hidden ride is a duplicate import waiting for review, so it would count the same ride's load twice.
    """
    local_date: ColumnElement[date] = func.date(activity_query.local_start_time_expression())
    return select(
        _Activity.id,
        _Activity.name,
        local_date,
        _Activity.total_timer_time,
        _Activity.distance,
        _Activity.elevation_gain,
        _Activity.normalized_power,
        _Activity.average_hr,
    ).where(
        _Activity.user_id == user_id,
        _Activity.is_hidden.is_(False),
        _Activity.activity_type.in_(activity_constants.PRODUCT_ACTIVITY_TYPE_IDS),
    )


def _to_ref(row: _TrainingRow) -> activity_contracts.ActivityTrainingRef:
    """Build the training reference of one selected row."""
    activity_id, name, local_date, timer, distance, elevation_gain, normalized_power, average_hr = row
    return activity_contracts.ActivityTrainingRef(
        id=activity_id,
        name=name,
        local_date=local_date,
        timer_seconds=float(timer or 0),
        distance_m=int(distance or 0),
        elevation_gain_m=elevation_gain,
        normalized_power=normalized_power,
        average_hr=average_hr,
    )


def get_training_refs(
    user_id: uuid.UUID,
    start_date: date,
    end_date: date,
    db: Session,
) -> list[activity_contracts.ActivityTrainingRef]:
    """Return a user's rides between two local dates, oldest first.

    Args:
        user_id: The rider.
        start_date: First local date to include.
        end_date: Last local date to include.
        db: Database session.

    Returns:
        The rides' training references in start order.
    """
    stmt = (
        _training_select(user_id)
        .where(*activity_query.local_date_range_conditions(start_date, end_date, end_exclusive=False))
        .order_by(_Activity.start_time, _Activity.id)
    )
    return [_to_ref(row) for row in db.execute(stmt).all()]


def get_record_refs(user_id: uuid.UUID, db: Session) -> dict[str, activity_contracts.ActivityTrainingRef]:
    """Return a user's longest, highest-climbing and longest-moving ride.

    Ties go to the earlier ride, the one that set the record.

    Args:
        user_id: The rider.
        db: Database session.

    Returns:
        The record ride per measure (``distance``, ``elevation_gain``, ``moving_time``); a measure no ride has a
        value for is absent.
    """
    measures: dict[str, InstrumentedAttribute[Any]] = {
        "distance": _Activity.distance,
        "elevation_gain": _Activity.elevation_gain,
        "moving_time": _Activity.total_timer_time,
    }
    records: dict[str, activity_contracts.ActivityTrainingRef] = {}
    for key, column in measures.items():
        stmt = (
            _training_select(user_id)
            .where(column.is_not(None), column > 0)
            .order_by(column.desc(), _Activity.start_time, _Activity.id)
            .limit(1)
        )
        row = db.execute(stmt).first()
        if row is not None:
            records[key] = _to_ref(row)
    return records


def get_activities_with_power(
    db: Session,
    *,
    after_id: uuid.UUID | None,
    limit: int,
) -> list[activity_contracts.ActivityOwnerRef]:
    """Return one id-ordered page of activities that recorded power.

    Args:
        db: Database session.
        after_id: Return only activities with an id greater than this.
        limit: Maximum number of rows to return.

    Returns:
        The activities and their owners, ordered by id.
    """
    stmt = select(_Activity.id, _Activity.user_id).where(_Activity.average_power > 0)
    if after_id is not None:
        stmt = stmt.where(_Activity.id > after_id)
    stmt = stmt.order_by(_Activity.id).limit(limit)
    return [activity_contracts.ActivityOwnerRef(id=row[0], user_id=row[1]) for row in db.execute(stmt).all()]
