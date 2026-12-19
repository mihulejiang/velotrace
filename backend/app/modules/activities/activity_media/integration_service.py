"""Public record and blob operations for activity media."""

import re
import uuid
from collections.abc import Iterable, Iterator
from typing import Any

import jasil.providers as platform_providers
import jasil.runtime as platform_runtime
from sqlalchemy.orm import Session

import core.logger as core_logger
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.schema as activity_schema
import modules.activities.activity_media.constants as activity_media_constants
import modules.activities.activity_media.contracts as activity_media_contracts
import modules.activities.activity_media.crud as activity_media_crud
import modules.activities.activity_media.schema as activity_media_schema
import modules.activities.activity_media.service as activity_media_service
import modules.activities.contributors as activities_contributors
import modules.users.users_profile.contracts as users_profile_contracts

logger = core_logger.get_logger(__name__)

_HASH_PATTERN = re.compile(activity_media_contracts.CONTENT_HASH_PATTERN)


def _list_media_for_activities(
    activity_ids: list[uuid.UUID],
    db: Session,
) -> list[activity_media_contracts.ActivityMediaRecord]:
    """Return media records for activity IDs already scoped by the caller.

    Args:
        activity_ids: IDs of the activities to read.
        db: Database session.

    Returns:
        Media records for activity IDs already scoped by the caller.
    """
    return activity_media_crud.get_activities_media(activity_ids, db)


def _restore_media_records(
    media: list[activity_media_contracts.ActivityMediaCreate],
    activity_id: uuid.UUID,
    db: Session,
) -> None:
    """Restore media records for one activity.

    Args:
        media: Media records to restore.
        activity_id: ID of the parent activity.
        db: Database session.
    """
    activity_media_crud.create_activity_medias(media, activity_id, db)


def _restore_profile_records(
    records: list[dict[str, Any]],
    original_activity_id: uuid.UUID,
    new_activity: activity_schema.ActivityRead,
    db: Session,
) -> int:
    """Validate and restore profile media records for one activity.

    Args:
        records: Profile records to restore.
        original_activity_id: The activity id the records were exported under.
        new_activity: The activity the records are restored onto.
        db: Database session.

    Returns:
        The number of records restored.
    """
    return restore_media_records(records, original_activity_id, new_activity.id, db, existing=False)


def restore_media_records(
    records: list[dict[str, Any]],
    original_activity_id: uuid.UUID,
    activity_id: uuid.UUID,
    db: Session,
    *,
    existing: bool,
) -> int:
    """Stage archived images for the mapped activity, keeping existing paths and hashes."""
    records_for_activity = [
        row for row in records if users_profile_contracts.archived_id(row.get("activity_id")) == original_activity_id
    ]
    if not records_for_activity:
        return 0
    stored = activity_media_crud.get_media_for_activity(activity_id, db, num_records=None) if existing else []
    seen_paths = {row.media_path for row in stored}
    seen_hashes = {row.content_hash for row in stored if row.content_hash}
    media: list[activity_media_contracts.ActivityMediaCreate] = []
    for data in records_for_activity:
        old_key = data.get("media_path")
        if not old_key:
            continue
        media_path = activity_media_service.rekey_media_path(str(old_key), original_activity_id, activity_id)
        if media_path is None:
            logger.warning(
                "Skipping activity media with invalid key",
                extra=core_logger.context(media_path=old_key),
            )
            continue
        if media_path in seen_paths:
            continue
        seen_paths.add(media_path)
        content_hash = data.get("content_hash")
        if content_hash is not None and not (isinstance(content_hash, str) and _HASH_PATTERN.fullmatch(content_hash)):
            logger.warning(
                "Restoring activity media without its invalid content hash",
                extra=core_logger.context(media_path=old_key),
            )
            content_hash = None
        if content_hash is not None:
            if content_hash in seen_hashes:
                logger.warning(
                    "Skipping activity media with a duplicate content hash",
                    extra=core_logger.context(media_path=old_key),
                )
                continue
            seen_hashes.add(content_hash)
        media.append(
            activity_media_contracts.ActivityMediaCreate(
                media_path=media_path,
                media_type=data.get("media_type", activity_constants.MediaType.PHOTO),
                content_hash=content_hash,
            )
        )

    if media:
        _restore_media_records(media, activity_id, db)
    return len(media)


def profile_contributor() -> activities_contributors.ProfileActivityContributor:
    """Return the activity-media profile contribution.

    Returns:
        The contributor.
    """
    return activities_contributors.ProfileActivityContributor(
        key="media",
        archive_path="data/activity_media.json",
        count_key="activity_media",
        split=False,
        export=_list_media_for_activities,
        restore=_restore_profile_records,
    )


def media_for_activities(
    activity_ids: list[uuid.UUID],
    db: Session,
) -> dict[uuid.UUID, list[activity_media_schema.ActivityMediaRead]]:
    """Return the media of several activities, as the per-activity endpoint returns it.

    Args:
        activity_ids: IDs of the activities to read, already scoped to the requester.
        db: Database session.

    Returns:
        The signed read models keyed by activity ID; an activity without media has no entry.
    """
    return activity_media_service.list_media_for_activities(activity_ids, db)


def attach_media_bytes(
    activity_id: uuid.UUID,
    original_filename: str | None,
    data: bytes,
    db: Session,
) -> activity_media_contracts.ActivityMediaRecord:
    """Attach already-validated image bytes to an activity.

    A server-side import calls this with no request to carry the provider, so
    this surface function is the point that resolves it.

    Args:
        activity_id: ID of the activity.
        original_filename: The client's original filename, or None.
        data: The parsed component payload.
        db: Database session.

    Returns:
        The stored media record.
    """
    storage = platform_runtime.get_active_platform().storage
    return activity_media_service.store_activity_media_bytes(activity_id, original_filename, data, storage, db)


def exported_media_paths(records: Iterable[object]) -> Iterator[tuple[uuid.UUID, str]]:
    """Yield the activity and blob key for each archived media record.

    Args:
        records: Activity component records written into a profile archive.

    Yields:
        Pairs used to reconcile archived metadata with the stored media.
    """
    for record in records:
        if isinstance(record, activity_media_contracts.ActivityMediaRecord):
            yield record.activity_id, record.media_path


def list_media_blobs(
    activity_id: uuid.UUID,
    storage: platform_providers.StorageProvider,
    *,
    failures: dict[str, str] | None = None,
) -> list[tuple[str, bytes]]:
    """Return every readable media blob attached to an activity.

    Args:
        activity_id: ID of the activity.
        storage: The blob-storage provider.
        failures: Receives skipped keys and their reason codes when requested.

    Returns:
        Every readable media blob attached to an activity.
    """
    return activity_media_service.list_media_blobs(activity_id, storage, failures=failures)


def media_blob_exists(key: str, storage: platform_providers.StorageProvider) -> bool:
    """Check a restored media key before repairing a missing image."""
    return storage.exists(activity_media_constants.MEDIA_STORAGE_AREA, key)


def store_media_blob(
    activity_id: uuid.UUID,
    suffix: str,
    extension: str,
    data: bytes,
    storage: platform_providers.StorageProvider,
) -> str:
    """Restore one exported media blob and return its storage key.

    Args:
        activity_id: ID of the activity.
        suffix: Storage-key suffix of the blob.
        extension: File extension of the blob, including the dot.
        data: The parsed component payload.
        storage: The blob-storage provider.

    Returns:
        The storage key the blob was stored under.
    """
    return activity_media_service.store_media_blob(activity_id, suffix, extension, data, storage)
