"""Unit tests for geotagged footprint photo import."""

import io
import json
import uuid
from datetime import UTC, datetime
from unittest.mock import MagicMock

import jasil.providers as platform_providers
import pytest
from PIL import Image

import core.exceptions as core_exceptions
import modules.activities.activity.footprint_photo_schema as schema
import modules.activities.activity.footprint_photo_service as service

HASH = "a" * 64
RIDE = uuid.uuid4()


def _jpeg(width: int = 3000, height: int = 2000) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (40, 160, 120)).save(out, format="JPEG")
    return out.getvalue()


def _meta(**overrides) -> schema.FootprintPhotoMeta:
    base = {
        "latitude": 39.99,
        "longitude": 116.2,
        "source_hash": HASH,
        "taken_local": "2026-11-23T07:30:00",
        "offset": "+08:00",
    }
    return schema.FootprintPhotoMeta(**(base | overrides))


class _Storage:
    def __init__(self) -> None:
        self.saved: dict[str, bytes] = {}
        self.deleted: list[str] = []

    def save(self, area: str, key: str, data: bytes, content_type: str) -> None:
        self.saved[key] = data

    def delete(self, area: str, key: str) -> None:
        self.deleted.append(key)


class _Db:
    def commit(self) -> None:
        pass

    def rollback(self) -> None:
        pass


@pytest.fixture
def crud(monkeypatch):
    created = []
    monkeypatch.setattr(service.footprint_photo_crud, "get_by_source_hash", lambda *_: None)
    monkeypatch.setattr(service.footprint_photo_crud, "find_same_capture", lambda *_: None)
    monkeypatch.setattr(
        service.footprint_photo_crud,
        "find_covering_activity",
        lambda *_: (RIDE, datetime(2026, 11, 22, 23, 30, tzinfo=UTC)),
    )
    monkeypatch.setattr(
        service.footprint_photo_crud, "create", lambda db, **fields: created.append(type("Row", (), fields)) or fields
    )
    return created


def test_meta_resolves_the_capture_instant_from_the_camera_offset() -> None:
    meta = _meta(taken_local="2026-11-23T14:21:05", offset="+08:00")
    assert meta.wall_clock() == datetime(2026, 11, 23, 14, 21, 5)
    assert meta.instant() == datetime(2026, 11, 23, 6, 21, 5, tzinfo=UTC)


def test_meta_without_offset_has_a_wall_clock_but_no_instant() -> None:
    meta = _meta(taken_local="2026-11-23T14:21:05", offset=None)
    assert meta.instant() is None
    assert meta.wall_clock() is not None
    assert _meta(taken_local="not a date").wall_clock() is None


def test_meta_treats_zero_zero_as_no_position() -> None:
    assert not _meta(latitude=0, longitude=0).has_position()
    assert _meta().has_position()


def test_meta_rejects_out_of_range_coordinates_and_bad_hashes() -> None:
    with pytest.raises(ValueError):
        _meta(latitude=91)
    with pytest.raises(ValueError):
        _meta(source_hash="xyz")


def test_parse_metadata_needs_one_entry_per_file() -> None:
    raw = json.dumps([{"latitude": 1, "longitude": 2, "source_hash": HASH}])
    assert len(service.parse_metadata(raw, 1)) == 1
    with pytest.raises(core_exceptions.InvalidInputError):
        service.parse_metadata(raw, 2)
    with pytest.raises(core_exceptions.InvalidInputError):
        service.parse_metadata("{", 1)


def test_import_stores_a_resized_photo_and_thumbnail(crud) -> None:
    storage = _Storage()
    upload = service.PhotoUpload("IMG_0001.JPG", lambda: _jpeg())
    result = service.import_photos(uuid.uuid4(), [upload], [_meta()], storage, _Db())  # type: ignore[arg-type]

    assert result.imported == 1 and not result.failed
    photo_key = next(k for k in storage.saved if not k.endswith("_thumb.jpg"))
    thumb_key = next(k for k in storage.saved if k.endswith("_thumb.jpg"))
    with Image.open(io.BytesIO(storage.saved[photo_key])) as photo:
        assert max(photo.size) == 2048
    with Image.open(io.BytesIO(storage.saved[thumb_key])) as thumb:
        assert max(thumb.size) == 320
    assert crud[0].width == 2048 and crud[0].photo_path == photo_key


