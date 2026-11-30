"""Power-bests CRUD operations."""

import uuid
from collections.abc import Mapping, Sequence

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

import modules.activities.activity_power_bests.models as power_bests_models

_Row = power_bests_models.ActivityPowerBests


def _decode(bests: Mapping[str, object]) -> dict[int, int]:
    """Stored ``{"<seconds>": watts}`` as ``{seconds: watts}``."""
    return {int(duration): int(watts) for duration, watts in bests.items() if isinstance(watts, int)}


def upsert_power_bests(activity_id: uuid.UUID, user_id: uuid.UUID, bests: Mapping[int, int], db: Session) -> None:
    """Stage an activity's power bests, replacing any already stored.

    Args:
        activity_id: The activity.
        user_id: Its owner.
        bests: Watts by duration in seconds.
        db: Database session.
    """
    stored = {str(duration): watts for duration, watts in bests.items()}
    stmt = insert(_Row).values(activity_id=activity_id, user_id=user_id, bests=stored)
    db.execute(stmt.on_conflict_do_update(index_elements=[_Row.activity_id], set_={"bests": stored}))
    db.flush()


def get_power_bests(activity_id: uuid.UUID, db: Session) -> dict[int, int] | None:
    """Return an activity's power bests, or ``None`` when they are not computed.

    Args:
        activity_id: The activity.
        db: Database session.

    Returns:
        Watts by duration in seconds.
    """
    bests = db.scalar(select(_Row.bests).where(_Row.activity_id == activity_id))
    return None if bests is None else _decode(bests)


def get_power_bests_for_activities(activity_ids: Sequence[uuid.UUID], db: Session) -> dict[uuid.UUID, dict[int, int]]:
    """Return the power bests of several activities; those not computed are absent.

    Args:
        activity_ids: The activities, already scoped to the caller.
        db: Database session.

    Returns:
        Watts by duration in seconds, per activity.
    """
    if not activity_ids:
        return {}
    rows = db.execute(select(_Row.activity_id, _Row.bests).where(_Row.activity_id.in_(activity_ids))).all()
    return {activity_id: _decode(bests) for activity_id, bests in rows}


def get_computed_ids(activity_ids: Sequence[uuid.UUID], db: Session) -> set[uuid.UUID]:
    """Return which of the activities already have power bests stored.

    Args:
        activity_ids: The activities to check.
        db: Database session.

    Returns:
        The ids with a stored row.
    """
    if not activity_ids:
        return set()
    return set(db.scalars(select(_Row.activity_id).where(_Row.activity_id.in_(activity_ids))).all())
