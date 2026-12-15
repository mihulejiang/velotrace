"""Retention and erasure of the failed bulk-import files kept in the ``bulk_import_errors`` storage area."""

import hashlib
import json
import logging
import time
import uuid
import zipfile
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock, call, patch

import jasil.providers as platform_providers
import pytest
from jasil.backends.storage_local import LocalStorage
from jasil.events import Event
from tests._helpers.auth import MOCK_USER_ID, OTHER_USER_ID
from tests._helpers.db import create_sqlite_session_factory, ensure_user
from tests.activities.activity_ingestion.test_bulk_import_archive import _job, _zip

import core.exceptions as core_exceptions
import core.file_uploads as core_file_uploads
import modules.activities.activity_ingestion.bulk_import_service as bulk
import modules.activities.activity_ingestion.constants as activity_ingestion_constants
import modules.activities.activity_ingestion.crud as ingestion_crud
import modules.activities.activity_ingestion.events as ingestion_events
import modules.activities.activity_ingestion.integration_service as ingestion_integration
import modules.activities.activity_ingestion.models as ingestion_models
import modules.activities.activity_ingestion.service as ingestion_service
import modules.activities.activity_ingestion.subscribers as ingestion_subscribers
import modules.activities.activity_ingestion.upload_entry_service as upload_entry_service
import modules.users.users.crud as users_crud

_AREA = activity_ingestion_constants.BULK_IMPORT_ERROR_STORAGE_AREA
_STAGING = upload_entry_service.UPLOAD_STAGING_STORAGE_AREA
_FAILED = activity_ingestion_constants.IngestionJobErrorCode.PROCESSING_FAILED
_DAY = 86400
_CAP = 100 * 1024 * 1024


@pytest.fixture
def factory(monkeypatch):
    session_factory = create_sqlite_session_factory()
    ensure_user(session_factory, MOCK_USER_ID)
    monkeypatch.setattr(bulk.core_database, "SessionLocal", session_factory)
    yield session_factory
    session_factory.kw["bind"].dispose()


@pytest.fixture
def plain_storage(tmp_path) -> LocalStorage:
    return LocalStorage(str(tmp_path), plain_areas=frozenset({_AREA}))


@pytest.fixture
def batch_storage(factory, plain_storage, monkeypatch):
    """Track batch I/O and enforce short sessions around cleanup and budget recovery."""
    sessions = set()

    @contextmanager
    def tracked_session():
        with factory() as db:
            sessions.add(db)
            try:
                yield db
            finally:
                sessions.remove(db)

    def outside_session(method):
        def checked(*args, **kwargs):
            assert not sessions
            return method(*args, **kwargs)

        return checked

    monkeypatch.setattr(bulk.core_database, "SessionLocal", tracked_session)
    storage = MagicMock(wraps=plain_storage)
    for name in ("delete_prefix", "delete", "stat"):
        getattr(storage, name).side_effect = outside_session(getattr(plain_storage, name))
    return storage


def _expected_hashed_key(prefix, name, basename):
    digest = hashlib.sha256(name.encode("utf-8", errors="surrogatepass")).hexdigest()[:16]
    return f"{prefix}_hashed/{digest}-{basename}"


def _stage_upload(tmp_path, factory, storage, files, *, filename="export.zip"):
    job_id = uuid.uuid4()
    staged_key = bulk._archive_key(job_id)
    storage.save(
        upload_entry_service.UPLOAD_STAGING_STORAGE_AREA,
        upload_entry_service.upload_staging_storage_key(staged_key),
        _zip(tmp_path, files).read_bytes(),
    )
    with factory.begin() as db:
        ingestion_crud.create_ingestion_job(
            job_id,
            MOCK_USER_ID,
            activity_ingestion_constants.IngestionJobKind.BULK_IMPORT,
            db,
            filename=filename,
            staged_key=staged_key,
            import_source="generic",
            files_total=len(files),
        )
    return job_id


def _erase_account(factory, storage):
    with factory.begin() as db:
        db.connection().exec_driver_sql("PRAGMA foreign_keys = ON")
        users_crud.delete_user(MOCK_USER_ID, db)
    ingestion_integration.delete_bulk_import_errors(MOCK_USER_ID, storage)


class TestClosedBulkImport:
    def test_unattached_folder_archive_is_discarded_after_releasing_the_job_lock(
        self, tmp_path, factory, plain_storage, batch_storage
    ):
        job_id = uuid.uuid4()
        with factory.begin() as db:
            ingestion_crud.create_ingestion_job(
                job_id,
                MOCK_USER_ID,
                activity_ingestion_constants.IngestionJobKind.BULK_IMPORT,
                db,
                import_source="generic",
            )
            ingestion_crud.mark_failed(job_id, _FAILED, db)
        folder = tmp_path / "drop"
        folder.mkdir()
        (folder / "a.fit").write_bytes(b"original")

        bulk.feed_archive_from_directory(job_id, MOCK_USER_ID, "generic", str(folder), batch_storage)

        key = upload_entry_service.upload_staging_storage_key(bulk._archive_key(job_id))
        batch_storage.delete.assert_called_once_with(_STAGING, key)
        assert plain_storage.get(_STAGING, key) is None
        assert (folder / "a.fit").read_bytes() == b"original"

    @pytest.mark.parametrize("boundary", ["progress", "checkpoint", "completion"])
    @pytest.mark.parametrize("erased", [True, False], ids=["account-erased", "failed-folder"])
    def test_late_writes_stop_at_the_first_closed_job_boundary(
        self, boundary, erased, tmp_path, factory, plain_storage, batch_storage, monkeypatch
    ):
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_RETENTION_DAYS", 0)
        files = {"bad.fit": b"failed"}
        if boundary != "completion":
            files["next.fit"] = b"unprocessed"
        if boundary == "progress":
            monkeypatch.setattr(bulk, "_PROGRESS_EVERY_FILES", 1)
        if boundary == "checkpoint":
            monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)
        job_id = _stage_upload(tmp_path, factory, plain_storage, files, filename="upload.zip" if erased else None)
        staged_key = bulk._archive_key(job_id)
        key = upload_entry_service.upload_staging_storage_key(staged_key)
        original = plain_storage.get(_STAGING, key)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        plain_storage.save(_AREA, prefix + "earlier.fit", b"earlier")
        other = f"{OTHER_USER_ID}/{job_id}/other.fit"
        plain_storage.save(_AREA, other, b"other")

        def close_during_import(*_args, **_kwargs):
            # The worker already has the ZIP locally when a different transaction closes the job.
            if erased:
                _erase_account(factory, plain_storage)
            else:
                with factory.begin() as db:
                    ingestion_crud.mark_failed(job_id, _FAILED, db)
            raise core_exceptions.InvalidInputError("bad file")

        with patch.object(
            bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", side_effect=close_during_import
        ) as process:
            assert bulk.run_bulk_import_job(job_id, batch_storage) is False

        process.assert_called_once()
        batch_storage.save_stream.assert_called_once()
        assert batch_storage.save_stream.call_args.args[:2] == (_AREA, prefix + "bad.fit")
        assert plain_storage.get(_AREA, other) == b"other"
        if erased:
            batch_storage.save.assert_called_once()
            assert batch_storage.save.call_args.args[:2] == (_AREA, prefix + "_retention.json")
            batch_storage.delete_prefix.assert_called_once_with(_AREA, str(MOCK_USER_ID))
            assert plain_storage.get(_AREA, prefix + "bad.fit") is None
            assert plain_storage.get(_AREA, prefix + "_retention.json") is None
            assert plain_storage.get(_STAGING, key) is None
        else:
            row = _job(factory, job_id)
            assert (row.status, row.staged_key, row.cursor) == ("failed", staged_key, None)
            batch_storage.delete_prefix.assert_not_called()
            batch_storage.delete.assert_not_called()
            assert plain_storage.get(_AREA, prefix + "earlier.fit") == b"earlier"
            assert plain_storage.get(_AREA, prefix + "bad.fit") == files["bad.fit"]
            assert plain_storage.get(_STAGING, key) == original

    def test_failure_after_erasure_discards_the_callers_archive(self, tmp_path, factory, plain_storage, batch_storage):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"file.fit": b"data"}, filename=None)
        staged_key = bulk._archive_key(job_id)
        _erase_account(factory, plain_storage)

        ingestion_service.fail_ingestion_job(job_id, _FAILED, batch_storage, staged_key)

        batch_storage.copy.assert_not_called()
        assert plain_storage.get(_STAGING, upload_entry_service.upload_staging_storage_key(staged_key)) is None