def test_import_skips_photos_without_position_and_duplicates(monkeypatch, crud) -> None:
    storage = _Storage()
    other = "b" * 64
    monkeypatch.setattr(
        service.footprint_photo_crud, "get_by_source_hash", lambda user, h, db: object() if h == other else None
    )
    uploads = [service.PhotoUpload("a.jpg", _jpeg), service.PhotoUpload("b.jpg", _jpeg)]
    metas = [_meta(latitude=0, longitude=0), _meta(source_hash=other)]
    result = service.import_photos(uuid.uuid4(), uploads, metas, storage, _Db())  # type: ignore[arg-type]

    assert result.imported == 0 and result.duplicates == 1
    assert [(f.index, f.reason) for f in result.failed] == [(0, "no_location")]
    assert storage.saved == {}


def test_import_reports_an_unreadable_image_and_keeps_going(crud) -> None:
    storage = _Storage()
    uploads = [service.PhotoUpload("bad.jpg", lambda: b"not an image"), service.PhotoUpload("ok.jpg", _jpeg)]
    metas = [_meta(source_hash="c" * 64), _meta()]
    result = service.import_photos(uuid.uuid4(), uploads, metas, storage, _Db())  # type: ignore[arg-type]

    assert result.imported == 1
    assert [(f.index, f.reason) for f in result.failed] == [(0, "invalid_image")]


def test_import_links_the_ride_in_progress(crud) -> None:
    result = service.import_photos(
        uuid.uuid4(),
        [service.PhotoUpload("a.jpg", _jpeg)],
        [_meta()],
        _Storage(),
        _Db(),  # type: ignore[arg-type]
    )
    assert result.imported == 1
    assert crud[0].activity_id == RIDE
    assert crud[0].taken_local == datetime(2026, 11, 23, 7, 30)


def test_import_rejects_photos_without_time_or_taken_outside_a_ride(monkeypatch, crud) -> None:
    monkeypatch.setattr(service.footprint_photo_crud, "find_covering_activity", lambda *_: None)
    storage = _Storage()
    uploads = [service.PhotoUpload("a.jpg", _jpeg), service.PhotoUpload("b.jpg", _jpeg)]
    metas = [_meta(taken_local=None, source_hash="d" * 64), _meta()]
    result = service.import_photos(uuid.uuid4(), uploads, metas, storage, _Db())  # type: ignore[arg-type]

    assert result.imported == 0
    assert [(f.index, f.reason) for f in result.failed] == [(0, "no_time"), (1, "outside_ride")]
    assert storage.saved == {} and crud == []


def test_import_skips_a_copy_taken_at_the_same_second_and_spot(monkeypatch, crud) -> None:
    monkeypatch.setattr(service.footprint_photo_crud, "find_same_capture", lambda *_: object())
    storage = _Storage()
    result = service.import_photos(
        uuid.uuid4(),
        [service.PhotoUpload("copy.jpg", _jpeg)],
        [_meta()],
        storage,
        _Db(),  # type: ignore[arg-type]
    )
    assert result.duplicates == 1 and result.imported == 0
    assert storage.saved == {}


def test_import_refuses_an_oversized_batch() -> None:
    uploads = [service.PhotoUpload("a.jpg", _jpeg)] * 21
    with pytest.raises(core_exceptions.InvalidInputError):
        service.import_photos(uuid.uuid4(), uploads, [_meta()] * 21, _Storage(), _Db())  # type: ignore[arg-type]


