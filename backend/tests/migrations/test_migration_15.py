"""Tests for migration 15: GPX rides get their average speed back as distance over moving time."""

import uuid
from pathlib import Path
from unittest.mock import MagicMock, patch

from jasil.backends.storage_local import LocalStorage
from sqlalchemy.orm import Session

import migrations.migration_15 as migration_15
import migrations.utils as migrations_utils

_MODULE = "migrations.migration_15"
_AREA = "activity_files"
_GPX = uuid.UUID("11111111-1111-4111-8111-111111111111")
_FIT = uuid.UUID("22222222-2222-4222-8222-222222222222")


def _storage(tmp_path: Path) -> LocalStorage:
    storage = LocalStorage(str(tmp_path))
    storage.save(_AREA, f"processed/{_GPX}.gpx", b"<gpx/>", "application/gpx+xml")
    storage.save(_AREA, f"processed/{_FIT}.fit", b"fit", "application/octet-stream")
    storage.save(_AREA, "staged/upload.gpx", b"<gpx/>", "application/gpx+xml")
    return storage


def _run(storage, db=None):
    db = db or MagicMock(spec=Session)
    with (
        patch(f"{_MODULE}.platform_runtime") as runtime,
        patch(f"{_MODULE}.migrations_service") as migrations_service,
        patch(f"{_MODULE}.activity_migration_service") as activities,
        patch(f"{_MODULE}.activity_laps_migration_service") as laps,
    ):
        runtime.get_active_platform.return_value.storage = storage
        migration_15.process_migration_15(db)
    return db, migrations_service, activities, laps


class TestProcessMigration15:
    def test_is_registered_as_a_synchronous_data_migration(self):
        assert migrations_utils._SYNC_MIGRATIONS[15] is migration_15.process_migration_15

    def test_rewrites_only_the_rides_whose_source_file_is_gpx(self, tmp_path: Path):
        db, migrations_service, activities, laps = _run(_storage(tmp_path))

        activities.rewrite_average_speed_from_timer_time.assert_called_once_with([_GPX], db)
        laps.rewrite_lap_average_speed_from_timer_time.assert_called_once_with([_GPX], db)
        db.commit.assert_called_once()
        migrations_service.mark_executed.assert_called_once_with(15, db)

    def test_no_database_transaction_stays_open_across_the_storage_listing(self, tmp_path: Path):
        storage = _storage(tmp_path)
        steps: list[str] = []
        db = MagicMock(spec=Session)
        db.rollback.side_effect = lambda: steps.append("rollback")
        original = storage.list_keys

        def list_keys(area: str, prefix: str):
            steps.append("list")
            return original(area, prefix)

        with patch.object(storage, "list_keys", side_effect=list_keys):
            _run(storage, db)

        assert steps[:2] == ["rollback", "list"]

    def test_a_failed_listing_leaves_the_migration_pending(self):
        storage = MagicMock()
        storage.list_keys.side_effect = RuntimeError("storage down")

        _, migrations_service, activities, _ = _run(storage)

        activities.rewrite_average_speed_from_timer_time.assert_not_called()
        migrations_service.mark_executed.assert_not_called()

    def test_a_failed_rewrite_rolls_back_and_leaves_the_migration_pending(self, tmp_path: Path):
        db = MagicMock(spec=Session)
        with (
            patch(f"{_MODULE}.platform_runtime") as runtime,
            patch(f"{_MODULE}.migrations_service") as migrations_service,
            patch(f"{_MODULE}.activity_migration_service") as activities,
            patch(f"{_MODULE}.activity_laps_migration_service"),
        ):
            runtime.get_active_platform.return_value.storage = _storage(tmp_path)
            activities.rewrite_average_speed_from_timer_time.side_effect = RuntimeError("db down")
            migration_15.process_migration_15(db)

        assert db.rollback.call_count == 2
        db.commit.assert_not_called()
        migrations_service.mark_executed.assert_not_called()
