"""Compute, backfill and read rides' power bests.

The derived rows are written by the ``activity.created`` subscriber and the scheduled backfill; reads answer the
power curve of a window of the caller's rides and of one ride. A ride whose power the owner hides reads as having
none to anyone else, like its power fields.
"""

import uuid
from datetime import date

from sqlalchemy.orm import Session

import core.logger as core_logger
import core.pagination as core_pagination
import modules.activities.activity.integration_service as activity_integration
import modules.activities.activity_power_bests.constants as power_bests_constants
import modules.activities.activity_power_bests.crud as power_bests_crud
import modules.activities.activity_power_bests.curve as power_bests_curve
import modules.activities.activity_power_bests.schema as power_bests_schema
import modules.activities.activity_streams.constants as activity_streams_constants
import modules.activities.activity_streams.integration_service as activity_streams_integration
import modules.users.users.integration_service as users_integration

logger = core_logger.get_logger(__name__)


def compute_power_bests(activity_id: uuid.UUID, user_id: uuid.UUID, db: Session) -> bool:
    """Compute and store an activity's power bests from its power stream, then commit.

    An activity with no power stream gets an empty row, so the backfill does not look at it again. Idempotent.

    Args:
        activity_id: The activity.
        user_id: Its owner.
        db: Database session.

    Returns:
        Whether a row was stored; ``False`` when the activity no longer exists.
    """
    if not activity_integration.filter_existing_activity_ids([activity_id], db):
        return False
    stream = activity_streams_integration.get_stream_for_derivation(
        activity_id, activity_streams_constants.STREAM_TYPE_POWER, db
    )
    bests = power_bests_curve.power_bests(stream.stream_waypoints if stream else [])
    power_bests_crud.upsert_power_bests(activity_id, user_id, bests, db)
    db.commit()
    logger.debug(
        "Stored power bests",
        extra=core_logger.context(activity_id=str(activity_id), user_id=user_id, durations=len(bests)),
    )
    return True


def backfill_missing_power_bests(db: Session) -> int:
    """Compute power bests for every activity with power that has none stored, one id-ordered page at a time.

    Args:
        db: Database session.

    Returns:
        How many activities were computed.
    """
    computed = 0
    after_id: uuid.UUID | None = None
    while True:
        page = activity_integration.list_activities_with_power(
            db, after_id=after_id, limit=core_pagination.DEFAULT_MAINTENANCE_BATCH_SIZE
        )
        if not page:
            break
        done = power_bests_crud.get_computed_ids([ref.id for ref in page], db)
        db.commit()
        for ref in page:
            if ref.id not in done and compute_power_bests(ref.id, ref.user_id, db):
                computed += 1
        after_id = page[-1].id
    if computed:
        logger.info("Backfilled power bests", extra=core_logger.context(activities=computed))
    return computed


def read_activity_power_curve(
    activity_id: uuid.UUID, requester_user_id: uuid.UUID, db: Session
) -> power_bests_schema.ActivityPowerCurve:
    """Return one ride's power curve for an authenticated caller.

    Args:
        activity_id: The ride.
        requester_user_id: The caller.
        db: Database session.

    Returns:
        The curve; empty when the ride is not visible to the caller, hides its power from them, or has none —
        alike, so the route cannot be used to probe which rides exist.
    """
    parent = activity_integration.resolve_readable_parent(activity_id, requester_user_id, db)
    if parent is None or (parent.user_id != requester_user_id and parent.hide_power):
        return power_bests_schema.ActivityPowerCurve()
    bests = power_bests_crud.get_power_bests(activity_id, db) or {}
    return power_bests_schema.ActivityPowerCurve(
        points=[
            power_bests_schema.PowerBest(duration_seconds=duration, watts=watts)
            for duration, watts in sorted(bests.items())
        ]
    )


def read_power_curve(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
) -> power_bests_schema.PowerCurveResponse:
    """Return the caller's best power per duration over a window of their rides, and the ride that set each.

    Args:
        user_id: The rider.
        db: Database session.
        start_date: First local date; ``None`` for all time.
        end_date: Last local date; defaults to the rider's today.

    Returns:
        The curve. A tie goes to the earlier ride, the one that set it first.
    """
    end = end_date or users_integration.local_today(user_id, db)
    rides = activity_integration.list_training_refs(
        user_id, start_date or power_bests_constants.ALL_TIME_START_DATE, end, db
    )
    bests_by_ride = power_bests_crud.get_power_bests_for_activities([ride.id for ride in rides], db)
    points: list[power_bests_schema.PowerCurvePoint] = []
    for duration in power_bests_constants.POWER_BEST_DURATIONS_SECONDS:
        best: power_bests_schema.PowerCurvePoint | None = None
        for ride in rides:
            watts = bests_by_ride.get(ride.id, {}).get(duration)
            if watts is not None and (best is None or watts > best.watts):
                best = power_bests_schema.PowerCurvePoint(
                    duration_seconds=duration, watts=watts, activity_id=ride.id, name=ride.name, date=ride.local_date
                )
        if best is not None:
            points.append(best)
    return power_bests_schema.PowerCurveResponse(
        start_date=start_date,
        end_date=end,
        rides_with_power=sum(1 for bests in bests_by_ride.values() if bests),
        points=points,
    )
