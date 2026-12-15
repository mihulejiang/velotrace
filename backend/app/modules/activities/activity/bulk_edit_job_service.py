"""Queue a bulk activity edit so it never runs on an API thread.

Changing the visibility of every activity a user owns can touch tens of thousands of rows, so the request
answers 202 and the work runs elsewhere. On the durable profile (``JOBS_ENABLED``) it stages an
``activities.visibility_edit_requested`` event and a worker runs it, surviving a restart. Otherwise the same
body runs on a small in-process pool that is not the request threadpool. Either way the state in the shared
state store is what the client polls, and its claim stops the same edit being queued twice.

The job changes the activities a batch per transaction and publishes one ``activity.updated`` per changed
row with that batch, so no transaction holds a whole library. Only activities that do not have the
visibility yet are touched, so every step can be repeated and a job a worker died in is simply run again.

An activity-type edit names the activities (at most a page of the list) and runs the same way: queued with 202,
applied off the request, and touching only the named activities the user owns that do not have the type yet.
"""

import uuid
from collections.abc import Callable, Sequence

import jasil.audit as jasil_audit
from sqlalchemy.orm import Session

import core.config as core_config
import core.database as core_database
import core.local_pool as core_local_pool
import core.logger as core_logger
import modules.activities.activity.audit_actions as activity_audit_actions
import modules.activities.activity.bulk_edit_constants as bulk_edit_constants
import modules.activities.activity.bulk_edit_state_store as bulk_edit_state_store
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.crud as activity_crud
import modules.activities.activity.event_publishers as activity_event_publishers
import modules.activities.activity.events as activity_events
import modules.activities.activity.schema as activity_schema

logger = core_logger.get_logger(__name__)

_Status = bulk_edit_constants.BulkEditStatus
_Kind = bulk_edit_constants.BulkEditKind.VISIBILITY
_TypeKind = bulk_edit_constants.BulkEditKind.ACTIVITY_TYPE

# Edits are long and rare, so they get a pool of their own rather than the subscriber pool, where they
# would hold the threads that deliver notifications and thumbnails.
_pool = core_local_pool.BoundedPool(
    "activity-bulk-edit",
    workers=bulk_edit_constants.BULK_EDIT_POOL_WORKERS,
    max_pending=bulk_edit_constants.BULK_EDIT_POOL_MAX_PENDING,
)


def shutdown_pool(*, wait: bool = False) -> None:
    """Stop accepting edits and release the pool thread.

    Args:
        wait: Whether to wait for an edit still running.
    """
    _pool.shutdown(wait=wait)


def _effective_visibility(visibility: int) -> int:
    """Convert the stored followers value to private for new and already queued edits."""
    if visibility == activity_constants.ActivityVisibility.FOLLOWERS.stored:
        return activity_constants.ActivityVisibility.PRIVATE.stored
    return visibility


def _stage_visibility_request(user_id: uuid.UUID, visibility: int, db: Session) -> None:
    """Stage the audit row of a bulk visibility edit in the transaction that queues it.

    Args:
        user_id: The user whose activities are to be edited.
        visibility: The visibility to apply.
        db: Database session.
    """
    jasil_audit.stage(
        db,
        activity_audit_actions.VISIBILITY_BULK_UPDATE,
        target_type="user",
        target_id=str(user_id),
        target_owner_id=str(user_id),
        details=activity_audit_actions.VisibilityBulkUpdateDetails(visibility=visibility),
    )


def request_visibility_edit(
    user_id: uuid.UUID,
    visibility: int,
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
    db: Session,
) -> activity_schema.ActivitiesBulkEditStatus:
    """Queue the visibility change of all of a user's activities.

    Args:
        user_id: The user whose activities to edit.
        visibility: The requested visibility. The legacy followers value is applied as private.
        states: Shared store of the edit's state.
        db: Database session.

    Returns:
        The edit's initial status.

    Raises:
        JobAlreadyRunningError: When an edit is already pending for the user.
        PoolFullError: When there is no durable worker and the in-process pool is full.
    """
    visibility = _effective_visibility(visibility)
    durable = core_config.settings.JOBS_ENABLED
    if not durable:
        _pool.require_capacity()
    job = states.begin(user_id, _Kind, conflict="A bulk edit is already in progress")

    try:
        _stage_visibility_request(user_id, visibility, db)
        if durable:
            activity_event_publishers.publish_visibility_edit_requested(
                user_id, job.id, visibility, db, commit=db.commit
            )
        else:
            db.commit()
            _pool.submit(
                run_visibility_edit,
                activity_events.VisibilityEditRequestedPayload(user_id=user_id, job_id=job.id, visibility=visibility),
                states,
            )
    except BaseException:
        # The edit never started, so nothing else would finish its claim.
        states.set_status(user_id, _Kind, _Status.FAILED, job_id=job.id)
        raise

    logger.info(
        "Bulk visibility edit queued",
        extra=core_logger.context(user_id=user_id, visibility=visibility, durable=durable),
    )
    return activity_schema.ActivitiesBulkEditStatus.model_validate({**job.envelope(), "status": _Status.QUEUED})


