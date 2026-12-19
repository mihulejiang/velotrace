"""Persistence-level tests for ``create_activity`` against a real session.

The rest of ``test_crud.py`` mocks the ORM boundary, which is right for the query
shapes but cannot catch the failure this file exists for: the write contract and
the read model diverged, and ``create_activity`` was still writing the generated
id back onto its *input*. Every mocked test passed while every real import — the
Garmin sync, direct uploads and bulk import alike — died at the point of
persistence with::

    ValueError: "ActivityCore" object has no field "id"

So these exercise the actual schema objects and a real session.
"""

import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import jasil.testing as jasil_testing
import pytest
from tests._helpers.db import create_sqlite_session

import core.exceptions as core_exceptions
import modules.activities.activity.audit_actions as activity_audit_actions
import modules.activities.activity.child_access_service as child_access_service
import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.crud as activity_crud
import modules.activities.activity.ingestion_service as ingestion_service
import modules.activities.activity.integration_service as integration_service
import modules.activities.activity.schema as activity_schema
import modules.activities.activity.service as activity_service
import modules.followers.models as followers_models
from modules.activities.activity.constants import ActivityVisibility

_USER_1 = uuid.UUID(int=1)


@pytest.fixture
def db():
    session = create_sqlite_session()
    yield session
    session.close()
    session.bind.dispose()


#: Privacy flags the enrichment step always sets before an activity reaches CRUD.
_PRIVACY_FLAGS = (
    "hide_start_time",
    "hide_location",
    "hide_map",
    "hide_hr",
    "hide_power",
    "hide_cadence",
    "hide_elevation",
    "hide_speed",
    "hide_pace",
    "hide_laps",
    "hide_workout_sets_steps",
    "hide_gear",
)


def _core(**overrides) -> activity_contracts.ActivityCore:
    """Build the ingestion contract exactly as a parser/provider adapter does.

    The ``hide_*`` flags and the elapsed/timer times are NOT NULL on the table;
    in production the ingestion pipeline's enrichment step fills the privacy
    flags from the owner's settings before persistence, so they are always
    present by the time CRUD sees the activity.
    """
    data = {
        "user_id": _USER_1,
        "name": "Garmin ride",
        "distance": 42000,
        "activity_type": 1,
        # Parsers emit naive UTC wall-clock strings; the contract normalises them.
        "start_time": "2026-07-28T09:00:00",
        "end_time": "2026-07-28T10:00:00",
        "timezone": "Europe/Lisbon",
        "total_elapsed_time": 3600.0,
        "total_timer_time": 3540.0,
        "visibility": 2,
        **{flag: False for flag in _PRIVACY_FLAGS},
    }
    data.update(overrides)
    return activity_contracts.ActivityCore(**data)


class TestCreateActivityReturnsTheReadModel:
    def test_returns_a_read_activity_with_the_generated_id(self, db):
        created = activity_crud.create_activity(
            _core(garminconnect_activity_id=23749427619),
            db,
            dedup_key="garmin:23749427619:1",
        )

        # The declared ``ActivityCore -> Activity`` signature is now honoured: a
        # freshly serialized read schema, not the caller's input handed back.
        assert isinstance(created, activity_schema.ActivityRead)
        assert created.id is not None
        assert created.created_at is not None
        assert created.garminconnect_activity_id == 23749427619

    def test_does_not_write_read_only_fields_back_onto_the_contract(self, db):
        """The regression guard for the Garmin import failure.

        ``id`` and ``map_thumbnail_path`` are server-owned and live only on the
        read model, so assigning them to an ``ActivityCore`` raises. Nothing may
        reintroduce that write-back.
        """
        activity = _core()

        activity_crud.create_activity(activity, db)

        assert not hasattr(activity, "id")
        assert not hasattr(activity, "map_thumbnail_path")

    def test_leaves_a_caller_supplied_created_at_intact(self, db):
        """A profile restore supplies ``created_at`` to preserve the original.

        It is on the shared base (unlike ``id``), so it must round-trip rather
        than be overwritten with the row's own timestamp.
        """
        activity = _core(created_at="2020-01-01T00:00:00")

        created = activity_crud.create_activity(activity, db)

        assert created.created_at.year == 2020
        assert activity.created_at.year == 2020