def test_blob_route_refuses_a_forged_token() -> None:
    with pytest.raises(core_exceptions.AccessConcealedError):
        service.read_photo_blob(uuid.uuid4(), "forged", thumb=True, storage=_Storage(), db=_Db())  # type: ignore[arg-type]


class TestFootprintPhotoProfileTransfer:
    """Round-trip profile export and restore tests for footprint photos and image blobs."""

    def test_export_reports_the_missing_photo_and_unreadable_thumbnail(self, monkeypatch) -> None:
        import modules.activities.activity.contracts as activity_contracts
        import modules.activities.activity.footprint_photo_profile_service as profile_service
        import modules.users.users_profile.contracts as users_profile_contracts

        record = activity_contracts.FootprintPhotoArchiveRecord(
            id=uuid.uuid4(),
            latitude=31.23,
            longitude=121.47,
            photo_path="orig.jpg",
            thumb_path="thumb.jpg",
            source_hash=HASH,
        )
        monkeypatch.setattr(profile_service.footprint_photo_crud, "list_archive_records", lambda uid, db: [record])
        storage = MagicMock()
        storage.get.side_effect = [None, OSError("offline")]
        ctx = users_profile_contracts.ProfileExportContext(
            user_id=uuid.uuid4(),
            db=MagicMock(),
            storage=storage,
            archive=MagicMock(),
            counts={},
            batch_size=50,
            check_memory=MagicMock(),
            check_timeout=MagicMock(),
        )
        after_commit = profile_service.export_profile(ctx)
        assert after_commit is not None
        after_commit()
        assert ctx.warnings == [
            {"entry": f"footprint_photos/{record.id}.jpg", "reason": "missing"},
            {"entry": f"footprint_photos/{record.id}_thumb.jpg", "reason": "read_failed"},
        ]
        assert ctx.counts["footprint_photo_files"] == 0

    def test_export_and_restore_preserves_records_remaps_activity_and_copies_blobs(self, monkeypatch, tmp_path) -> None:
        import zipfile
        from unittest.mock import MagicMock

        from jasil.backends.storage_local import LocalStorage

        import modules.activities.activity.contracts as activity_contracts
        import modules.activities.activity.footprint_photo_constants as constants
        import modules.activities.activity.footprint_photo_profile_service as profile_service
        import modules.users.users_profile.contracts as users_profile_contracts
        import modules.users.users_profile.utils as profile_utils

        source_user = uuid.uuid4()
        target_user = uuid.uuid4()
        old_photo_id = uuid.uuid4()
        old_activity_id = uuid.uuid4()
        new_activity_id = uuid.uuid4()

        photo_bytes = _jpeg(800, 600)
        thumb_bytes = _jpeg(320, 240)
        src_storage = LocalStorage(tmp_path / "src")
        src_photo_key = f"{source_user}/orig.jpg"
        src_thumb_key = f"{source_user}/orig_thumb.jpg"
        src_storage.save(constants.PHOTO_STORAGE_AREA, src_photo_key, photo_bytes, "image/jpeg")
        src_storage.save(constants.PHOTO_STORAGE_AREA, src_thumb_key, thumb_bytes, "image/jpeg")

        record = activity_contracts.FootprintPhotoArchiveRecord(
            id=old_photo_id,
            activity_id=old_activity_id,
            latitude=31.2304,
            longitude=121.4737,
            taken_at=datetime(2026, 11, 23, 2, 15, 0, tzinfo=UTC),
            taken_local=datetime(2026, 11, 23, 10, 15, 0),
            photo_path=src_photo_key,
            thumb_path=src_thumb_key,
            source_hash="e" * 64,
            width=800,
            height=600,
            created_at=datetime(2026, 11, 23, 3, 0, 0, tzinfo=UTC),
        )
        monkeypatch.setattr(profile_service.footprint_photo_crud, "list_archive_records", lambda uid, db: [record])

        zip_buf = io.BytesIO()
        export_counts: dict[str, int] = {}
        with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED) as zipf:
            writer = profile_utils.ZipArchiveWriter(zipf, export_counts)
            export_ctx = users_profile_contracts.ProfileExportContext(
                user_id=source_user,
                db=MagicMock(),
                storage=src_storage,
                archive=writer,
                counts=export_counts,
                batch_size=50,
                check_memory=lambda _op: None,
                check_timeout=lambda: None,
            )
            after_export = profile_service.export_profile(export_ctx)
            assert after_export is not None
            after_export()

        assert export_counts["footprint_photos"] == 1
        assert export_counts["footprint_photo_files"] == 2

        dst_storage = LocalStorage(tmp_path / "dst")
        staged_rows: list[dict[str, object]] = []
        monkeypatch.setattr(profile_service.footprint_photo_crud, "get_by_source_hash", lambda uid, h, db: None)
        monkeypatch.setattr(
            profile_service.footprint_photo_crud,
            "create",
            lambda db, **fields: staged_rows.append(fields) or fields,
        )

        import_counts: dict[str, int] = {}
        with zipfile.ZipFile(io.BytesIO(zip_buf.getvalue()), "r") as zipf:
            reader = profile_utils.ZipArchiveReader(
                zipf,
                max_json_bytes=16 * 1024 * 1024,
                max_uncompressed_bytes=64 * 1024 * 1024,
                max_memory_mb=1024,
                enable_memory_monitoring=False,
            )
            import_ctx = users_profile_contracts.ProfileImportContext(
                user_id=target_user,
                db=MagicMock(),
                storage=dst_storage,
                archive=reader,
                counts=import_counts,
                ids={"activities": {old_activity_id: new_activity_id}},
                batch_size=50,
                check_memory=lambda _op: None,
                check_timeout=lambda: None,
                check_activity_count=lambda _n: None,
            )
            after_import = profile_service.restore_profile(import_ctx)
            assert after_import is not None
            after_import()

        assert import_counts["footprint_photos"] == 1
        assert import_counts["footprint_photo_files"] == 2
        assert len(staged_rows) == 1
        restored = staged_rows[0]
        assert restored["user_id"] == target_user
        assert restored["activity_id"] == new_activity_id
        assert restored["latitude"] == pytest.approx(31.2304)
        assert restored["longitude"] == pytest.approx(121.4737)
        assert restored["source_hash"] == "e" * 64
        assert restored["width"] == 800
        assert restored["height"] == 600
        assert restored["photo_path"] != src_photo_key
        assert str(restored["photo_path"]).startswith(f"{target_user}/")
        assert dst_storage.get(constants.PHOTO_STORAGE_AREA, str(restored["photo_path"])) == photo_bytes
        assert dst_storage.get(constants.PHOTO_STORAGE_AREA, str(restored["thumb_path"])) == thumb_bytes

        # A prior interrupted restore can leave only the thumbnail. Reuse both stored keys.
        dst_storage.delete(constants.PHOTO_STORAGE_AREA, str(restored["photo_path"]))
        monkeypatch.setattr(
            profile_service.footprint_photo_crud, "get_by_source_hash", lambda uid, h, db: MagicMock(**restored)
        )
        with zipfile.ZipFile(io.BytesIO(zip_buf.getvalue()), "r") as zipf:
            from dataclasses import replace

            reader = profile_utils.ZipArchiveReader(
                zipf,
                max_json_bytes=16 * 1024 * 1024,
                max_uncompressed_bytes=64 * 1024 * 1024,
                max_memory_mb=1024,
                enable_memory_monitoring=False,
            )
            repair = profile_service.restore_profile(replace(import_ctx, archive=reader))
            assert repair is not None
            repair()
        assert import_counts["footprint_photos"] == 0
        assert import_counts["footprint_photo_files"] == 1
        assert len(staged_rows) == 1
        assert dst_storage.get(constants.PHOTO_STORAGE_AREA, str(restored["photo_path"])) == photo_bytes

    def test_restore_handles_legacy_archive_without_footprint_photos_section(self) -> None:
        import zipfile
        from unittest.mock import MagicMock

        import modules.activities.activity.footprint_photo_profile_service as profile_service
        import modules.users.users_profile.contracts as users_profile_contracts
        import modules.users.users_profile.utils as profile_utils

        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED) as zipf:
            zipf.writestr("data/activities.json", "[]")

        counts: dict[str, int] = {}
        with zipfile.ZipFile(io.BytesIO(zip_buf.getvalue()), "r") as zipf:
            reader = profile_utils.ZipArchiveReader(
                zipf,
                max_json_bytes=16 * 1024 * 1024,
                max_uncompressed_bytes=64 * 1024 * 1024,
                max_memory_mb=1024,
                enable_memory_monitoring=False,
            )
            ctx = users_profile_contracts.ProfileImportContext(
                user_id=uuid.uuid4(),
                db=MagicMock(),
                storage=MagicMock(),
                archive=reader,
                counts=counts,
                ids={},
                batch_size=50,
                check_memory=lambda _op: None,
                check_timeout=lambda: None,
                check_activity_count=lambda _n: None,
            )
            assert profile_service.restore_profile(ctx) is None

        assert counts["footprint_photos"] == 0
        assert counts["footprint_photo_files"] == 0

    def test_restore_skips_duplicate_source_hash_and_regenerates_missing_thumb(self, monkeypatch, tmp_path) -> None:
        import zipfile
        from unittest.mock import MagicMock

        from jasil.backends.storage_local import LocalStorage

        import modules.activities.activity.footprint_photo_constants as constants
        import modules.activities.activity.footprint_photo_profile_service as profile_service
        import modules.users.users_profile.contracts as users_profile_contracts
        import modules.users.users_profile.utils as profile_utils

        user_id = uuid.uuid4()
        dup_id = uuid.uuid4()
        fresh_id = uuid.uuid4()
        photo_bytes = _jpeg(900, 600)

        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, "w", zipfile.ZIP_DEFLATED) as zipf:
            zipf.writestr(
                constants.PROFILE_ARCHIVE_PATH,
                json.dumps(
                    [
                        {
                            "id": str(dup_id),
                            "latitude": 39.9,
                            "longitude": 116.3,
                            "photo_path": "old/dup.jpg",
                            "thumb_path": "old/dup_thumb.jpg",
                            "source_hash": "1" * 64,
                        },
                        {
                            "id": str(fresh_id),
                            "latitude": 39.91,
                            "longitude": 116.31,
                            "photo_path": "old/fresh.jpg",
                            "thumb_path": "old/fresh_thumb.jpg",
                            "source_hash": "2" * 64,
                        },
                    ]
                ),
            )
            # Only the full photo is archived; the thumbnail is missing and should be rebuilt.
            zipf.writestr(f"{constants.PROFILE_ARCHIVE_FOLDER}{fresh_id}.jpg", photo_bytes)

        dst_storage = LocalStorage(tmp_path / "dst")
        staged_rows: list[dict[str, object]] = []
        monkeypatch.setattr(
            profile_service.footprint_photo_crud,
            "get_by_source_hash",
            lambda uid, h, db: (
                MagicMock(photo_path="target/dup.jpg", thumb_path="target/dup_thumb.jpg") if h == "1" * 64 else None
            ),
        )
        monkeypatch.setattr(
            profile_service.footprint_photo_crud,
            "create",
            lambda db, **fields: staged_rows.append(fields) or fields,
        )

        counts: dict[str, int] = {}
        with zipfile.ZipFile(io.BytesIO(zip_buf.getvalue()), "r") as zipf:
            reader = profile_utils.ZipArchiveReader(
                zipf,
                max_json_bytes=16 * 1024 * 1024,
                max_uncompressed_bytes=64 * 1024 * 1024,
                max_memory_mb=1024,
                enable_memory_monitoring=False,
            )
            ctx = users_profile_contracts.ProfileImportContext(
                user_id=user_id,
                db=MagicMock(),
                storage=dst_storage,
                archive=reader,
                counts=counts,
                ids={},
                batch_size=50,
                check_memory=lambda _op: None,
                check_timeout=lambda: None,
                check_activity_count=lambda _n: None,
            )
            after_import = profile_service.restore_profile(ctx)
            assert after_import is not None
            after_import()

        assert counts["footprint_photos"] == 1
        assert counts["footprint_photo_files"] == 2
        assert len(staged_rows) == 1
        rebuilt_thumb = dst_storage.get(constants.PHOTO_STORAGE_AREA, str(staged_rows[0]["thumb_path"]))
        assert rebuilt_thumb is not None
        with Image.open(io.BytesIO(rebuilt_thumb)) as thumb_img:
            assert max(thumb_img.size) == 320