class TestFailedArchiveRecovery:
    def test_dead_letter_preserves_the_failed_and_unprocessed_folder_members(
        self, tmp_path, factory, _publish_local_platform, monkeypatch
    ):
        storage = _publish_local_platform.storage
        files = {"bad.fit": b"failed", "next.fit": b"unprocessed"}
        job_id = _stage_upload(tmp_path, factory, storage, files, filename=None)
        key = upload_entry_service.upload_staging_storage_key(bulk._archive_key(job_id))
        original = storage.get(_STAGING, key)
        assert original is not None
        recovery = f"{MOCK_USER_ID}/{job_id}/_archive.zip"
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        with (
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=core_exceptions.InvalidInputError("bad file"),
            ),
            patch.object(storage, "save_stream", side_effect=platform_providers.StorageBackendUnavailableError("down")),
            pytest.raises(platform_providers.StorageBackendUnavailableError),
        ):
            bulk.run_bulk_import_job(job_id, storage)

        assert _job(factory, job_id).cursor is None
        event = Event(
            event_id="evt-1",
            event_type=ingestion_events.ACTIVITY_BULK_IMPORT_CONTINUE,
            source="test",
            timestamp="2026-12-14T00:00:00+00:00",
            payload={"job_id": str(job_id)},
            retry_count=5,
            max_attempts=5,
        )
        with patch.object(storage, "copy", wraps=storage.copy) as copy:
            ingestion_subscribers.on_bulk_import_dead_letter(event, "down")

        row = _job(factory, job_id)
        assert (row.status, row.error_code, row.staged_key) == ("failed", _FAILED.value, None)
        copy.assert_called_once_with(_STAGING, key, _AREA, recovery)
        assert storage.get(_AREA, recovery) == original
        assert storage.get(_STAGING, key) is None

    @pytest.mark.parametrize(
        "error",
        [None, platform_providers.StorageBackendUnavailableError("down"), OSError("disk error")],
        ids=["deleted", "backend-unavailable", "io-error"],
    )
    def test_erasure_during_copy_removes_the_late_archive_and_always_discards_staging(
        self, error, tmp_path, factory, plain_storage, caplog
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"next.fit": b"original"}, filename=None)
        key = upload_entry_service.upload_staging_storage_key(bulk._archive_key(job_id))
        original = plain_storage.get(_STAGING, key)
        assert original is not None
        recovery = f"{MOCK_USER_ID}/{job_id}/_archive.zip"
        save_stream = plain_storage.save_stream
        delete = plain_storage.delete

        def erase_before_write(*args, **kwargs):
            # LocalStorage.copy has opened the staged archive but has not published its destination yet.
            with factory.begin() as db:
                job = db.get(ingestion_models.ActivityIngestionJob, job_id)
                assert job.status == "failed"
                db.delete(job)
            ingestion_integration.delete_bulk_import_errors(MOCK_USER_ID, plain_storage)
            written = save_stream(*args, **kwargs)
            assert plain_storage.get(_AREA, recovery) == original
            return written

        def delete_blob(area, blob_key):
            if error is not None and (area, blob_key) == (_AREA, recovery):
                raise error
            delete(area, blob_key)

        with (
            patch.object(plain_storage, "save_stream", side_effect=erase_before_write) as write,
            patch.object(plain_storage, "delete", side_effect=delete_blob),
        ):
            ingestion_service.fail_ingestion_job(job_id, _FAILED, plain_storage)

        write.assert_called_once()
        assert plain_storage.list_keys(_STAGING) == []
        if error is None:
            assert plain_storage.list_keys(_AREA) == []
        else:
            assert plain_storage.get(_AREA, recovery) == original
            assert any(
                record.levelno == logging.WARNING and record.exc_info and record.exc_info[1] is error
                for record in caplog.records
            )

    def test_releasing_an_already_cleared_staging_key_still_finds_the_job(self, tmp_path, factory, plain_storage):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"next.fit": b"original"}, filename=None)
        ingestion_service.fail_ingestion_job(job_id, _FAILED, plain_storage)
        assert _job(factory, job_id).staged_key is None

        with factory.begin() as db:
            assert ingestion_crud.release_recovered_archive(job_id, bulk._archive_key(job_id), db) is True

    @pytest.mark.parametrize(
        ("error", "caller_key"),
        [(platform_providers.StorageBackendUnavailableError("down"), None), (OSError("disk full"), "other.zip")],
        ids=["dead-letter", "stale-caller-key"],
    )
    def test_failed_recovery_copy_keeps_staging_until_job_retention_expires(
        self, error, caller_key, tmp_path, factory, plain_storage, monkeypatch, caplog
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"next.fit": b"only copy"}, filename=None)
        staged_key = bulk._archive_key(job_id)
        key = upload_entry_service.upload_staging_storage_key(staged_key)
        original = plain_storage.get(_STAGING, key)
        assert original is not None
        with (
            patch.object(plain_storage, "copy", side_effect=error) as copy,
            patch.object(
                upload_entry_service, "discard_staged_upload", wraps=upload_entry_service.discard_staged_upload
            ) as discard,
        ):
            ingestion_service.fail_ingestion_job(job_id, _FAILED, plain_storage, caller_key)
            # A late worker can still hold the key after the dead-letter callback.
            ingestion_service.fail_ingestion_job(job_id, _FAILED, plain_storage, staged_key)

        row = _job(factory, job_id)
        assert (row.status, row.staged_key) == ("failed", staged_key)
        copy.assert_called_once_with(_STAGING, key, _AREA, f"{MOCK_USER_ID}/{job_id}/_archive.zip")
        discard.assert_not_called()
        assert any(
            record.levelno == logging.WARNING
            and record.exc_info
            and record.exc_info[1] is error
            and record.job_id == job_id
            and record.user_id == MOCK_USER_ID
            for record in caplog.records
        )
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_RETENTION_DAYS", 90)
        clock = MagicMock()
        clock.now.return_value = datetime.now(UTC) + timedelta(days=89)
        assert ingestion_service.sweep_stale_staged_blobs(clock, plain_storage) == 0
        assert plain_storage.get(_STAGING, key) == original
        clock.now.return_value += timedelta(days=2)
        ingestion_service.prune_expired_ingestion_jobs(clock)
        assert ingestion_service.sweep_stale_staged_blobs(clock, plain_storage) == 1
        assert plain_storage.get(_STAGING, key) is None

    @pytest.mark.parametrize("closure", ["dead-letter", "stale"])
    def test_a_late_batch_cannot_discard_the_only_copy_after_terminal_failure(
        self, closure, tmp_path, factory, plain_storage, monkeypatch
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"a.fit": b"original"}, filename=None)
        key = upload_entry_service.upload_staging_storage_key(bulk._archive_key(job_id))
        original = plain_storage.get(_STAGING, key)
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)

        def close_during_import(*_args, **_kwargs):
            if closure == "dead-letter":
                ingestion_service.fail_ingestion_job(job_id, _FAILED, plain_storage)
            else:
                clock = MagicMock()
                clock.now.return_value = datetime.now(UTC) + timedelta(days=2)
                ingestion_service.fail_stale_ingestion_jobs(clock, plain_storage)
            return []

        with (
            patch.object(plain_storage, "copy", side_effect=platform_providers.StorageBackendUnavailableError("down")),
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=close_during_import,
            ),
        ):
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        assert _job(factory, job_id).status == "failed"
        assert plain_storage.get(_STAGING, key) == original

    def test_failed_upload_is_discarded_without_a_recovery_copy(self, tmp_path, factory, plain_storage):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"bad.fit": b"bad"}, filename="upload.zip")
        with patch.object(plain_storage, "copy", wraps=plain_storage.copy) as copy:
            ingestion_service.fail_ingestion_job(job_id, _FAILED, plain_storage)

        copy.assert_not_called()
        key = upload_entry_service.upload_staging_storage_key(bulk._archive_key(job_id))
        assert plain_storage.get(_STAGING, key) is None

    def test_rolled_back_attachment_discards_only_the_uncommitted_archive(self, tmp_path, factory, plain_storage):
        job_id = uuid.uuid4()
        with factory.begin() as db:
            ingestion_crud.create_ingestion_job(
                job_id,
                MOCK_USER_ID,
                activity_ingestion_constants.IngestionJobKind.BULK_IMPORT,
                db,
                import_source="generic",
            )
        folder = tmp_path / "drop"
        folder.mkdir()
        original = folder / "a.fit"
        original.write_bytes(b"original")
        with (
            patch.object(
                bulk.activity_ingestion_dispatch_service, "commit_or_publish", side_effect=RuntimeError("down")
            ) as commit,
            patch.object(plain_storage, "copy", wraps=plain_storage.copy) as copy,
        ):
            bulk.feed_archive_from_directory(job_id, MOCK_USER_ID, "generic", str(folder), plain_storage)

        commit.assert_called_once()
        copy.assert_not_called()
        assert _job(factory, job_id).status == "failed"
        assert original.read_bytes() == b"original"
        key = upload_entry_service.upload_staging_storage_key(bulk._archive_key(job_id))
        assert plain_storage.get(_STAGING, key) is None


