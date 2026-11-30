"""CRUD operations for the place names along activity routes."""

import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

import modules.activities.activity.models as activity_models

RoutePlace = activity_models.ActivityRoutePlace


def list_for_activity(activity_id: uuid.UUID, db: Session) -> list[RoutePlace]:
    """Return the activity's stored route points, in route order."""
    return list(
        db.execute(
            select(RoutePlace).where(RoutePlace.activity_id == activity_id).order_by(RoutePlace.distance_m)
        ).scalars()
    )


def save_point(
    activity_id: uuid.UUID,
    distance_m: int,
    latitude: float,
    longitude: float,
    db: Session,
    *,
    names: tuple[str | None, str | None, str | None] | None,
    next_lookup_at: datetime | None,
) -> None:
    """Stage a point's lookup result, updating the row for that distance when there is one.

    Args:
        activity_id: The activity.
        distance_m: Distance from the start in metres.
        latitude: Latitude in degrees.
        longitude: Longitude in degrees.
        db: Database session.
        names: ``(locality, sublocality, region)`` for a final answer (all ``None`` when nothing is
            there), or ``None`` when the lookup was held back.
        next_lookup_at: When to ask again after a held-back lookup.
    """
    row = db.execute(
        select(RoutePlace).where(RoutePlace.activity_id == activity_id, RoutePlace.distance_m == distance_m)
    ).scalar_one_or_none()
    if row is None:
        row = RoutePlace(activity_id=activity_id, distance_m=distance_m, latitude=latitude, longitude=longitude)
        db.add(row)
    row.latitude = latitude
    row.longitude = longitude
    row.resolved = names is not None
    row.locality, row.sublocality, row.region = names if names is not None else (None, None, None)
    row.next_lookup_at = next_lookup_at