class TestDuplicateStartTime:
    def test_second_activity_with_the_same_start_is_hidden(self, db):
        first = activity_crud.create_activity(_core(), db)
        second = activity_crud.create_activity(_core(name="Same start"), db)

        assert first.is_hidden is False
        # The flag is what the caller forwards to the notification subscriber so
        # it raises the duplicate variant instead of "new activity".
        assert second.is_hidden is True

    def test_the_flag_lands_on_the_row_not_the_input(self, db):
        activity_crud.create_activity(_core(), db)
        duplicate = _core(name="Same start")

        created = activity_crud.create_activity(duplicate, db)

        assert created.is_hidden is True
        # The write contract is not mutated on the way through.
        assert duplicate.is_hidden is False

    def test_a_third_activity_with_the_same_start_is_still_imported(self, db):
        """Duplicates are stored hidden, so the lookup sees several matching rows.

        ``scalar_one_or_none`` raised ``MultipleResultsFound`` on the third import,
        failing it with a 500 instead of storing another hidden duplicate.
        """
        activity_crud.create_activity(_core(), db)
        activity_crud.create_activity(_core(name="Second"), db)

        third = activity_crud.create_activity(_core(name="Third"), db)

        assert third.is_hidden is True
        assert third.id is not None


class TestFileIdentity:
    def test_repeated_file_fills_a_missing_original_but_does_not_replace_one(
        self, db, tmp_path, _publish_local_platform
    ):
        from unittest.mock import MagicMock

        import core.hashing as hashing
        import modules.activities.activity_file_storage.integration_service as files
        import modules.activities.activity_ingestion.contracts as sources
        import modules.activities.activity_ingestion.pipeline_service as pipeline

        storage = _publish_local_platform.storage
        raw = b"<gpx/>"
        ride = _core()
        key = f"file:{hashing.sha256_hex(raw)}:{int(ride.start_time.timestamp())}"
        stored = activity_crud.create_activity(ride, db, dedup_key=key)
        db.commit()

        def upload():
            path = tmp_path / "ride.gpx"
            path.write_bytes(raw)
            source = sources.UploadSource()
            with (
                patch.object(pipeline.users_integration, "get_user", return_value=MagicMock(units="metric")),
                patch.object(pipeline.users_privacy_settings_integration, "get_privacy_settings"),
                patch.object(pipeline.activity_ingestion_enrichment_service, "enrich_parsed_activity"),
                patch.object(
                    pipeline,
                    "parse_file",
                    return_value=activity_contracts.ParsedFile(activities=[activity_contracts.ParsedActivity(ride)]),
                ),
            ):
                pipeline.store_activities_from_file(
                    _USER_1, str(path), ".gpx", path.name, db, source=source, storage=storage
                )
            assert source.receipt.duplicate_count == 1

        upload()
        assert files.get_activity_file(stored.id, storage)[1] == raw
        files.store_activity_file(stored.id, ".gpx", b"kept", storage)
        upload()
        assert files.get_activity_file(stored.id, storage)[1] == b"kept"

    def test_export_identifies_an_absent_original_and_a_restore_keeps_its_file_identity(self, db):
        from dataclasses import replace

        from tests.activities.activity_profile_transfer import test_export_service, test_import_service

        import modules.activities.activity_profile_transfer.export_service as profile_export
        import modules.activities.activity_profile_transfer.import_service as profile_import

        digest = "b" * 64
        activity = _core()
        key = f"file:{digest}:{int(activity.start_time.timestamp())}"
        stored = activity_crud.create_activity(activity, db, dedup_key=key)
        activity_crud.create_activity(_core(name="manual"), db)
        ctx, archive = test_export_service._ctx(db=db)
        ctx = replace(ctx, user_id=_USER_1)
        ctx.storage.get.return_value = None
        ctx.storage.list_keys.return_value = []
        activity_patch, global_patch = test_export_service._no_contributors()
        with activity_patch, global_patch:
            after_commit = profile_export.export_profile(ctx)
            db.commit()
            assert after_commit is not None
            after_commit()
            assert ctx.warnings == [{"entry": f"activity_files/{stored.id}.*", "reason": "missing"}]
            restored = replace(test_import_service._ctx(archive.entries), db=db, user_id=uuid.UUID(int=2))
            profile_import.restore_profile(restored)
        assert (
            activity_crud.get_activity_by_dedup_key(key, restored.user_id, db).id
            == restored.ids["activities"][stored.id]
        )

    @pytest.mark.parametrize("file_first", [False, True])
    def test_strava_manifest_identity_survives_byte_changes_without_linking_the_provider(self, db, file_first):
        info = {"imported": True, "import_source": "Strava bulk import", "strava_activity_id": 854}
        with patch.object(ingestion_service.activity_event_publishers, "publish_activity_created") as publish:

            def ingest(hash_char):
                return ingestion_service.store_parsed_activity(
                    activity_contracts.ParsedActivity(
                        _core(import_info=info),
                        source=activity_contracts.ImportSource(kind="bulk_import", content_hash=hash_char * 64),
                    ),
                    db,
                )

            if file_first:
                raw = _core(import_info={"note": "preserved"})
                key = f"file:{'a' * 64}:{int(raw.start_time.timestamp())}"
                activity_crud.create_activity(raw, db, dedup_key=key)
            first = ingest("a")
            second = ingest("b")
            assert second.id == first.id
            assert second.strava_activity_id is None
            if file_first:
                assert second.import_info == {"note": "preserved", "strava_activity_id": "854"}
                publish.assert_not_called()
            else:
                publish.assert_called_once()


