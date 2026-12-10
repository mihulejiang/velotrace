"""Repair source-derived sensor metrics from retained GPX files, one activity per transaction."""

import uuid
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

import jasil.providers as platform_providers
import jasil.runtime as platform_runtime
from sqlalchemy.orm import Session

import core.exceptions as core_exceptions
import core.file_uploads as core_file_uploads
import core.logger as core_logger
import core.timezone as core_timezone
import migrations.service as migrations_service
import modules.activities.activity.migration_service as activities
import modules.activities.activity_file_import.migration_service as gpx
import modules.activities.activity_file_storage.migration_service as files
import modules.activities.activity_ingestion.migration_service as ingestion
import modules.activities.activity_laps.migration_service as laps
import modules.activities.activity_power_bests.migration_service as power_bests
import modules.activities.activity_streams.migration_service as streams
import modules.users.users.integration_service as users

logger = core_logger.get_logger(__name__)


def _repair(activity_id: uuid.UUID, key: str, storage: platform_providers.StorageProvider, db: Session) -> bool:
    """Reparse outside the transaction, then lock and repair the activity and its children atomically."""
    ride = activities.get_activity_by_id(activity_id, db)
    db.rollback()
    if ride is None or ride.user_id is None:
        return False

    with TemporaryDirectory() as folder:
        path = str(Path(folder) / "source.gpx")
        if not ingestion.copy_blob_to_path(files.ACTIVITY_FILE_STORAGE_AREA, key, path, storage):
            return False
        digest = core_file_uploads.sha256_file(path)
        try:
            parsed = gpx.parse_gpx_file(path, ride.user_id, default_timezone=ride.timezone or "UTC")
        except core_exceptions.InvalidInputError:
            logger.warning(
                "Unparseable retained GPX; kept existing activity", extra=core_logger.context(activity_id=activity_id)
            )
            return False

    # v0.20 seeded pre-existing rows with version 1. The account timestamp added in v0.21
    # is its upgrade instant for an older account, so an earlier import cannot prove
    # whether the owner had already selected Workout before activity edits were versioned.
    reclassify = (
        parsed["type_defaulted"]
        and ride.created_at is not None
        and not users.was_created_after(ride.user_id, ride.created_at, db)
    )
    if not activities.repair_gpx_metrics(activity_id, parsed["activity"], digest, reclassify, db):
        return False

    power = gpx.TimedStream(parsed["power_waypoints"])
    hr = gpx.TimedStream(parsed["hr_waypoints"])
    cadence = gpx.TimedStream(parsed["cad_waypoints"])
    streams.repair_gpx_power_stream(activity_id, power.waypoints, db)
    streams.restore_gpx_segment_starts(activity_id, parsed["lat_lon_waypoints"], db)
    power_bests.upsert_power_bests(activity_id, ride.user_id, power_bests.power_bests(power.waypoints), db)
    for lap_id, start, elapsed in laps.gpx_lap_windows(activity_id, db):
        first = core_timezone.format_utc(start)
        last = core_timezone.format_utc(start + timedelta(seconds=elapsed))
        fields = gpx.lap_sensor_metrics(
            power.between(first, last), hr.between(first, last), cadence.between(first, last)
        )
        laps.update_gpx_lap_sensors(lap_id, fields, db)
    return True


def process_migration_16(db: Session) -> None:
    """Repair retained GPX files. Missing sources leave their original records intact.

    Errors reading storage or writing the database leave the migration pending. Replaying it
    preserves identities, user edits and the original segmentation of every lap.

    Args:
        db: Session used for one short transaction per ride.
    """
    db.rollback()
    storage = platform_runtime.get_active_platform().storage
    repaired = skipped = 0
    try:
        for key in storage.list_keys(files.ACTIVITY_FILE_STORAGE_AREA, files.processed_storage_key("")):
            activity_id = files.activity_id_of_processed_key(key)
            if activity_id is None or not key.endswith(".gpx"):
                continue
            if _repair(activity_id, key, storage, db):
                db.commit()
                repaired += 1
            else:
                db.rollback()
                skipped += 1
        migrations_service.mark_executed(16, db)
    except Exception:
        db.rollback()
        logger.exception("GPX sensor repair remains pending; the next startup will retry")
        return
    logger.info("Finished GPX sensor repair", extra=core_logger.context(repaired=repaired, skipped=skipped))
