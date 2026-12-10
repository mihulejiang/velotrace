"""Concurrent known-timezone and unknown-timezone uploads share the first activity's original file identity."""

import hashlib
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select

import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.integration_service as activity_integration
import modules.activities.activity.models as activity_models
import modules.activities.activity_ingestion.velorealm_files as realm_files
from tests._helpers.db import ensure_user


def test_equivalent_uploads_share_one_activity_across_sessions(pg_factory):
    owner = uuid.uuid4()
    ensure_user(pg_factory, owner)
    fixtures = Path(__file__).parents[1] / "activities" / "activity_ingestion" / "fixtures"
    start = datetime(2026, 9, 7, 12, tzinfo=UTC)
    barrier = threading.Barrier(2)

    def store(filename):
        file = fixtures / filename
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        alternatives = realm_files.alternate_timezone_footers(str(file))
        parsed = activity_contracts.ParsedActivity(
            activity=activity_contracts.ActivityCore(
                user_id=owner,
                name="Ride",
                activity_type=1,
                distance=300,
                start_time=start,
                end_time=start + timedelta(seconds=60),
                total_elapsed_time=60,
                total_timer_time=60,
                **{k: False for k in activity_contracts.ActivityCore.model_fields if k.startswith("hide_")},
            ),
            source=activity_contracts.ImportSource(kind="upload", content_hash=digest),
        )
        with pg_factory() as db:
            barrier.wait(timeout=10)
            match = activity_integration.get_equivalent_file_activity(owner, start, digest, alternatives.keys(), db)
            saved = match[0] if match else activity_integration.store_parsed_activity(parsed, db)
            db.commit()
            return saved.id

    with ThreadPoolExecutor(max_workers=2) as pool:
        ids = list(pool.map(store, ["realm-old-kathmandu.fit.bin", "realm-legacy-stable.fit.bin"]))
    assert ids[0] == ids[1]
    with pg_factory() as db:
        assert db.scalars(select(activity_models.Activity.id)).all() == [ids[0]]