class TestLegacyVisibility:
    @pytest.mark.parametrize("restore", [False, True], ids=["ingestion", "profile-restore"])
    def test_new_activities_with_followers_visibility_are_private(self, db, restore):
        activity = _core(visibility="followers", hide_map=True)
        with patch.object(ingestion_service.activity_event_publishers, "publish_activity_created"):
            if restore:
                created = integration_service.restore_activity(activity, db)
            else:
                created = ingestion_service.store_parsed_activity(activity_contracts.ParsedActivity(activity), db)

        assert created.visibility is ActivityVisibility.PRIVATE
        assert created.hide_map is True
        assert activity.visibility is ActivityVisibility.FOLLOWERS

    def test_an_accepted_historical_follow_cannot_grant_parent_or_child_access(self, db):
        viewer = uuid.UUID(int=2)
        activity = activity_crud.create_activity(_core(visibility=1), db)
        db.add(followers_models.Follower(follower_id=viewer, followee_id=_USER_1, status="accepted"))
        db.flush()

        with patch.object(
            child_access_service.users_integration, "list_public_profiles", return_value={_USER_1: object()}
        ):
            assert activity_service.get_activity(activity.id, _USER_1, db).visibility is ActivityVisibility.FOLLOWERS
            assert child_access_service.resolve_readable_parent(activity.id, _USER_1, db) is not None
            assert child_access_service.resolve_readable_parent(activity.id, viewer, db) is None
            with pytest.raises(core_exceptions.NotFoundError):
                activity_service.get_activity(activity.id, viewer, db)

    def test_an_edit_upgrades_followers_to_private_and_audits_the_actual_change(self, db):
        activity = activity_crud.create_activity(_core(visibility=1), db)
        edit = activity_schema.ActivityEdit(visibility="followers", name="Evening ride")
        with (
            jasil_testing.capture_audit() as audit,
            patch.object(activity_service.activity_event_publishers, "publish_activity_updated") as publish,
        ):
            updated = activity_service.edit_activity(activity.id, _USER_1, edit, db, if_match='"1"')

        assert updated.visibility is ActivityVisibility.PRIVATE
        assert updated.name == "Evening ride"
        assert edit.visibility is ActivityVisibility.FOLLOWERS
        assert publish.call_args.kwargs["changed_fields"] == ["name", "visibility"]
        entry = audit.assert_audited(activity_audit_actions.VISIBILITY_UPDATE.id)
        assert entry.details == {"changed_fields": ["visibility"]}