def _run(
    kind: bulk_edit_constants.BulkEditKind,
    user_id: uuid.UUID,
    job_id: uuid.UUID,
    apply: Callable[[], int],
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
    *,
    will_retry: bool,
) -> None:
    """Run one pending bulk edit and record its outcome in the shared state.

    Args:
        kind: The edit's kind.
        user_id: Whose activities are edited.
        job_id: The job the edit records its state against.
        apply: Applies the edit and returns how many activities changed.
        states: Shared store of the edit's state.
        will_retry: Whether a durable worker runs this again if it raises.

    Raises:
        Exception: Whatever the edit raised, when ``will_retry``, so the worker runs it again.
    """
    state = states.get(user_id, kind, job_id=job_id)
    if state is None or state.status not in (_Status.QUEUED, _Status.RUNNING):
        logger.debug("Skipped a bulk edit that is not pending", extra=core_logger.context(user_id=user_id, kind=kind))
        return

    states.set_status(user_id, kind, _Status.RUNNING, job_id=job_id)
    try:
        updated = apply()
    except Exception as err:
        if will_retry:
            logger.warning(
                "Bulk activity edit failed; it will be retried",
                exc_info=err,
                extra=core_logger.context(user_id=user_id, kind=kind),
            )
            states.set_status(user_id, kind, _Status.QUEUED, job_id=job_id)
            raise
        logger.error("Bulk activity edit failed", exc_info=err, extra=core_logger.context(user_id=user_id, kind=kind))
        states.set_status(user_id, kind, _Status.FAILED, job_id=job_id)
        return

    states.set_status(user_id, kind, _Status.SUCCEEDED, job_id=job_id)
    logger.info(
        "Bulk activity edit finished",
        extra=core_logger.context(user_id=user_id, kind=kind, updated=updated),
    )


def run_visibility_edit(
    payload: activity_events.VisibilityEditRequestedPayload,
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
    *,
    will_retry: bool = False,
) -> None:
    """Apply a visibility to a user's activities and record the outcome. Blocking; call it from a worker.

    An edit that raised and will be retried by a durable worker stays ``QUEUED`` with its claim held:
    releasing the claim would let a second edit start beside the retry. One nothing will retry, because
    there is no worker or this was the last attempt, is ``FAILED`` and its claim is released.

    Args:
        payload: Whose activities to edit and the visibility to apply.
        states: Shared store of the edit's state.
        will_retry: Whether a durable worker runs this again if it raises.
    """
    _run(
        _Kind,
        payload.user_id,
        payload.job_id,
        lambda: _apply(payload.user_id, payload.visibility),
        states,
        will_retry=will_retry,
    )


def _apply(user_id: uuid.UUID, visibility: int) -> int:
    """Change a user's activities one batch per transaction.

    Args:
        user_id: The user whose activities to edit.
        visibility: The visibility to apply.

    Returns:
        How many activities changed.
    """
    visibility = _effective_visibility(visibility)
    total = 0
    while True:
        with core_database.SessionLocal() as db:
            updated_ids = activity_crud.edit_user_activities_visibility_batch(
                user_id, visibility, bulk_edit_constants.BULK_EDIT_BATCH_SIZE, db
            )
            if updated_ids:
                activity_event_publishers.publish_activities_updated(
                    updated_ids,
                    user_id,
                    db,
                    changed_fields=["visibility"],
                    source=bulk_edit_constants.BULK_EDIT_SOURCE,
                )
            db.commit()
        if not updated_ids:
            return total
        total += len(updated_ids)
        logger.debug(
            "Changed a batch of a user's activities",
            extra=core_logger.context(user_id=user_id, batch=len(updated_ids), total=total),
        )


def close_dead_lettered_visibility_edit(
    payload: activity_events.VisibilityEditRequestedPayload,
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
) -> None:
    """Close an edit the runner gave up on, so the user can queue it again.

    Runs however the last attempt ended, including a lease that expired or a worker that died, where
    :func:`run_visibility_edit` never got to record it. An edit that already finished, or whose state has
    expired, is left as it is.

    Args:
        payload: Whose activities were to be edited.
        states: Shared store of the edit's state.
    """
    _close_dead_lettered(_Kind, payload.user_id, payload.job_id, states)