class TestLegacyFailedRetention:
    def test_legacy_candidates_exclude_reserved_names_and_keep_first_basename_order(self):
        job_id = uuid.uuid4()
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        members = ["", "a/", "a/_archive.zip", "a/b.fit", "a/c.fit", "b/_retention.json", "b/a.fit", "b/b.fit"]

        assert bulk._legacy_candidate_keys(MOCK_USER_ID, job_id, members) == (
            prefix + "b.fit",
            prefix + "c.fit",
            prefix + "a.fit",
        )

    def test_successful_upload_across_batches_leaves_no_retention_files_or_probes(
        self, tmp_path, factory, plain_storage, batch_storage, monkeypatch
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"a.fit": b"a", "b.fit": b"b"})
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)
        with patch.object(bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", return_value=[]):
            assert bulk.run_bulk_import_job(job_id, batch_storage) is True
            assert plain_storage.list_keys(_AREA) == []
            assert bulk.run_bulk_import_job(job_id, batch_storage) is False

        row = _job(factory, job_id)
        assert (row.status, row.files_done, row.files_failed) == ("completed", 2, 0)
        assert plain_storage.list_keys(_AREA) == []
        batch_storage.save.assert_not_called()
        batch_storage.stat.assert_not_called()

    @pytest.mark.parametrize("first_failed", [False, True], ids=["success", "too-large-to-keep"])
    def test_fresh_upload_never_probes_after_a_checkpoint_without_retained_files(
        self, first_failed, tmp_path, factory, plain_storage, batch_storage, monkeypatch
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"a.fit": b"large", "b.fit": b"b"})
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_BYTES_PER_JOB", 1)
        failure = core_exceptions.InvalidInputError("bad file")
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=[failure if first_failed else [], failure],
        ):
            assert bulk.run_bulk_import_job(job_id, batch_storage) is True
            if first_failed:
                assert json.loads(plain_storage.get(_AREA, f"{MOCK_USER_ID}/{job_id}/_retention.json")) == {"files": {}}
            assert bulk.run_bulk_import_job(job_id, batch_storage) is False

        batch_storage.stat.assert_not_called()
        assert plain_storage.get(_AREA, f"{MOCK_USER_ID}/{job_id}/b.fit") == b"b"

    def test_resumed_upload_recovers_nested_basenames_once_without_scanning_storage(
        self, tmp_path, factory, plain_storage, batch_storage, monkeypatch
    ):
        mib = 1024 * 1024
        files = {
            "a/bad.fit": b"duplicate basename",
            "export/bad.fit": b"already imported",
            "large.fit": b"x" * (10 * mib + 1),
            "small.fit": b"ok",
        }
        job_id = _stage_upload(tmp_path, factory, plain_storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        manifest = prefix + "_retention.json"
        legacy = prefix + "bad.fit"
        # A sparse file gives LocalStorage.stat the real size without allocating a 90 MiB buffer.
        plain_storage.save(_AREA, legacy, b"legacy")
        with (tmp_path / _AREA / legacy).open("r+b") as stored:
            stored.truncate(90 * mib)
        with factory.begin() as db:
            ingestion_crud.record_bulk_progress(job_id, "export/bad.fit", 1, 1, db, release=True)
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)

        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=core_exceptions.InvalidInputError("bad file"),
        ):
            assert bulk.run_bulk_import_job(job_id, batch_storage) is True
            assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {legacy: 90 * mib}}
            assert plain_storage.get(_AREA, prefix + "large.fit") is None
            assert batch_storage.stat.call_args_list == [
                call(_AREA, legacy),
                call(_AREA, prefix + "large.fit"),
                call(_AREA, prefix + "small.fit"),
            ]
            batch_storage.stat.reset_mock()
            assert bulk.run_bulk_import_job(job_id, batch_storage) is False

        batch_storage.stat.assert_not_called()
        batch_storage.list_keys.assert_not_called()
        batch_storage.iter_objects.assert_not_called()
        batch_storage.exists.assert_not_called()
        assert batch_storage.get.call_args_list == [call(_AREA, manifest)] * 2
        assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {legacy: 90 * mib, prefix + "small.fit": 2}}
        assert plain_storage.get(_AREA, prefix + "small.fit") == files["small.fit"]
        row = _job(factory, job_id)
        assert (row.status, row.files_done, row.files_failed) == ("completed", 1, 3)

    @pytest.mark.parametrize("interrupted_write", [False, True])
    def test_legacy_failure_persists_an_empty_budget_after_probing_the_crash_window(
        self, interrupted_write, tmp_path, factory, plain_storage, batch_storage, monkeypatch
    ):
        files = {f"{i:02}.fit": b"data" for i in range(11)}
        job_id = _stage_upload(tmp_path, factory, plain_storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        with factory.begin() as db:
            ingestion_crud.record_bulk_progress(job_id, "00.fit", 0, 1, db, release=True)
        if interrupted_write:
            plain_storage.save(_AREA, prefix + "01.fit", b"retry")
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)
        with patch.object(bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", return_value=[]):
            assert bulk.run_bulk_import_job(job_id, batch_storage) is True
            assert batch_storage.stat.call_args_list == [call(_AREA, prefix + f"{i:02}.fit") for i in range(10)]
            assert plain_storage.get(_AREA, prefix + "01.fit") is None
            assert json.loads(plain_storage.get(_AREA, prefix + "_retention.json")) == {"files": {}}
            batch_storage.stat.reset_mock()
            monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", len(files))
            assert bulk.run_bulk_import_job(job_id, batch_storage) is False

        batch_storage.stat.assert_not_called()
        batch_storage.save.assert_called_once()

    def test_local_resume_skips_invalid_legacy_keys_and_counts_existing_files(
        self, tmp_path, factory, plain_storage, batch_storage, monkeypatch
    ):
        files = {"a\tb.fit": b"invalid key", "bad.fit": b"old", "new.fit": b"new"}
        job_id = _stage_upload(tmp_path, factory, plain_storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        plain_storage.save(_AREA, prefix + "bad.fit", b"old")
        with factory.begin() as db:
            ingestion_crud.record_bulk_progress(job_id, "bad.fit", 0, 2, db, release=True)
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", False)
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_FILES_PER_JOB", 1)
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=core_exceptions.InvalidInputError("bad file"),
        ):
            assert bulk.run_bulk_import_job(job_id, batch_storage) is False

        assert batch_storage.stat.call_args_list == [call(_AREA, prefix + name) for name in files]
        assert json.loads(plain_storage.get(_AREA, prefix + "_retention.json")) == {"files": {prefix + "bad.fit": 3}}
        assert plain_storage.get(_AREA, prefix + "new.fit") is None

    def test_stat_outage_does_not_publish_a_partial_budget_or_advance_the_cursor(
        self, tmp_path, factory, plain_storage, monkeypatch
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"a.fit": b"a", "b.fit": b"b"})
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        plain_storage.save(_AREA, prefix + "a.fit", b"a")
        with factory.begin() as db:
            ingestion_crud.record_bulk_progress(job_id, "a.fit", 0, 1, db, release=True)
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        with (
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=core_exceptions.InvalidInputError("bad file"),
            ),
            patch.object(
                plain_storage,
                "stat",
                side_effect=[
                    plain_storage.stat(_AREA, prefix + "a.fit"),
                    platform_providers.StorageBackendUnavailableError("down"),
                ],
            ),
            pytest.raises(platform_providers.StorageBackendUnavailableError),
        ):
            bulk.run_bulk_import_job(job_id, plain_storage)

        row = _job(factory, job_id)
        assert (row.status, row.cursor, row.files_failed) == ("pending", "a.fit", 1)
        assert plain_storage.get(_AREA, prefix + "_retention.json") is None
        assert plain_storage.get(_AREA, prefix + "b.fit") is None

    @pytest.mark.parametrize("replacement", [b"12", b"123"])
    def test_replacing_a_file_must_bring_an_over_budget_job_under_the_cap(
        self, replacement, tmp_path, plain_storage, monkeypatch
    ):
        job_id = uuid.uuid4()
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        key = prefix + "retry.fit"
        prior = {prefix + "other.fit": 8, key: 4}
        plain_storage.save(_AREA, key, b"old!")
        plain_storage.save(_AREA, prefix + "_retention.json", json.dumps({"files": prior}).encode())
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_BYTES_PER_JOB", 10)
        member = core_file_uploads.ZipMember(name="retry.fit", size=len(replacement), stored_name="retry.fit")
        with zipfile.ZipFile(_zip(tmp_path, {"retry.fit": replacement})) as archive:
            bulk._keep_failed_member(archive, member, MOCK_USER_ID, job_id, plain_storage)

        expected = replacement if len(replacement) <= 2 else b"old!"
        assert plain_storage.get(_AREA, key) == expected
        assert json.loads(plain_storage.get(_AREA, prefix + "_retention.json"))["files"] == {
            **prior,
            key: len(expected),
        }


