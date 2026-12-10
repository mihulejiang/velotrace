"""Migration 15: GPX rides get their average speed back as distance over moving time.

The GPX importer used to average its per-point speeds, which overweights whatever stretch the recorder sampled most
often, so a ride and its auto laps could show a speed well above distance over time (and above the summaries, which
divide total distance by total time). The importer now divides distance by moving time. This migration rewrites the
rides already imported from a GPX file, and their laps, the same way. A ride's source format is known only from its
retained file, ``processed/{id}.gpx``; FIT, TCX and provider rides already carry the device or provider average.
"""

import uuid

import jasil.runtime as platform_runtime
from sqlalchemy.orm import Session

import core.logger as core_logger
import migrations.service as migrations_service
import modules.activities.activity.migration_service as activity_migration_service
import modules.activities.activity_file_storage.migration_service as activity_file_storage_migration_service
import modules.activities.activity_laps.migration_service as activity_laps_migration_service

logger = core_logger.get_logger(__name__)


def _gpx_activity_ids() -> list[uuid.UUID]:
    """Return the ids of the activities whose retained source file is a GPX file."""
    storage = platform_runtime.get_active_platform().storage
    area = activity_file_storage_migration_service.ACTIVITY_FILE_STORAGE_AREA
    prefix = activity_file_storage_migration_service.processed_storage_key("")
    ids = []
    for key in storage.list_keys(area, prefix):
        activity_id = activity_file_storage_migration_service.activity_id_of_processed_key(key)
        if activity_id is not None and key.endswith(".gpx"):
            ids.append(activity_id)
    return ids


def process_migration_15(db: Session) -> None:
    """Rewrite the average speed of every GPX ride and of its laps as distance over timer time.

    The storage listing runs with no database transaction open. The rides and laps are rewritten in one
    transaction; a failure rolls it back and leaves the migration pending, so the next start retries it.

    Args:
        db: The SQLAlchemy database session.
    """
    logger.info("Started migration 15", extra=core_logger.context(console=True))

    db.rollback()
    try:
        activity_ids = _gpx_activity_ids()
    except Exception as err:
        logger.error(
            f"Migration 15 - could not list the retained GPX files: {err}",
            exc_info=err,
            extra=core_logger.context(console=True),
        )
        return

    try:
        activity_migration_service.rewrite_average_speed_from_timer_time(activity_ids, db)
        activity_laps_migration_service.rewrite_lap_average_speed_from_timer_time(activity_ids, db)
        db.commit()
    except Exception as err:
        db.rollback()
        logger.error(
            f"Migration 15 - could not rewrite the average speeds: {err}",
            exc_info=err,
            extra=core_logger.context(console=True),
        )
        return

    logger.info(
        f"Migration 15 - rewrote the average speed of {len(activity_ids)} GPX ride(s)",
        extra=core_logger.context(console=True),
    )

    try:
        migrations_service.mark_executed(15, db)
    except Exception as err:
        db.rollback()
        logger.error(
            f"Migration 15 - failed to set migration as executed: {err}",
            exc_info=err,
            extra=core_logger.context(console=True),
        )
        return

    logger.info("Finished migration 15", extra=core_logger.context(console=True))
