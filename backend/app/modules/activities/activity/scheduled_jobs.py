"""Scheduled work owned by the activity package."""

from datetime import UTC, datetime

import jasil.runtime as platform_runtime

import core.database as core_database
import core.scheduler as core_scheduler
import modules.activities.activity.footprint_photo_service as footprint_photo_service
import modules.activities.activity.service as activity_service

PRUNE_LOCK_NAME = "activity_deletions_prune"
PHOTO_SWEEP_LOCK_NAME = "footprint_photo_sweep"


def prune_activity_deletions() -> None:
    """Delete the activity tombstones older than the retention.

    Scheduler-invoked, so it opens its own session; the scheduler's lock keeps it to one replica.
    """
    with core_database.SessionLocal() as db:
        activity_service.prune_activity_deletions(datetime.now(UTC), db)


def sweep_unreferenced_footprint_photos() -> None:
    """Delete footprint photo blobs no row names.

    Scheduler-invoked, with no request to carry the provider, so this entry point resolves it; the scheduler's lock
    keeps it to one replica.
    """
    footprint_photo_service.sweep_unreferenced_photos(platform_runtime.get_active_platform().storage)


def recurring_jobs() -> tuple[core_scheduler.ScheduledJob, ...]:
    """Return the activity tombstone prune and footprint photo sweep jobs.

    Returns:
        The jobs to schedule.
    """
    return (
        core_scheduler.ScheduledJob(
            prune_activity_deletions,
            1440,
            "remove activity deletion tombstones past their retention",
            lock_name=PRUNE_LOCK_NAME,
        ),
        core_scheduler.ScheduledJob(
            sweep_unreferenced_footprint_photos,
            1440,
            "remove footprint photo blobs no row names",
            lock_name=PHOTO_SWEEP_LOCK_NAME,
        ),
    )
