"""Real VeloRealm FIT files from the same synthetic ride, stored through the file ingestion pipeline."""

import hashlib
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import fitdecode
import pytest
from jasil.backends.storage_local import LocalStorage
from sqlalchemy import select
from tests._helpers.db import create_sqlite_session_factory, ensure_user

import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.models as activity_models
import modules.activities.activity_file_storage.integration_service as activity_file_storage
import modules.activities.activity_ingestion.contracts as ingestion_contracts
import modules.activities.activity_ingestion.pipeline_service as pipeline
import modules.activities.activity_ingestion.velorealm_files as realm_files

_FIXTURES = Path(__file__).with_name("fixtures")
_START = datetime(2026, 9, 7, 12, tzinfo=UTC)


@pytest.mark.parametrize("storage_outage", [False, True])
@pytest.mark.parametrize("old_first", [True, False])
def test_missing_timezone_replays_exact_recording_and_preserves_retained_source(tmp_path, old_first, storage_outage):
    old = (_FIXTURES / "realm-old-kathmandu.fit.bin").read_bytes()
    stable = (_FIXTURES / "realm-legacy-stable.fit.bin").read_bytes()
    different = (_FIXTURES / "realm-legacy-different.fit.bin").read_bytes()
    factory = create_sqlite_session_factory()
    owner, other = uuid.uuid4(), uuid.uuid4()
    for user_id in (owner, other):
        ensure_user(factory, user_id)
    storage = MagicMock(wraps=LocalStorage(str(tmp_path / "objects")))
    source = ingestion_contracts.UploadSource()

    def ingest(data, user_id):
        staged = tmp_path / "ride.fit"
        staged.write_bytes(data)
        parsed = activity_contracts.ParsedActivity(
            activity=activity_contracts.ActivityCore(
                user_id=user_id,
                name="Synthetic",
                distance=300,
                activity_type=1,
                start_time=_START,
                end_time=_START + timedelta(seconds=60),
                total_elapsed_time=60,
                total_timer_time=60,
                **{k: False for k in activity_contracts.ActivityCore.model_fields if k.startswith("hide_")},
            ),
        )
        with (
            factory() as db,
            patch.object(pipeline, "parse_file", return_value=activity_contracts.ParsedFile(activities=[parsed])),
            patch.object(pipeline.users_integration, "get_user", return_value=MagicMock(id=user_id, units="metric")),
            patch.object(pipeline.users_privacy_settings_integration, "get_privacy_settings"),
            patch.object(pipeline.activity_ingestion_enrichment_service, "enrich_parsed_activity"),
            patch("modules.activities.activity.ingestion_service.activity_event_publishers.publish_activity_created"),
        ):
            [saved] = pipeline.store_activities_from_file(
                user_id, str(staged), ".fit", "ride.fit", db, source=source, storage=storage
            )
        assert not staged.exists()
        return saved.id

    first, second = (old, stable) if old_first else (stable, old)
    if storage_outage:
        storage.save.side_effect = OSError("storage unavailable")
        with pytest.raises(OSError, match="storage unavailable"):
            ingest(first, owner)
        with factory() as db:
            original_id = db.scalars(select(activity_models.Activity.id)).one()
        assert activity_file_storage.get_activity_file(original_id, storage) is None
        with pytest.raises(OSError, match="storage unavailable"):
            ingest(second, owner)
        storage.save.side_effect = None
        storage.save.reset_mock()
    else:
        original_id = ingest(first, owner)
    assert ingest(second, owner) == original_id
    assert activity_file_storage.get_activity_file(original_id, storage) == (f"{original_id}.fit", first)
    assert ingest(second, owner) == original_id
    storage.save.assert_called_once()
    assert storage.save.call_args.args[-1] == first
    assert ingest(different, owner) != original_id
    assert ingest(second, other) != original_id
    assert source.receipt.created_count == 3
    assert source.receipt.duplicate_count == (3 if storage_outage else 2)
    with factory() as db:
        original = db.get(activity_models.Activity, original_id)
        assert original.dedup_key == f"file:{hashlib.sha256(first).hexdigest()}:{int(_START.timestamp())}"
        assert len(db.scalars(select(activity_models.Activity.id)).all()) == 3


def test_known_offsets_keep_distinct_file_identities(tmp_path):
    old = (_FIXTURES / "realm-old-kathmandu.fit.bin").read_bytes()
    shanghai_time = int.from_bytes(old[-6:-2], "little") + (8 * 60 - 345) * 60
    variant = old[:-6] + shanghai_time.to_bytes(4, "little")
    shanghai = variant + fitdecode.utils.compute_crc(variant).to_bytes(2, "little")
    path = tmp_path / "ride.fit"
    path.write_bytes(old)
    assert hashlib.sha256(shanghai).hexdigest() not in realm_files.alternate_timezone_footers(str(path))
    path.write_bytes((_FIXTURES / "realm-legacy-stable.fit.bin").read_bytes())
    alternatives = realm_files.alternate_timezone_footers(str(path))
    assert {hashlib.sha256(shanghai).hexdigest(), hashlib.sha256(old).hexdigest()} <= alternatives.keys()


@pytest.mark.parametrize("field", ["header", "product", "serial", "activity-definition", "timestamp", "truncated"])
def test_unrecognised_files_have_no_equivalent_hashes(tmp_path, field):
    data = bytearray((_FIXTURES / "realm-old-kathmandu.fit.bin").read_bytes())
    if field == "truncated":
        del data[2:]
    else:
        position = {"header": 1, "product": 39, "serial": 41, "activity-definition": -44, "timestamp": -6}[field]
        data[position] ^= 1
    path = tmp_path / "other.fit"
    path.write_bytes(data)
    assert not realm_files.alternate_timezone_footers(str(path))
