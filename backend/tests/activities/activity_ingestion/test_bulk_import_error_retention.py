"""Retention and erasure of the failed bulk-import files kept in the ``bulk_import_errors`` storage area."""

import hashlib
import time
import uuid
import zipfile
from unittest.mock import MagicMock, call, patch

import jasil.providers as platform_providers
import pytest
from jasil.backends.storage_local import LocalStorage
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


def _expected_hashed_key(prefix, name, basename):
    digest = hashlib.sha256(name.encode("utf-8", errors="surrogatepass")).hexdigest()[:16]
    return f"{prefix}{digest}-{basename}"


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


class TestFailedMemberRetention:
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
        assert len(key.removeprefix(prefix).encode("utf-8")) < 175

    @pytest.mark.parametrize(
        ("name", "basename"),
        [
            ("", "member"),
            (".", "member"),
            ("..", "member"),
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
        storage.save(_AREA, prior, b"prior")
        storage.save(_AREA, f"{MOCK_USER_ID}/{uuid.uuid4()}/other.fit", b"unrelated")
        # Represent a nearly full job without allocating 100 MiB of test data.
        real_stat = storage.stat

        def stat(area, key):
            if area == _AREA and key == prior:
                return platform_providers.ObjectStat(size=_CAP - 6, modified_epoch=time.time())
            return real_stat(area, key)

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
        for name, data in files.items():
            assert not (folder / name).exists()
            key = prefix + "bad.fit" if name == "bad.fit" else _expected_hashed_key(prefix, name, "bad.fit")
            assert plain_storage.get(_AREA, key) == data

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

        assert storage.list_keys(_AREA, prefix) == [prefix + "a.fit", prefix + "b.fit"]
        assert listing.call_args_list == [call(_AREA, prefix)] * 2
        stat.assert_not_called()
        assert _job(factory, job_id).files_failed == 3

    @pytest.mark.parametrize(("retained", "member_size"), [(100, 1), (80, _CAP // 80)], ids=["file-cap", "byte-cap"])
    def test_full_cap_needs_one_listing_and_no_stats_per_batch(
        self, retained, member_size, tmp_path, factory, _publish_local_platform, monkeypatch
    ):
        storage = _publish_local_platform.storage
        data = b"x" * member_size
        files = {f"{i:03}.fit": data if i < retained else b"x" for i in range(retained + 4)}
        job_id = _stage_upload(tmp_path, factory, storage, files)
        prefix = f"{MOCK_USER_ID}/{job_id}/"
        monkeypatch.setattr(bulk.core_config.settings, "JOBS_ENABLED", True)
        monkeypatch.setattr(bulk, "_BATCH_MAX_FILES", retained + 2)
        with (
            patch.object(
                bulk.activity_ingestion_pipeline_service,
                "validate_prepare_and_store_file",
                side_effect=core_exceptions.InvalidInputError("bad file"),
            ),
            patch.object(storage, "list_keys", wraps=storage.list_keys) as listing,
            patch.object(storage, "stat", wraps=storage.stat) as stat,
        ):
            assert bulk.run_bulk_import_job(job_id, storage) is True
            assert bulk.run_bulk_import_job(job_id, storage) is False

        assert storage.list_keys(_AREA, prefix) == [prefix + f"{i:03}.fit" for i in range(retained)]
        assert listing.call_args_list == [call(_AREA, prefix)] * 2
        stat.assert_not_called()
        assert _job(factory, job_id).files_failed == len(files)

    def test_an_understated_member_cannot_overrun_the_remaining_space(self, tmp_path):
        storage = MagicMock()
        job_id = uuid.uuid4()
        storage.list_keys.return_value = [f"{MOCK_USER_ID}/{job_id}/prior.fit"]
        storage.stat.return_value = platform_providers.ObjectStat(size=_CAP - 1, modified_epoch=time.time())
        member = core_file_uploads.ZipMember(name="bad.fit", size=1, stored_name="bad.fit")
        with zipfile.ZipFile(_zip(tmp_path, {"bad.fit": b"two"})) as archive:
            bulk._keep_failed_member(archive, member, MOCK_USER_ID, job_id, storage)

        storage.stat.assert_called_once_with(_AREA, f"{MOCK_USER_ID}/{job_id}/prior.fit")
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