def _close_dead_lettered(
    kind: bulk_edit_constants.BulkEditKind,
    user_id: uuid.UUID,
    job_id: uuid.UUID,
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
) -> None:
    """Fail a pending edit the runner gave up on and free its claim.

    Args:
        kind: The edit's kind.
        user_id: Whose activities were to be edited.
        job_id: The job the edit records its state against.
        states: Shared store of the edit's state.
    """
    if states.close_pending(user_id, kind, job_id=job_id):
        logger.error("A bulk activity edit was dead-lettered", extra=core_logger.context(user_id=user_id, kind=kind))


def request_type_edit(
    user_id: uuid.UUID,
    activity_ids: Sequence[uuid.UUID],
    activity_type: int,
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
    db: Session,
) -> activity_schema.ActivitiesBulkEditStatus:
    """Queue the activity-type change of the listed activities a user owns.

    Args:
        user_id: The user whose activities to edit.
        activity_ids: The activities to change; any the user does not own are left alone.
        activity_type: The stored activity type to apply.
        states: Shared store of the edit's state.
        db: Database session.

    Returns:
        The edit's initial status.

    Raises:
        JobAlreadyRunningError: When an activity-type edit is already pending for the user.
        PoolFullError: When there is no durable worker and the in-process pool is full.
    """
    durable = core_config.settings.JOBS_ENABLED
    if not durable:
        _pool.require_capacity()
    job = states.begin(user_id, _TypeKind, conflict="An activity type edit is already in progress")
    payload = activity_events.TypeEditRequestedPayload(
        user_id=user_id, job_id=job.id, activity_type=activity_type, activity_ids=list(dict.fromkeys(activity_ids))
    )

    try:
        if durable:
            activity_event_publishers.publish_type_edit_requested(payload, db, commit=db.commit)
        else:
            _pool.submit(run_type_edit, payload, states)
    except BaseException:
        # The edit never started, so nothing else would finish its claim.
        states.set_status(user_id, _TypeKind, _Status.FAILED, job_id=job.id)
        raise

    logger.info(
        "Bulk activity type edit queued",
        extra=core_logger.context(
            user_id=user_id, activity_type=activity_type, activities=len(activity_ids), durable=durable
        ),
    )
    return activity_schema.ActivitiesBulkEditStatus.model_validate({**job.envelope(), "status": _Status.QUEUED})


def run_type_edit(
    payload: activity_events.TypeEditRequestedPayload,
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
    *,
    will_retry: bool = False,
) -> None:
    """Apply an activity type to the listed activities and record the outcome. Blocking; call it from a worker.

    Args:
        payload: Whose activities, which ones and the type to apply.
        states: Shared store of the edit's state.
        will_retry: Whether a durable worker runs this again if it raises.
    """
    _run(
        _TypeKind,
        payload.user_id,
        payload.job_id,
        lambda: _apply_type(payload.user_id, payload.activity_ids, payload.activity_type),
        states,
        will_retry=will_retry,
    )


def _apply_type(user_id: uuid.UUID, activity_ids: list[uuid.UUID], activity_type: int) -> int:
    """Change the listed activities' type in one transaction; the list is at most a page.

    Args:
        user_id: The user whose activities to edit.
        activity_ids: The activities to change.
        activity_type: The stored activity type to apply.

    Returns:
        How many activities changed.
    """
    with core_database.SessionLocal() as db:
        updated_ids = activity_crud.edit_user_activities_type(user_id, activity_ids, activity_type, db)
        if updated_ids:
            activity_event_publishers.publish_activities_updated(
                updated_ids,
                user_id,
                db,
                changed_fields=["activity_type"],
                source=bulk_edit_constants.BULK_EDIT_SOURCE,
            )
        db.commit()
    logger.debug(
        "Changed the type of a user's activities",
        extra=core_logger.context(user_id=user_id, activity_type=activity_type, updated=len(updated_ids)),
    )
    return len(updated_ids)


def close_dead_lettered_type_edit(
    payload: activity_events.TypeEditRequestedPayload,
    states: bulk_edit_state_store.ActivityBulkEditStateStore,
) -> None:
    """Close an activity-type edit the runner gave up on, so the user can queue it again.

    Args:
        payload: Whose activities were to be edited.
        states: Shared store of the edit's state.
    """
    _close_dead_lettered(_TypeKind, payload.user_id, payload.job_id, states)