class TestFailedMemberRetention:
    @pytest.mark.parametrize("filename", [None, "import.zip"], ids=["server-directory", "upload"])
    def test_a_flat_digest_filename_cannot_overwrite_a_nested_member(self, filename, tmp_path, factory, plain_storage):
        nested = "2025/bad.fit"
        digest = hashlib.sha256(nested.encode()).hexdigest()[:16]
        flat = f"{digest}-bad.fit"
        files = {nested: b"nested", flat: b"flat"}
        job_id = _stage_upload(tmp_path, factory, plain_storage, files, filename=filename)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=core_exceptions.InvalidInputError("bad file"),
        ):
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        assert _job(factory, job_id).files_failed == 2
        assert plain_storage.get(_AREA, prefix + flat) == files[flat]
        assert plain_storage.get(_AREA, prefix + "_hashed/" + flat) == files[nested]

    @pytest.mark.parametrize(
        ("name", "basename"),
        [
            ("dir\twith\ttab/bad.fit", "bad.fit"),
            ("山" + "a" * 251 + ".fit", "山" + "a" * 117 + ".fit"),
        ],
        ids=["tab-in-directory", "oversized-filename"],
    )
    def test_server_directory_keeps_nonportable_members_on_disk(self, name, basename, tmp_path, factory, plain_storage):
        # Stage the packed folder directly so the source filesystem need not support the oversized name.
        job_id = _stage_upload(tmp_path, factory, plain_storage, {name: b"original"}, filename=None)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=core_exceptions.InvalidInputError("bad file"),
        ):
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        row = _job(factory, job_id)
        assert (row.filename, row.status, row.files_failed, row.staged_key) == (None, "completed", 1, None)
        key = _expected_hashed_key(prefix, name, basename)
        assert plain_storage.get(_AREA, key) == b"original"
        assert (tmp_path / _AREA / key).read_bytes() == b"original"

    @pytest.mark.parametrize("filename", [None, "import.zip"], ids=["server-directory", "upload"])
    def test_deep_unicode_members_keep_distinct_bounded_keys_across_batches(
        self, filename, tmp_path, factory, _publish_local_platform, monkeypatch
    ):
        storage = _publish_local_platform.storage
        files = {f"{(char * 80 + '/') * 4}bad.fit": char.encode() for char in ("山", "海")}
        job_id = _stage_upload(tmp_path, factory, storage, files, filename=filename)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)
        with (
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=core_exceptions.InvalidInputError("bad file"),
            ),
            patch.object(storage, "stat", wraps=storage.stat) as stat,
        ):
            assert bulk.run_bulk_import_job(job_id, storage) is True
            assert bulk.run_bulk_import_job(job_id, storage) is False

        assert _job(factory, job_id).files_failed == 2
        stat.assert_not_called()
        for name, data in files.items():
            assert len((prefix + name).encode("utf-8")) > 1024
            assert storage.get(_AREA, _expected_hashed_key(prefix, name, "bad.fit")) == data

    def test_failed_member_key_uses_utf8_byte_limits_and_keeps_complete_characters(self):
        prefix = f"{MOCK_USER_ID}/{uuid.uuid4()}/"
        name = "山" * 65 + "a.fit"
        assert len(name.encode("utf-8")) == 200
        assert bulk._failed_member_key(prefix, name) == prefix + name
        over_limit = "山" * 65 + "ab.fit"
        assert bulk._failed_member_key(prefix, over_limit) == _expected_hashed_key(
            prefix, over_limit, "山" * 40 + ".fit"
        )

        long_name = "山/" * 108 + "a" + "路" * 50 + "." + "骑" * 20
        key = bulk._failed_member_key(prefix, long_name)
        assert key == _expected_hashed_key(prefix, long_name, "a" + "路" * 39 + "." + "骑" * 10)
        assert all(len(segment.encode("utf-8")) < 175 for segment in key.split("/"))
        assert len(key.encode("utf-8")) < 255

    @pytest.mark.parametrize(
        ("name", "basename"),
        [
            ("", "member"),
            (".", "member"),
            ("..", "member"),
            ("_hashed", "_hashed"),
            ("_retention.json", "_retention.json"),
            (".hidden.fit", "hidden.fit"),
            ("dir\\..bad..", "bad"),
            ("a\tb\x7f\ufffe\uffff.fit", "a_b___.fit"),
            ("bad\ud800.fit", "bad_.fit"),
        ],
    )
    def test_failed_member_key_sanitizes_nonportable_basenames(self, name, basename):
        prefix = f"{MOCK_USER_ID}/{uuid.uuid4()}/"
        assert bulk._failed_member_key(prefix, name) == _expected_hashed_key(prefix, name, basename)

    @pytest.mark.parametrize("batch_size", [2, 20])
    def test_retention_is_capped_per_job_across_batches_and_import_continues(
        self, batch_size, tmp_path, factory, _publish_local_platform, monkeypatch, caplog
    ):
        files = {f"bad{i}.fit": b"x" * size for i, size in enumerate([3, 4, 3, 1, 1])}
        files["good.fit"] = b"ok"
        storage = _publish_local_platform.storage
        job_id = _stage_upload(tmp_path, factory, storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        prior = prefix + "prior.fit"
        manifest = prefix + "_retention.json"
        storage.save(_AREA, prior, b"prior")
        storage.save(_AREA, f"{MOCK_USER_ID}/{uuid.uuid4()}/other.fit", b"unrelated")
        # Represent a nearly full job without allocating 100 MiB of test data.
        storage.save(_AREA, manifest, json.dumps({"files": {prior: _CAP - 6}}).encode())

        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", batch_size)
        failures = [core_exceptions.InvalidInputError("bad file") for _ in range(5)]
        with patch.object(
            bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", side_effect=[*failures, []]
        ) as process:
            for offset in range(0, len(files), batch_size):
                assert bulk.run_bulk_import_job(job_id, storage) is (offset + batch_size < len(files))

        row = _job(factory, job_id)
        assert (row.status, row.files_failed, row.files_done) == ("completed", 5, 1)
        assert process.call_count == len(files)
        assert process.call_args.args[1].endswith("good.fit")
        expected = {prior: _CAP - 6, prefix + "bad0.fit": 3, prefix + "bad2.fit": 3}
        assert storage.list_keys(_AREA, prefix) == sorted([manifest, *expected])
        assert json.loads(storage.get(_AREA, manifest)) == {"files": expected}
        assert "retention limit" in caplog.text

    def test_consumed_folder_keeps_all_failures_even_beyond_both_upload_limits(
        self, tmp_path, factory, plain_storage, monkeypatch
    ):
        folder = tmp_path / "drop"
        files = {"2025/bad.fit": b"first", "2026/bad.fit": b"second", "bad.fit": b"flat"}
        for name, data in files.items():
            path = folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        monkeypatch.setattr(bulk.core_config, "bulk_import_dir_for", lambda user_id: str(folder))
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", False)
        # Scale the upload caps down to the first file's size and count.
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_BYTES_PER_JOB", len(b"first"))
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_FILES_PER_JOB", 1)
        with (
            patch.object(bulk.activity_ingestion_dispatch_service.activity_ingestion_background, "submit") as submit,
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=core_exceptions.InvalidInputError("bad file"),
            ),
            patch.object(plain_storage, "list_keys", wraps=plain_storage.list_keys) as listing,
            factory() as db,
        ):
            job = bulk.start_from_directory(MOCK_USER_ID, "generic", plain_storage, db)
            run, *args = submit.call_args.args
            run(*args)

        row = _job(factory, job.id)
        assert (row.filename, row.status, row.files_failed, row.staged_key) == (None, "completed", 3, None)
        listing.assert_not_called()
        prefix = f"{MOCK_USER_ID}/{job.id}/"
        assert plain_storage.get(_AREA, prefix + "_retention.json") is None
        for name, data in files.items():
            assert not (folder / name).exists()
            key = prefix + "bad.fit" if name == "bad.fit" else _expected_hashed_key(prefix, name, "bad.fit")
            assert plain_storage.get(_AREA, key) == data

    @pytest.mark.parametrize("durable", [False, True])
    def test_server_directory_retention_outage_only_interrupts_a_retryable_job(
        self, durable, tmp_path, factory, plain_storage, monkeypatch, caplog
    ):
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", durable)
        files = {"bad.fit": b"bad", "good.fit": b"ok"}
        job_id = _stage_upload(tmp_path, factory, plain_storage, files, filename=None)
        outage = platform_providers.StorageBackendUnavailableError("down")
        with (
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=[core_exceptions.InvalidInputError("bad file"), []],
            ) as process,
            patch.object(plain_storage, "save_stream", side_effect=outage) as write,
        ):
            if durable:
                with pytest.raises(platform_providers.StorageBackendUnavailableError):
                    bulk.run_bulk_import_job(job_id, plain_storage)
                row = _job(factory, job_id)
                assert (row.status, row.cursor, row.staged_key) == ("pending", None, bulk._archive_key(job_id))
                assert process.call_count == 1
                return
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        assert write.call_args.args[:2] == (_AREA, f"{MOCK_USER_ID}/{job_id}/bad.fit")
        assert (bulk.logger.name, logging.WARNING, "Bulk import: could not keep a failed file") in caplog.record_tuples
        assert process.call_args.args[1].endswith("good.fit")
        row = _job(factory, job_id)
        assert (row.status, row.files_done, row.files_failed, row.cursor) == ("completed", 1, 1, "good.fit")

    def test_retry_before_first_checkpoint_does_not_charge_a_retained_file_twice(
        self, tmp_path, factory, _publish_local_platform, monkeypatch
    ):
        storage = _publish_local_platform.storage
        files = {"a.fit": b"a" * 4, "b.fit": b"b" * 6, "c.fit": b"c"}
        job_id = _stage_upload(tmp_path, factory, storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_BYTES_PER_JOB", 10)
        failure = core_exceptions.InvalidInputError("bad file")
        outage = platform_providers.StorageBackendUnavailableError("down")
        with (
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=[failure, outage, failure, failure, failure],
            ),
            patch.object(storage, "list_keys", wraps=storage.list_keys) as listing,
            patch.object(storage, "stat", wraps=storage.stat) as stat,
        ):
            with pytest.raises(platform_providers.StorageBackendUnavailableError):
                bulk.run_bulk_import_job(job_id, storage)
            row = _job(factory, job_id)
            assert (row.cursor, row.files_failed) == (None, 0)
            assert storage.get(_AREA, prefix + "a.fit") == files["a.fit"]
            assert bulk.run_bulk_import_job(job_id, storage) is False

        manifest = prefix + "_retention.json"
        assert storage.list_keys(_AREA, prefix) == [manifest, prefix + "a.fit", prefix + "b.fit"]
        assert json.loads(storage.get(_AREA, manifest)) == {"files": {prefix + "a.fit": 4, prefix + "b.fit": 6}}
        listing.assert_not_called()
        stat.assert_not_called()
        assert _job(factory, job_id).files_failed == 3

    @pytest.mark.parametrize("operation", ["get", "save", "save_stream"])
    def test_retention_outage_retries_the_same_member_and_charges_it_once(
        self, operation, tmp_path, factory, plain_storage, monkeypatch
    ):
        files = {"a.fit": b"aaaa", "b.fit": b"bb", "c.fit": b"c"}
        job_id = _stage_upload(tmp_path, factory, plain_storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        manifest = prefix + "_retention.json"
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_BYTES_PER_JOB", 6)
        outage = platform_providers.StorageBackendUnavailableError("down")
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=core_exceptions.InvalidInputError("bad file"),
        ):
            with (
                patch.object(plain_storage, operation, side_effect=outage),
                pytest.raises(platform_providers.StorageBackendUnavailableError),
            ):
                bulk.run_bulk_import_job(job_id, plain_storage)

            row = _job(factory, job_id)
            assert (row.status, row.cursor, row.files_failed) == ("pending", None, 0)
            assert plain_storage.get(_AREA, prefix + "a.fit") is None
            if operation == "save_stream":
                assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {prefix + "a.fit": 4}}
            else:
                assert plain_storage.get(_AREA, manifest) is None
            with (
                patch.object(plain_storage, "exists", wraps=plain_storage.exists) as exists,
                patch.object(plain_storage, "stat", wraps=plain_storage.stat) as stat,
                patch.object(plain_storage, "save_stream", wraps=plain_storage.save_stream) as write,
            ):
                assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        exists.assert_not_called()
        stat.assert_not_called()
        assert [c.args[1] for c in write.call_args_list] == [prefix + "a.fit", prefix + "b.fit"]
        assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {prefix + "a.fit": 4, prefix + "b.fit": 2}}
        assert plain_storage.get(_AREA, prefix + "a.fit") == files["a.fit"]
        assert plain_storage.get(_AREA, prefix + "b.fit") == files["b.fit"]
        assert plain_storage.get(_AREA, prefix + "c.fit") is None

    @pytest.mark.parametrize("wrote_blob", [False, True], ids=["reservation-only", "lost-acknowledgement"])
    def test_success_before_first_failure_reclaims_the_interrupted_reservation(
        self, wrote_blob, tmp_path, factory, plain_storage, monkeypatch
    ):
        files = {"a.fit": b"aaaa", "b.fit": b"bbb", "c.fit": b"cccc"}
        job_id = _stage_upload(tmp_path, factory, plain_storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        manifest = prefix + "_retention.json"
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "MAX_FAILED_RETENTION_BYTES_PER_JOB", 6)
        save_stream = plain_storage.save_stream

        def interrupt_write(*args, **kwargs):
            if wrote_blob:
                save_stream(*args, **kwargs)
            raise platform_providers.StorageBackendUnavailableError("interrupted write")

        failure = core_exceptions.InvalidInputError("bad file")
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=[failure, [], failure, failure],
        ):
            with (
                patch.object(plain_storage, "save_stream", side_effect=interrupt_write),
                pytest.raises(platform_providers.StorageBackendUnavailableError),
            ):
                bulk.run_bulk_import_job(job_id, plain_storage)

            assert plain_storage.get(_AREA, prefix + "a.fit") == (files["a.fit"] if wrote_blob else None)
            assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {prefix + "a.fit": 4}}
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        row = _job(factory, job_id)
        assert (row.status, row.files_done, row.files_failed) == ("completed", 1, 2)
        retained = {p.name: p.stat().st_size for p in (tmp_path / _AREA / prefix).glob("*.fit")}
        assert sum(retained.values()) <= bulk.MAX_FAILED_RETENTION_BYTES_PER_JOB
        assert retained == {"b.fit": 3}
        assert plain_storage.get(_AREA, prefix + "b.fit") == files["b.fit"]
        assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {prefix + k: v for k, v in retained.items()}}

    def test_success_only_checkpoint_reclaims_a_full_reservation_for_the_next_batch(
        self, tmp_path, factory, plain_storage, monkeypatch
    ):
        files = {"a.fit": b"retry", "b.fit": b"b" * (10 * 1024 * 1024)}
        job_id = _stage_upload(tmp_path, factory, plain_storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        manifest = prefix + "_retention.json"
        # A previous worker reserved the entire budget and stopped before writing the file or cursor.
        plain_storage.save(_AREA, manifest, json.dumps({"files": {prefix + "a.fit": _CAP}}).encode())
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=[[], core_exceptions.InvalidInputError("bad file")],
        ):
            assert bulk.run_bulk_import_job(job_id, plain_storage) is True
            row = _job(factory, job_id)
            assert (row.status, row.cursor, row.files_done, row.files_failed) == ("pending", "a.fit", 1, 0)
            assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {}}
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        assert plain_storage.get(_AREA, prefix + "b.fit") == files["b.fit"]
        assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {prefix + "b.fit": len(files["b.fit"])}}

    @pytest.mark.parametrize("boundary", ["progress", "checkpoint", "completion"])
    def test_reclaim_outage_prevents_a_worker_from_advancing_the_cursor(
        self, boundary, tmp_path, factory, plain_storage, monkeypatch
    ):
        files = {"a.fit": b"retry"}
        if boundary == "checkpoint":
            files["b.fit"] = b"next"
            monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 1)
        if boundary == "progress":
            monkeypatch.setattr(bulk, "_PROGRESS_EVERY_FILES", 1)
        job_id = _stage_upload(tmp_path, factory, plain_storage, files)
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        with (
            patch.object(bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", return_value=[]),
            patch.object(plain_storage, "get", side_effect=platform_providers.StorageBackendUnavailableError("down")),
            pytest.raises(platform_providers.StorageBackendUnavailableError),
        ):
            bulk.run_bulk_import_job(job_id, plain_storage)

        row = _job(factory, job_id)
        assert (row.status, row.cursor, row.files_done, row.staged_key) == (
            "pending",
            None,
            0,
            bulk._archive_key(job_id),
        )

    @pytest.mark.parametrize("filename", [None, "upload.zip"], ids=["server-directory", "upload"])
    def test_successful_batch_reads_the_manifest_at_most_once_across_progress_saves(
        self, filename, tmp_path, factory, plain_storage, monkeypatch
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"a.fit": b"a", "b.fit": b"b"}, filename=filename)
        monkeypatch.setattr(bulk, "_PROGRESS_EVERY_FILES", 1)
        with (
            patch.object(bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", return_value=[]),
            patch.object(plain_storage, "get", wraps=plain_storage.get) as read,
        ):
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        expected = [] if filename is None else [call(_AREA, f"{MOCK_USER_ID}/{job_id}/_retention.json")]
        assert read.call_args_list == expected

    def test_local_reclaim_outage_warns_and_completes_the_import(
        self, tmp_path, factory, plain_storage, monkeypatch, caplog
    ):
        job_id = _stage_upload(tmp_path, factory, plain_storage, {"a.fit": b"retry"})
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", False)
        with (
            patch.object(bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", return_value=[]),
            patch.object(plain_storage, "get", side_effect=platform_providers.StorageBackendUnavailableError("down")),
        ):
            assert bulk.run_bulk_import_job(job_id, plain_storage) is False

        assert "could not reclaim" in caplog.text
        assert _job(factory, job_id).status == "completed"

    @pytest.mark.parametrize("initialized", [False, True])
    def test_success_reclaims_a_previous_failure_only_if_the_manifest_is_loaded(
        self, initialized, tmp_path, factory, plain_storage
    ):
        job_id = uuid.uuid4()
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        manifest = prefix + "_retention.json"
        key = prefix + "a.fit"
        plain_storage.save(_AREA, key, b"aaaa")
        plain_storage.save(_AREA, manifest, json.dumps({"files": {key: 4}}).encode())
        retention = bulk._FailedRetention()
        if initialized:
            retention.initialize(plain_storage, prefix)
        storage = MagicMock(wraps=plain_storage)
        member = core_file_uploads.ZipMember(name="a.fit", size=4, stored_name="a.fit")
        with (
            zipfile.ZipFile(_zip(tmp_path, {"a.fit": b"aaaa"})) as archive,
            patch.object(bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", return_value=[]),
        ):
            assert bulk._import_member(archive, member, MOCK_USER_ID, MagicMock(), job_id, storage, retention)

        if initialized:
            assert plain_storage.get(_AREA, key) is None
            assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": {}}
            assert retention.remaining_bytes == _CAP
        else:
            assert storage.mock_calls == []

    @pytest.mark.parametrize("operation", ["delete", "save"])
    def test_success_cleanup_outage_only_interrupts_a_retryable_job(self, operation, tmp_path, factory, caplog):
        job_id = uuid.uuid4()
        key = f"{MOCK_USER_ID}/{job_id}/a.fit"
        retention = bulk._FailedRetention(initialized=True, known_sizes={key: 4}, remaining_bytes=_CAP - 4)
        member = core_file_uploads.ZipMember(name="a.fit", size=4, stored_name="a.fit")
        storage = MagicMock()
        getattr(storage, operation).side_effect = platform_providers.StorageBackendUnavailableError("down")
        with (
            zipfile.ZipFile(_zip(tmp_path, {"a.fit": b"aaaa"})) as archive,
            patch.object(bulk.activity_ingestion_pipeline_service, "validate_prepare_and_store_file", return_value=[]),
        ):
            with (
                patch.object(bulk.core_config.settings, "JOBS_ENABLED", True),
                pytest.raises(platform_providers.StorageBackendUnavailableError),
            ):
                bulk._import_member(archive, member, MOCK_USER_ID, MagicMock(), job_id, storage, retention)
            with patch.object(bulk.core_config.settings, "JOBS_ENABLED", False):
                assert bulk._import_member(archive, member, MOCK_USER_ID, MagicMock(), job_id, storage, retention)

        assert "could not reclaim" in caplog.text
        assert retention.known_sizes == {key: 4}
        assert retention.remaining_bytes == _CAP - 4

    def test_local_manifest_outage_warns_without_charging_or_writing_the_blob(
        self, tmp_path, plain_storage, monkeypatch, caplog
    ):
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", False)
        job_id = uuid.uuid4()
        retention = bulk._FailedRetention()
        member = core_file_uploads.ZipMember(name="bad.fit", size=3, stored_name="bad.fit")
        outage = platform_providers.StorageBackendUnavailableError("down")
        with (
            zipfile.ZipFile(_zip(tmp_path, {"bad.fit": b"bad"})) as archive,
            patch.object(plain_storage, "save", side_effect=outage),
        ):
            bulk._keep_failed_member(archive, member, MOCK_USER_ID, job_id, plain_storage, retention)

        assert (bulk.logger.name, logging.WARNING, "Bulk import: could not keep a failed file") in caplog.record_tuples
        assert retention.remaining_bytes == _CAP
        assert retention.known_sizes == {}
        assert plain_storage.get(_AREA, f"{MOCK_USER_ID}/{job_id}/bad.fit") is None

    def test_rejected_blob_write_restores_the_prior_manifest_and_budget(self, tmp_path, plain_storage):
        job_id = uuid.uuid4()
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        manifest = prefix + "_retention.json"
        prior = {prefix + "prior.fit": _CAP - 3}
        plain_storage.save(_AREA, manifest, json.dumps({"files": prior}).encode())
        retention = bulk._FailedRetention()
        member = core_file_uploads.ZipMember(name="bad.fit", size=3, stored_name="bad.fit")
        with (
            zipfile.ZipFile(_zip(tmp_path, {"bad.fit": b"bad"})) as archive,
            patch.object(plain_storage, "save", wraps=plain_storage.save) as save,
            patch.object(plain_storage, "save_stream", side_effect=ValueError("bad key")),
        ):
            bulk._keep_failed_member(archive, member, MOCK_USER_ID, job_id, plain_storage, retention)

        assert [json.loads(c.args[2])["files"] for c in save.call_args_list] == [
            {**prior, prefix + "bad.fit": 3},
            prior,
        ]
        assert retention.remaining_bytes == 3
        assert retention.known_sizes == prior
        assert json.loads(plain_storage.get(_AREA, manifest)) == {"files": prior}

    @pytest.mark.parametrize(("retained", "member_size"), [(100, 1), (80, _CAP // 80)], ids=["file-cap", "byte-cap"])
    def test_full_cap_needs_one_manifest_read_and_no_area_scan_per_batch(
        self, retained, member_size, tmp_path, factory, plain_storage, monkeypatch
    ):
        storage = plain_storage
        unrelated = tmp_path / _AREA / str(OTHER_USER_ID) / str(uuid.uuid4())
        unrelated.mkdir(parents=True)
        for i in range(2000):
            (unrelated / f"{i}.fit").touch()

        data = b"x" * member_size
        files = {f"{i:03}.fit": data if i < retained else b"x" for i in range(retained + 200)}
        job_id = _stage_upload(tmp_path, factory, storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        manifest = prefix + "_retention.json"
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", 200)
        with (
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=core_exceptions.InvalidInputError("bad file"),
            ),
            patch.object(storage, "get", wraps=storage.get) as read,
            patch.object(storage, "exists", wraps=storage.exists) as exists,
            patch.object(storage, "save", wraps=storage.save) as save,
            patch.object(storage, "save_stream", wraps=storage.save_stream) as write,
            patch.object(storage, "list_keys", wraps=storage.list_keys) as listing,
            patch.object(storage, "iter_objects", wraps=storage.iter_objects) as iteration,
            patch.object(storage, "stat", wraps=storage.stat) as stat,
        ):
            assert bulk.run_bulk_import_job(job_id, storage) is True
            assert bulk.run_bulk_import_job(job_id, storage) is False

        assert read.call_args_list == [call(_AREA, manifest)] * 2
        exists.assert_not_called()
        listing.assert_not_called()
        iteration.assert_not_called()
        stat.assert_not_called()
        expected = {prefix + f"{i:03}.fit": member_size for i in range(retained)}
        assert save.call_count == retained
        assert [c.args[1] for c in write.call_args_list] == list(expected)
        assert json.loads(storage.get(_AREA, manifest)) == {"files": expected}
        assert {prefix + p.name for p in (tmp_path / _AREA / prefix).iterdir()} == {manifest, *expected}
        assert _job(factory, job_id).files_failed == len(files)

    def test_an_understated_member_cannot_overrun_the_remaining_space(self, tmp_path):
        storage = MagicMock()
        job_id = uuid.uuid4()
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        storage.get.return_value = json.dumps({"files": {prefix + "prior.fit": _CAP - 1}}).encode()
        member = core_file_uploads.ZipMember(name="bad.fit", size=1, stored_name="bad.fit")
        with zipfile.ZipFile(_zip(tmp_path, {"bad.fit": b"two"})) as archive:
            bulk._keep_failed_member(archive, member, MOCK_USER_ID, job_id, storage)

        storage.get.assert_called_once_with(_AREA, prefix + "_retention.json")
        storage.exists.assert_not_called()
        storage.stat.assert_not_called()
        storage.save.assert_not_called()
        storage.save_stream.assert_not_called()

    @pytest.mark.parametrize("files", [[], {"job/a.fit": -1}, {"job/a.fit": True}, {"job/a.fit": "1"}])
    def test_invalid_manifest_sizes_cannot_reset_the_budget(self, files):
        storage = MagicMock()
        storage.get.return_value = json.dumps({"files": files}).encode()
        retention = bulk._FailedRetention()

        with pytest.raises(ValueError):
            retention.initialize(storage, "job/")

    def test_first_failure_saves_only_the_actual_file_size_in_the_manifest(self, tmp_path):
        storage = MagicMock()
        job_id = uuid.uuid4()
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        retention = bulk._FailedRetention()
        member = core_file_uploads.ZipMember(name="bad.fit", size=1, stored_name="bad.fit")
        with (
            zipfile.ZipFile(_zip(tmp_path, {"bad.fit": b"two"})) as archive,
            patch.object(core_file_uploads, "max_bytes_for", return_value=4),
        ):
            bulk._keep_failed_member(archive, member, MOCK_USER_ID, job_id, storage, retention)

        assert retention.remaining_bytes == _CAP - 3
        storage.save_stream.assert_called_once()
        storage.save.assert_called_once_with(
            _AREA,
            prefix + "_retention.json",
            json.dumps({"files": {prefix + "bad.fit": 3}}, separators=(",", ":")).encode(),
            content_type="application/json",
        )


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

        storage.delete_prefix.assert_called_once_with(_AREA, str(MOCK_USER_ID))

    def test_erases_recovered_archives_failed_members_and_manifests_only_for_the_owner(
        self, tmp_path, factory, plain_storage
    ):
        folder_id = _stage_upload(tmp_path, factory, plain_storage, {"next.fit": b"unprocessed"}, filename=None)
        ingestion_service.fail_ingestion_job(folder_id, _FAILED, plain_storage)

        # Only uploaded archives use a retention manifest.
        upload_id = _stage_upload(tmp_path, factory, plain_storage, {"bad.fit": b"failed"})
        with patch.object(
            bulk.activity_ingestion_pipeline_service,
            "validate_prepare_and_store_file",
            side_effect=core_exceptions.InvalidInputError("bad file"),
        ):
            assert bulk.run_bulk_import_job(upload_id, plain_storage) is False

        other_key = f"{OTHER_USER_ID}/{uuid.uuid4()}/_archive.zip"
        plain_storage.save(_AREA, other_key, b"other archive")
        assert set(plain_storage.list_keys(_AREA)) == {
            f"{MOCK_USER_ID}/{folder_id}/_archive.zip",
            f"{MOCK_USER_ID}/{upload_id}/bad.fit",
            f"{MOCK_USER_ID}/{upload_id}/_retention.json",
            other_key,
        }

        ingestion_integration.delete_bulk_import_errors(MOCK_USER_ID, plain_storage)

        assert plain_storage.list_keys(_AREA) == [other_key]
        assert plain_storage.get(_AREA, other_key) == b"other archive"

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
