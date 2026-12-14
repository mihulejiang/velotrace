"""A footprint photo that conflicts on insert leaves the rest of the transaction usable."""

import uuid

import pytest
from sqlalchemy import select

import core.exceptions as core_exceptions
import modules.activities.activity.footprint_photo_crud as footprint_photo_crud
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
