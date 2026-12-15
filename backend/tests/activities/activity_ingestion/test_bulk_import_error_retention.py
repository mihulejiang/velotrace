"""Retention and erasure of the failed bulk-import files kept in the ``bulk_import_errors`` storage area."""

import time
import uuid
import zipfile
from unittest.mock import MagicMock, patch

import jasil.providers as platform_providers
import pytest
from tests._helpers.auth import MOCK_USER_ID
from tests._helpers.db import create_sqlite_session_factory, ensure_user
from tests.activities.activity_ingestion.test_bulk_import_archive import _job, _zip

import core.exceptions as core_exceptions
import core.file_uploads as core_file_uploads
import modules.activities.activity_ingestion.bulk_import_service as bulk
import modules.activities.activity_ingestion.constants as activity_ingestion_constants
import modules.activities.activity_ingestion.crud as ingestion_crud
import modules.activities.activity_ingestion.integration_service as ingestion_integration
import modules.activities.activity_ingestion.service as ingestion_service
import modules.activities.activity_ingestion.upload_entry_service as upload_entry_service

_AREA = activity_ingestion_constants.BULK_IMPORT_ERROR_STORAGE_AREA
_DAY = 86400
_CAP = 100 * 1024 * 1024


class TestFailedMemberRetention:
    @pytest.mark.parametrize("batch_size", [2, 20])
    def test_retention_is_capped_per_job_across_batches_and_import_continues(
        self, batch_size, tmp_path, _publish_local_platform, monkeypatch, caplog
    ):
        factory = create_sqlite_session_factory()
        ensure_user(factory, MOCK_USER_ID)
        job_id = uuid.uuid4()
        staged_key = bulk._archive_key(job_id)
        files = {f"bad{i}.fit": b"x" * size for i, size in enumerate([3, 4, 3, 1, 1])}
        files["good.fit"] = b"ok"
        archive = _zip(tmp_path, files)
        storage = _publish_local_platform.storage
        storage.save(
            upload_entry_service.UPLOAD_STAGING_STORAGE_AREA,
            upload_entry_service.upload_staging_storage_key(staged_key),
            archive.read_bytes(),
        )
        with factory.begin() as db:
            ingestion_crud.create_ingestion_job(
                job_id,
                MOCK_USER_ID,
                activity_ingestion_constants.IngestionJobKind.BULK_IMPORT,
                db,
                staged_key=staged_key,
                import_source="generic",
                files_total=len(files),
            )
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        prior = prefix + "prior.fit"
        storage.save(_AREA, prior, b"prior")
        storage.save(_AREA, f"{MOCK_USER_ID}/{uuid.uuid4()}/other.fit", b"unrelated")
        # Represent a nearly full job without allocating 100 MiB of test data.
        real_stat = storage.stat

        def stat(area, key):
            if area == _AREA and key == prior:
                return platform_providers.ObjectStat(size=_CAP - 6, modified_epoch=time.time())
            return real_stat(area, key)

        monkeypatch.setattr(bulk.core_database, "SessionLocal", factory)
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", batch_size)
        failures = [core_exceptions.InvalidInputError("bad file") for _ in range(5)]
        with (
            patch.object(storage, "stat", side_effect=stat),
            patch.object(
                bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", side_effect=[*failures, []]
            ) as process,
        ):
            for offset in range(0, len(files), batch_size):
                assert bulk.run_bulk_import_job(job_id, storage) is (offset + batch_size < len(files))

        row = _job(factory, job_id)
        assert (row.status, row.files_failed, row.files_done) == ("completed", 5, 1)
        assert process.call_count == len(files)
        assert process.call_args.args[1].endswith("good.fit")
        assert storage.list_keys(_AREA, prefix) == [prefix + "bad0.fit", prefix + "bad2.fit", prior]
        assert "retention limit" in caplog.text
        factory.kw["bind"].dispose()

    def test_an_understated_member_cannot_overrun_the_remaining_space(self, tmp_path):
        storage = MagicMock()
        job_id = uuid.uuid4()
        storage.iter_objects.return_value = [(f"{MOCK_USER_ID}/{job_id}/prior.fit", time.time())]
        storage.stat.return_value = platform_providers.ObjectStat(size=_CAP - 1, modified_epoch=time.time())
        member = core_file_uploads.ZipMember(name="bad.fit", size=1, stored_name="bad.fit")
        with zipfile.ZipFile(_zip(tmp_path, {"bad.fit": b"two"})) as archive:
            bulk._keep_failed_member(archive, member, MOCK_USER_ID, job_id, storage)

        storage.save_stream.assert_not_called()


class TestSweepStaleBulkImportErrors:
    def test_removes_only_files_older_than_the_retention_window(self):
        storage = MagicMock()
        now = time.time()
        storage.iter_objects.return_value = iter(
            [(f"{MOCK_USER_ID}/job/old.fit", now - 10 * _DAY), (f"{MOCK_USER_ID}/job/new.fit", now - _DAY)]
        )

        with patch.object(ingestion_service.core_config.settings, "JOBS_RETENTION_DAYS", 5):
            removed = ingestion_service.sweep_stale_bulk_import_errors(storage)

        assert removed == 1
        storage.iter_objects.assert_called_once_with(_AREA)
        storage.delete.assert_called_once_with(_AREA, f"{MOCK_USER_ID}/job/old.fit")

    @pytest.mark.parametrize("retention_days", [0, -1])
    def test_does_nothing_when_retention_is_disabled(self, retention_days):
        storage = MagicMock()

        with patch.object(ingestion_service.core_config.settings, "JOBS_RETENTION_DAYS", retention_days):
            removed = ingestion_service.sweep_stale_bulk_import_errors(storage)

        assert removed == 0
        assert storage.mock_calls == []


class TestDeleteBulkImportErrors:
    def test_deletes_only_that_users_prefix(self):
        storage = MagicMock()

        ingestion_integration.delete_bulk_import_errors(MOCK_USER_ID, storage)

        storage.delete_prefix.assert_called_once_with(_AREA, f"{MOCK_USER_ID}/")

    def test_a_storage_failure_is_logged_not_raised(self):
        storage = MagicMock()
        storage.delete_prefix.side_effect = platform_providers.StorageBackendUnavailableError("down")

        ingestion_integration.delete_bulk_import_errors(MOCK_USER_ID, storage)

        storage.delete_prefix.assert_called_once()

    def test_an_unexpected_error_propagates(self):
        storage = MagicMock()
        storage.delete_prefix.side_effect = TypeError("bug")

        with pytest.raises(TypeError):
            ingestion_integration.delete_bulk_import_errors(MOCK_USER_ID, storage)