class TestLocationLookupSchedule:
    """The backfill's candidate query, which only a real database can evaluate."""

    _NOW = datetime(2026, 10, 15, 12, 0, tzinfo=UTC)

    def _ids(self, db, **kwargs):
        return [ref.id for ref in activity_crud.get_activities_missing_location(db, due_at=self._NOW, **kwargs)]

    def test_lists_unresolved_activities_never_deferred(self, db):
        created = activity_crud.create_activity(_core(), db)

        assert self._ids(db) == [created.id]

    def test_an_activity_with_a_location_is_not_a_candidate(self, db):
        created = activity_crud.create_activity(_core(), db)
        activity_crud.update_activity_location(created.id, "Lisbon", None, "Portugal", db)

        assert self._ids(db) == []

    def test_a_deferred_activity_is_skipped_until_it_is_due(self, db):
        later = activity_crud.create_activity(_core(), db)
        earlier = activity_crud.create_activity(_core(start_time="2026-07-29T09:00:00"), db)
        activity_crud.defer_location_lookups([later.id], self._NOW + timedelta(hours=1), db)
        activity_crud.defer_location_lookups([earlier.id], self._NOW - timedelta(hours=1), db)

        assert self._ids(db) == [earlier.id]

    def test_pages_after_the_given_id(self, db):
        first, second = sorted(
            (
                activity_crud.create_activity(_core(), db),
                activity_crud.create_activity(_core(start_time="2026-07-29T09:00:00"), db),
            ),
            key=lambda activity: activity.id,
        )

        assert self._ids(db, after_id=first.id) == [second.id]
        assert self._ids(db) == [first.id, second.id]


class TestThumbnailAttemptSchedule:
    """The thumbnail backfill's candidate query, which only a real database can evaluate."""

    _NOW = datetime(2026, 10, 15, 12, 0, tzinfo=UTC)

    def _ids(self, db):
        return [ref.id for ref in activity_crud.get_activities_without_thumbnail(db, due_at=self._NOW)]

    def test_an_activity_with_no_thumbnail_is_a_candidate(self, db):
        created = activity_crud.create_activity(_core(), db)

        assert self._ids(db) == [created.id]

    def test_a_deferred_activity_is_skipped_until_it_is_due(self, db):
        later = activity_crud.create_activity(_core(), db)
        earlier = activity_crud.create_activity(_core(start_time="2026-07-29T09:00:00"), db)
        activity_crud.defer_thumbnail_attempts([later.id], self._NOW + timedelta(hours=1), db)
        activity_crud.defer_thumbnail_attempts([earlier.id], self._NOW - timedelta(hours=1), db)

        assert self._ids(db) == [earlier.id]

    def test_an_activity_with_a_thumbnail_is_not_a_candidate(self, db):
        created = activity_crud.create_activity(_core(), db)
        activity_crud.set_activity_thumbnail_key(created.id, f"{created.id}.webp", db)

        assert self._ids(db) == []

    def test_clearing_every_key_also_clears_the_deferral(self, db):
        """Regenerating after a tile-server change must retry what failed under the old one."""
        created = activity_crud.create_activity(_core(), db)
        activity_crud.defer_thumbnail_attempts([created.id], self._NOW + timedelta(days=1), db)

        activity_crud.clear_all_activity_thumbnail_keys(db)

        assert self._ids(db) == [created.id]
