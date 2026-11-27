"""Unit tests for geotagged footprint photo import."""

import io
import json
import uuid
from datetime import UTC, datetime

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