class TestDeleteUserPhotos:
    def test_deletes_only_that_users_prefix(self):
        storage = MagicMock()
        user_id = uuid.uuid4()

        service.delete_user_photos(user_id, storage)

        storage.delete_prefix.assert_called_once_with("footprint_photos", str(user_id))

    def test_deletes_photos_and_thumbnails_only_for_the_owner(self, _publish_local_platform):
        storage = _publish_local_platform.storage
        user_id = uuid.uuid4()
        other_key = f"{uuid.uuid4()}/ride.jpg"
        storage.save("footprint_photos", f"{user_id}/ride.jpg", b"photo")
        storage.save("footprint_photos", f"{user_id}/ride_thumb.jpg", b"thumbnail")
        storage.save("footprint_photos", other_key, b"other photo")

        service.delete_user_photos(user_id, storage)

        assert storage.list_keys("footprint_photos") == [other_key]
        assert storage.get("footprint_photos", other_key) == b"other photo"

    def test_a_storage_failure_is_logged_not_raised(self):
        storage = MagicMock()
        storage.delete_prefix.side_effect = platform_providers.StorageBackendUnavailableError("down")

        service.delete_user_photos(uuid.uuid4(), storage)

        storage.delete_prefix.assert_called_once()


class TestSweepUnreferencedPhotos:
    def test_sweeps_the_photo_area_keeping_what_a_row_names(self, monkeypatch):
        calls = []
        monkeypatch.setattr(
            service.core_blob_sweep,
            "sweep_unreferenced_blobs",
            lambda storage, area, referenced: calls.append((storage, area, referenced)) or 2,
        )
        storage = MagicMock()

        assert service.sweep_unreferenced_photos(storage) == 2
        assert calls == [(storage, "footprint_photos", service.footprint_photo_crud.referenced_keys)]

    def test_referenced_keys_are_the_photo_and_thumbnail_keys_rows_name(self):
        from sqlalchemy import insert
        from tests._helpers.db import create_sqlite_session

        import modules.activities.activity.models as activity_models

        session = create_sqlite_session()
        owner = uuid.uuid4()
        session.execute(
            insert(activity_models.FootprintPhoto),
            [
                {
                    "id": uuid.uuid4(),
                    "user_id": owner,
                    "latitude": 40.0,
                    "longitude": 116.0,
                    "photo_path": f"{owner}/a.jpg",
                    "thumb_path": f"{owner}/a_thumb.jpg",
                    "source_hash": "a" * 64,
                    "created_at": datetime(2026, 1, 1, tzinfo=UTC),
                }
            ],
        )
        session.commit()
        keys = [f"{owner}/a.jpg", f"{owner}/a_thumb.jpg", f"{owner}/orphan.jpg"]

        kept = service.footprint_photo_crud.referenced_keys(keys, session)

        assert kept == {f"{owner}/a.jpg", f"{owner}/a_thumb.jpg"}
        session.close()
        session.bind.dispose()
