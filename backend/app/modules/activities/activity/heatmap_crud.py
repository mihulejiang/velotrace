"""CRUD operations for activity heatmap queries."""

import uuid
from dataclasses import dataclass
from datetime import date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

import modules.activities.activity.constants as activity_constants
import modules.activities.activity.models as activity_models
import modules.activities.activity.query as activity_query


@dataclass(frozen=True, slots=True)
class HeatmapActivityRow:
    """Lightweight activity metadata projection for heatmap assembly."""

    id: uuid.UUID
    name: str
    activity_type: activity_constants.ActivityType
    start_time: datetime | None
    timezone: str | None
    distance: float
    elevation_gain: float | None
    total_timer_time: float | None
    average_speed: float | None
    average_hr: float | None
    average_power: float | None
    hidden_fields: list[str]


def list_heatmap_activities(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    activity_type: activity_constants.ActivityType | None = None,
    sport: str | None = None,
    offset: int = 0,
    compare_distance: float | None = None,
    limit: int = 500,
) -> list[HeatmapActivityRow]:
    """Fetch the owner's visible activities matching heatmap filters.

    Args:
        user_id: Authenticated owner ID.
        db: Database session.
        start_date: Optional inclusive local start date.
        end_date: Optional inclusive local end date.
        activity_type: Optional single activity type filter.
        sport: Optional sport group key from ``ACTIVITY_TYPES_BY_SPORT`` (e.g. ``"bike"``).
        offset: Number of filtered activity rows already inspected.
        compare_distance: Optional reference length in metres for the route comparison shortlist.
        limit: Maximum number of most recent activities to read.

    Returns:
        Lightweight activity rows ordered newest first.
    """
    privacy = (
        activity_models.Activity.hide_map,
        activity_models.Activity.hide_start_time,
        activity_models.Activity.hide_location,
        activity_models.Activity.hide_elevation,
        activity_models.Activity.hide_speed,
        activity_models.Activity.hide_hr,
        activity_models.Activity.hide_power,
    )
    stmt = select(
        *privacy,
        activity_models.Activity.id,
        activity_models.Activity.name,
        activity_models.Activity.activity_type,
        activity_models.Activity.start_time,
        activity_models.Activity.timezone,
        activity_models.Activity.distance,
        activity_models.Activity.elevation_gain,
        activity_models.Activity.total_timer_time,
        activity_models.Activity.average_speed,
        activity_models.Activity.average_hr,
        activity_models.Activity.average_power,
    ).where(
        activity_models.Activity.user_id == user_id,
        # A hidden activity is a duplicate import waiting for review; drawing it would trace the ride twice.
        activity_models.Activity.is_hidden.is_(False),
    )

    date_conditions = activity_query.local_date_range_conditions(
        start_date,
        end_date,
        end_exclusive=False,
    )
    if date_conditions:
        stmt = stmt.where(*date_conditions)

    if activity_type is not None:
        stmt = stmt.where(activity_models.Activity.activity_type == activity_type.stored)
    elif sport is not None:
        sport_type_ids = activity_constants.ACTIVITY_TYPES_BY_SPORT.get(sport)
        if sport_type_ids:
            stmt = stmt.where(activity_models.Activity.activity_type.in_(sport_type_ids))
    else:
        stmt = stmt.where(activity_models.Activity.activity_type.in_(activity_constants.PRODUCT_ACTIVITY_TYPE_IDS))

    if compare_distance is not None:
        # Keep possible shared sections and rides without a reliable recorded length.
        distance = activity_models.Activity.distance
        stmt = stmt.where(
            distance.is_(None) | (distance <= 0) | distance.between(compare_distance * 0.3, compare_distance / 0.3)
        )
    stmt = (
        stmt.order_by(activity_models.Activity.start_time.desc().nullslast(), activity_models.Activity.id.desc())
        .offset(offset)
        .limit(limit)
    )

    rows = db.execute(stmt).all()
    return [
        HeatmapActivityRow(
            id=row.id,
            hidden_fields=[field.key for field in privacy if getattr(row, field.key)],
            name=row.name or activity_constants.DEFAULT_ACTIVITY_NAME,
            activity_type=activity_constants.ActivityType.from_stored(row.activity_type),
            start_time=row.start_time,
            timezone=row.timezone,
            distance=float(row.distance or 0),
            elevation_gain=float(row.elevation_gain) if row.elevation_gain is not None else None,
            total_timer_time=float(row.total_timer_time) if row.total_timer_time is not None else None,
            average_speed=float(row.average_speed) if row.average_speed is not None else None,
            average_hr=float(row.average_hr) if row.average_hr is not None else None,
            average_power=float(row.average_power) if row.average_power is not None else None,
        )
        for row in rows
    ]


def is_activity_owned_by(activity_id: uuid.UUID, user_id: uuid.UUID, db: Session) -> bool:
    """Return whether ``activity_id`` exists and belongs to ``user_id``.

    Args:
        activity_id: Activity identifier.
        user_id: Requesting user.
        db: Database session.

    Returns:
        ``True`` only for the owner's own activity.
    """
    stmt = select(activity_models.Activity.id).where(
        activity_models.Activity.id == activity_id,
        activity_models.Activity.user_id == user_id,
    )
    return db.execute(stmt).first() is not None
