"""Upgrade retained GPX sensor data against a real PostgreSQL database."""

import asyncio
import hashlib
import uuid
from datetime import UTC, datetime
from unittest.mock import patch

import pytest
from jasil.backends.storage_local import LocalStorage
from sqlalchemy import select

import migrations.migration_13 as rename_files
import migrations.migration_16 as migration
import migrations.models as migration_models
import migrations.utils as migration_runner
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.crud as activity_crud
import modules.activities.activity.models as activity_models
import modules.activities.activity_file_import.gpx_parser as gpx_parser
import modules.activities.activity_laps.models as lap_models
import modules.activities.activity_power_bests.crud as power_bests_crud
import modules.activities.activity_streams.models as stream_models
from tests._helpers.db import ensure_user
from tests.activities.activity_file_import.test_gpx_parser import TestParseGpxPower as GpxSamples

_USER = uuid.UUID(int=1)


@pytest.mark.postgres
@pytest.mark.parametrize(
    "case", ["original", "edited", "missing", "mismatch", "interrupted", "legacy", "pre_version", "rename_pending"]
)
def test_retained_file_updates_derived_rows_without_replacing_user_data(pg_factory, tmp_path, case):
    ensure_user(pg_factory, _USER)
    xml = GpxSamples._power_track([200, 0] * 20 + [0] * 20).replace("<type>Ride</type>", "")
    xml = xml.replace("</trkpt><trkpt", "</trkpt></trkseg><trkseg><trkpt", 1)
    src = tmp_path / "source.gpx"
    src.write_text(xml)
    with patch.object(
        gpx_parser.activity_file_import_parser_utils, "resolve_timezone_from_lat_lon", return_value="UTC"
    ):
        parsed = gpx_parser.parse_gpx_file(str(src), _USER, default_timezone="UTC")
        activity = parsed["activity"]
    activity.name = "Owner's title"
    activity.private_notes = "Keep me"
    activity.activity_type = activity_constants.ActivityType.WORKOUT
    for field in type(activity).model_fields:
        if field.startswith("hide_"):
            setattr(activity, field, False)
    activity.average_power = activity.normalized_power = 200
    key = f"file:{hashlib.sha256(src.read_bytes()).hexdigest()}:1735689600"
    if case == "pre_version":
        activity.created_at = datetime(2020, 1, 1, tzinfo=UTC)
    if case == "legacy":
        key = None
    with pg_factory() as db:
        activity.visibility = activity_constants.ActivityVisibility.PRIVATE
        stored = activity_crud.create_activity(activity, db, dedup_key=key)
        assert stored.id
        row_id = stored.id
        if case == "edited":
            db.get(activity_models.Activity, row_id).name = "Owner's edited title"
        lap = lap_models.ActivityLaps(
            activity_id=row_id, start_time=datetime(2025, 1, 1, 0, 0, 42, tzinfo=UTC), total_elapsed_time=17
        )
        stream = stream_models.ActivityStreams(activity_id=row_id, stream_type=2, stream_waypoints=[{"power": 200}])
        db.add_all([lap, stream, migration_models.Migration(id=16, name="test", description="test", executed=False)])
        gps = stream_models.ActivityStreams(
            activity_id=row_id,
            stream_type=7,
            stream_waypoints=[
                {k: v for k, v in point.items() if k != "segment_start"} for point in parsed["lat_lon_waypoints"]
            ],
        )
        gps.stream_waypoints[1]["existing_extension"] = 42
        db.add(gps)
        if case == "rename_pending":
            db.add(migration_models.Migration(id=13, name="rename", description="rename", executed=False))
        db.flush()
        gps_id = gps.id
        lap_id, stream_id = lap.id, stream.id
        power_bests_crud.upsert_power_bests(row_id, _USER, {5: 200}, db)
        db.commit()

    storage = LocalStorage(str(tmp_path / "storage"))
    if case == "mismatch":
        src.write_text(xml.replace(">200<", ">900<"))
    with src.open("rb") as fh:
        if case != "missing":
            storage.save_stream("activity_files", f"processed/{1 if case == 'rename_pending' else row_id}.gpx", fh)
    if case == "rename_pending":
        with (
            pg_factory() as db,
            patch.dict(migration_runner._SYNC_MIGRATIONS, {13: lambda _db: None}),
            patch.object(migration.platform_runtime, "get_active_platform") as platform,
        ):
            platform.return_value.storage = storage
            asyncio.run(migration_runner.check_migrations_not_executed(db))
            assert not db.get(migration_models.Migration, 16).executed
            assert rename_files._rename_activity_files(storage, {1: row_id}) == 0
            migration.migrations_service.mark_executed(13, db)
    if case == "interrupted":
        with (
            pg_factory() as db,
            patch.object(migration.platform_runtime, "get_active_platform") as platform,
            patch.object(migration.laps, "update_gpx_lap_sensors", side_effect=RuntimeError("transient")),
        ):
            platform.return_value.storage = storage
            migration.process_migration_16(db)
        with pg_factory() as db:
            assert db.get(activity_models.Activity, row_id).average_power == 200
            assert db.get(stream_models.ActivityStreams, stream_id).stream_waypoints == [{"power": 200}]
            assert not db.get(migration_models.Migration, 16).executed

    for _ in range(2):
        with pg_factory() as db, patch.object(migration.platform_runtime, "get_active_platform") as platform:
            platform.return_value.storage = storage
            if case == "rename_pending":
                asyncio.run(migration_runner.check_migrations_not_executed(db))
            else:
                migration.process_migration_16(db)
    with pg_factory() as db:
        ride = db.get(activity_models.Activity, row_id)
        assert ride.name == ("Owner's edited title" if case == "edited" else "Owner's title")
        assert ride.private_notes == "Keep me"
        if case in {"missing", "mismatch"}:
            assert ride.activity_type == 10
            assert ride.average_power == 200
            assert db.get(stream_models.ActivityStreams, stream_id).stream_waypoints == [{"power": 200}]
            assert db.get(migration_models.Migration, 16).executed
            return
        assert ride.activity_type == (10 if case in {"edited", "legacy", "pre_version"} else 4)
        assert ride.average_power == 67
        assert db.get(lap_models.ActivityLaps, lap_id).normalized_power == 0
        assert len(db.get(stream_models.ActivityStreams, stream_id).stream_waypoints) == 60
        repaired_map = db.get(stream_models.ActivityStreams, gps_id).stream_waypoints
        assert [i for i, point in enumerate(repaired_map) if point.get("segment_start")] == [1]
        assert repaired_map[1]["existing_extension"] == 42
        assert power_bests_crud.get_power_bests(row_id, db)[5] == 120
        assert db.scalar(select(migration_models.Migration.executed).where(migration_models.Migration.id == 16))
