"""A footprint photo that conflicts on insert leaves the rest of the transaction usable."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select

import core.exceptions as core_exceptions
import modules.activities.activity.footprint_photo_crud as footprint_photo_crud
import modules.activities.activity.footprint_photo_service as footprint_photo_service
import modules.activities.activity.models as activity_models
from tests._helpers.db import ensure_user


def _fields(owner: uuid.UUID, source_hash: str) -> dict[str, object]:
    stem = uuid.uuid4().hex
    return {
        "user_id": owner,
        "latitude": 40.0,
        "longitude": 116.0,
        "photo_path": f"{owner}/{stem}.jpg",
        "thumb_path": f"{owner}/{stem}_thumb.jpg",
        "source_hash": source_hash,
    }


def test_a_conflicting_photo_is_skipped_and_the_next_one_still_commits(pg_factory):
    owner = uuid.uuid4()
    ensure_user(pg_factory, owner)
    with pg_factory() as db:
        footprint_photo_crud.create(db, **_fields(owner, "a" * 64))
        with pytest.raises(core_exceptions.ConflictError):
            footprint_photo_crud.create(db, **_fields(owner, "a" * 64))
        footprint_photo_crud.create(db, **_fields(owner, "b" * 64))
        db.commit()

    with pg_factory() as db:
        hashes = db.scalars(select(activity_models.FootprintPhoto.source_hash)).all()
    assert sorted(hashes) == ["a" * 64, "b" * 64]


def test_photo_pages_keep_stable_ties_and_owner_boundaries(pg_factory, monkeypatch):
    owner, other = uuid.uuid4(), uuid.uuid4()
    ensure_user(pg_factory, owner)
    ensure_user(pg_factory, other)
    monkeypatch.setattr(footprint_photo_service.footprint_photo_constants, "MAX_LISTED_PHOTOS", 2)
    monkeypatch.setattr(footprint_photo_service.footprint_photo_signing, "photo_url", lambda *_args, **_kw: "/photo")
    ids = [uuid.UUID(int=i) for i in range(1, 5)]
    with pg_factory() as db:
        for i, photo_id in enumerate(ids):
            db.add(
                activity_models.FootprintPhoto(
                    id=photo_id,
                    created_at=datetime(2026, 5, 1, tzinfo=UTC),
                    taken_local=datetime(2026, 5, 1),
                    **_fields(owner if i < 3 else other, str(i) * 64),
                )
            )
        db.commit()
        first = footprint_photo_service.list_photos(owner, db)
        assert first.truncated and first.next_offset == 2
        assert [photo.id for photo in first.photos] == [ids[2], ids[1]]
        last = footprint_photo_service.list_photos(owner, db, offset=first.next_offset)
        assert not last.truncated and last.next_offset is None
        assert [photo.id for photo in last.photos] == [ids[0]]
