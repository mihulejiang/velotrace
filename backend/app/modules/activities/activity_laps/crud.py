"""Activity laps CRUD operations."""

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy import update as sa_update
from sqlalchemy.orm import Session

import modules.activities.activity_laps.models as activity_laps_models
import modules.activities.activity_laps.schema as activity_laps_schema
import modules.activities.activity_laps.serializers as activity_laps_serializers


def get_activity_laps(
    activity_id: uuid.UUID,
    db: Session,
    *,
    page_number: int = 1,
    num_records: int = 200,
) -> list[activity_laps_schema.ActivityLapsRead]:
    """Retrieve one page of an activity's laps, in recorded order.

    Performs no access check: whether the caller may read these rows is decided
    by :mod:`modules.activities.activity_laps.service`.

    Args:
        activity_id: The activity ID.
        db: Database session.
        page_number: 1-based page number.
        num_records: Page size.

    Returns:
        The page of laps, empty when the activity has none.
    """
    stmt = (
        select(activity_laps_models.ActivityLaps)
        .where(activity_laps_models.ActivityLaps.activity_id == activity_id)
        # Laps are recorded in start order; the id only breaks a tie so paging is stable.
        .order_by(activity_laps_models.ActivityLaps.start_time, activity_laps_models.ActivityLaps.id)
        .offset((page_number - 1) * num_records)
        .limit(num_records)
    )
    activity_laps = db.scalars(stmt).all()

    return [activity_laps_serializers.to_read_schema(lap) for lap in activity_laps]


def count_activity_laps(activity_id: uuid.UUID, db: Session) -> int:
    """Count an activity's laps.

    Args:
        activity_id: The activity ID.
        db: Database session.

    Returns:
        The total number of laps.
    """
    stmt = select(func.count()).select_from(
        select(activity_laps_models.ActivityLaps.id)
        .where(activity_laps_models.ActivityLaps.activity_id == activity_id)
        .subquery()
    )
    return db.scalar(stmt) or 0


def get_activities_laps(
    activity_ids: list[uuid.UUID],
    db: Session,
) -> list[activity_laps_schema.ActivityLapsRead]:
    """Retrieve the laps of several activities at once.

    Performs no access check and joins no parent row: which activities the
    caller may read is decided before this is reached, by the activities
    integration service that owns them.

    Args:
        activity_ids: The activities to read, already scoped to the caller.
        db: Database session.

    Returns:
        The laps of those activities, empty when there are none.
    """
    if not activity_ids:
        return []

    stmt = select(activity_laps_models.ActivityLaps).where(
        activity_laps_models.ActivityLaps.activity_id.in_(activity_ids)
    )
    return [activity_laps_serializers.to_read_schema(row) for row in db.scalars(stmt).all()]


def create_activity_laps(
    activity_laps: Sequence[Mapping[str, object]],
    activity_id: uuid.UUID,
    db: Session,
) -> None:
    """Stage activity laps for an activity (flushed, not committed).

    Args:
        activity_laps: Lap rows from a parser, a provider or a profile archive.
        activity_id: The parent activity ID.
        db: Database session.
    """
    laps = [activity_laps_serializers.to_orm(lap, activity_id) for lap in activity_laps]

    db.add_all(laps)
    db.flush()


def rewrite_lap_average_speed_from_timer_time(activity_ids: Sequence[uuid.UUID], db: Session) -> None:
    """Stage each lap's average speed and pace as its distance over its timer time.

    Laps with no timer time or no distance are left as they are; the caller commits.

    Args:
        activity_ids: The activities whose laps to rewrite.
        db: Database session.
    """
    if not activity_ids:
        return
    lap = activity_laps_models.ActivityLaps
    db.execute(
        sa_update(lap)
        .where(lap.activity_id.in_(activity_ids), lap.total_timer_time > 0, lap.total_distance > 0)
        .values(
            enhanced_avg_speed=lap.total_distance / lap.total_timer_time,
            enhanced_avg_pace=lap.total_timer_time / lap.total_distance,
        )
    )
    db.flush()


def gpx_lap_windows(activity_id: uuid.UUID, db: Session) -> list[tuple[uuid.UUID, datetime, float]]:
    """Read the original lap bounds so repair also respects mile splits and older import settings.

    Args:
        activity_id: The locked parent.
        db: The repair transaction.

    Returns:
        Each lap ID, start and elapsed seconds, excluding laps without a known duration.
    """
    lap = activity_laps_models.ActivityLaps
    rows = db.execute(select(lap.id, lap.start_time, lap.total_elapsed_time).where(lap.activity_id == activity_id))
    return [(key, start, float(elapsed)) for key, start, elapsed in rows if elapsed is not None and elapsed >= 0]


def update_gpx_lap_sensors(lap_id: uuid.UUID, metrics: Mapping[str, object], db: Session) -> None:
    """Stage the recalculated GPX lap sensor values.

    Args:
        lap_id: The existing lap ID.
        metrics: The sensor fields derived from that lap's time window.
        db: The repair transaction.
    """
    lap = activity_laps_models.ActivityLaps
    db.execute(sa_update(lap).where(lap.id == lap_id).values(**metrics))
