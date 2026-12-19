"""Profile export and import for geotagged footprint photos.

Exports the user's ``footprint_photos`` metadata rows into ``data/footprint_photos.json`` and
their photo and thumbnail blobs into ``footprint_photos/{photo_id}{ext}`` and
``footprint_photos/{photo_id}_thumb{ext}``. On import, re-maps ``activity_id`` through the
restored activities id map, generates fresh storage keys under the importing user, stages the
database rows inside the profile import transaction, and writes validated image bytes after commit.
"""

import math
import re
import uuid
from dataclasses import dataclass
from datetime import datetime
from pathlib import PurePosixPath

import jasil.providers as platform_providers

import core.exceptions as core_exceptions
import core.file_uploads as core_file_uploads
import core.logger as core_logger
import core.timezone as core_timezone
import modules.activities.activity.footprint_photo_constants as footprint_photo_constants
import modules.activities.activity.footprint_photo_crud as footprint_photo_crud
import modules.users.users_profile.contracts as users_profile_contracts

logger = core_logger.get_logger(__name__)

_AREA = footprint_photo_constants.PHOTO_STORAGE_AREA
_ARCHIVE_KEY = footprint_photo_constants.PROFILE_ARCHIVE_KEY
_ARCHIVE_PATH = footprint_photo_constants.PROFILE_ARCHIVE_PATH
_ARCHIVE_FOLDER = footprint_photo_constants.PROFILE_ARCHIVE_FOLDER
_FILES_COUNT_KEY = footprint_photo_constants.PROFILE_ARCHIVE_FILES_COUNT_KEY
_HASH_PATTERN = re.compile(r"^[0-9a-f]{64}$")


@dataclass(frozen=True, slots=True)
class _RestoredPhotoSpec:
    """Mapping from an archived photo id to the newly staged storage keys."""

    old_id: uuid.UUID
    ext: str
    photo_key: str
    thumb_key: str
    existing: bool = False


def _normalized_extension(path_value: object) -> str | None:
    """Return a supported lowercase image extension (``.jpg`` for ``.jpeg``), or ``None``."""
    if not isinstance(path_value, str) or not path_value:
        return None
    suffix = PurePosixPath(PurePosixPath(path_value.replace("\\", "/")).name).suffix.lower()
    if suffix not in core_file_uploads.IMAGE_CONTENT_TYPES:
        return None
    return ".jpg" if suffix == ".jpeg" else suffix


def _finite_coordinate(value: object, *, low: float, high: float) -> float | None:
    """Validate one WGS-84 coordinate value."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    num = float(value)
    if not math.isfinite(num) or num < low or num > high:
        return None
    return num


def _positive_int(value: object) -> int | None:
    """Return a positive int dimension, or ``None`` when absent or invalid."""
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


def _parse_taken_at(value: object) -> datetime | None:
    """Parse an archived capture instant as aware UTC datetime, or ``None``."""
    if not isinstance(value, str | datetime):
        return None
    try:
        return core_timezone.to_utc_aware(value)
    except ValueError:
        return None


def _parse_taken_local(value: object) -> datetime | None:
    """Parse an archived camera wall-clock timestamp as naive datetime, or ``None``."""
    if isinstance(value, datetime):
        return value.replace(tzinfo=None)
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value).replace(tzinfo=None)
    except ValueError:
        return None


def _archive_blob_name(photo_id: uuid.UUID, ext: str, *, thumb: bool) -> str:
    """Return the archive entry path for a footprint photo or its thumbnail."""
    suffix = "_thumb" if thumb else ""
    return f"{_ARCHIVE_FOLDER}{photo_id}{suffix}{ext}"


def export_profile(ctx: users_profile_contracts.ProfileExportContext) -> users_profile_contracts.ExportFiles | None:
    """Write the user's footprint photo metadata into the archive and defer blob reads.

    Args:
        ctx: The export context.

    Returns:
        A post-commit callable that copies stored photo and thumbnail bytes into the archive,
        or ``None`` when the user has no footprint photos.
    """
    ctx.counts[_ARCHIVE_KEY] = 0
    ctx.counts[_FILES_COUNT_KEY] = 0
    records = footprint_photo_crud.list_archive_records(ctx.user_id, ctx.db)
    ctx.archive.write_json(_ARCHIVE_PATH, records)
    if not records:
        return None

    blob_specs: list[tuple[uuid.UUID, str, str, str]] = []
    for record in records:
        ext = _normalized_extension(record.photo_path)
        if ext is None:
            logger.warning(
                "Skipping footprint photo blobs with unsupported extension during export",
                extra=core_logger.context(photo_id=record.id),
            )
            for thumb in (False, True):
                ctx.warnings.append(
                    {"entry": _archive_blob_name(record.id, ".*", thumb=thumb), "reason": "unsupported_extension"}
                )
            continue
        blob_specs.append((record.id, ext, record.photo_path, record.thumb_path))

    if not blob_specs:
        return None

    def write_files() -> None:
        """Write every footprint photo and thumbnail blob from storage into the archive."""
        for photo_id, ext, photo_key, thumb_key in blob_specs:
            ctx.check_timeout()
            for key, is_thumb in ((photo_key, False), (thumb_key, True)):
                entry = _archive_blob_name(photo_id, ext, thumb=is_thumb)
                try:
                    data = ctx.storage.get(_AREA, key)
                except (OSError, platform_providers.StorageBackendUnavailableError) as err:
                    logger.warning(
                        "Failed to read footprint photo blob during export",
                        exc_info=err,
                        extra=core_logger.context(photo_id=photo_id, thumb=is_thumb),
                    )
                    ctx.warnings.append({"entry": entry, "reason": "read_failed"})
                    continue
                if data is None:
                    ctx.warnings.append({"entry": entry, "reason": "missing"})
                    continue
                ctx.archive.write_bytes(entry, data)
                ctx.counts[_FILES_COUNT_KEY] += 1

    return write_files


def _validate_image_from_archive(
    ctx: users_profile_contracts.ProfileImportContext,
    archive_name: str,
    target_filename: str,
    max_bytes: int,
) -> bytes | None:
    """Read and validate one image entry from the archive, returning ``None`` on invalid bytes."""
    file_bytes = ctx.archive.read_bytes(archive_name, max_bytes=max_bytes)
    try:
        core_file_uploads.validate_bytes_sync(
            file_bytes,
            kind=core_file_uploads.UploadKind.IMAGE,
            filename=target_filename,
        )
    except core_exceptions.DomainError as err:
        logger.warning(
            "Profile import dropped an invalid footprint photo image",
            extra=core_logger.context(file_name=target_filename, detail=err.detail),
        )
        return None
    return file_bytes


def restore_profile(
    ctx: users_profile_contracts.ProfileImportContext,
    *,
    activities_archive_key: str = "activities",
) -> users_profile_contracts.RestoreFiles | None:
    """Stage archived footprint photo records and defer image restoration until after commit.

    Archives exported before footprint photos were included lack ``data/footprint_photos.json``;
    those restore zero photos cleanly without error.

    Args:
        ctx: The import context; restored activity ids are read from ``ctx.ids``.
        activities_archive_key: Key under ``ctx.ids`` holding the restored activity id mapping.

    Returns:
        A post-commit callable that writes the restored image blobs into storage, or ``None``
        when no footprint photo records were staged.
    """
    ctx.counts[_ARCHIVE_KEY] = 0
    ctx.counts[_FILES_COUNT_KEY] = 0
    records = ctx.archive.load_json(_ARCHIVE_PATH, check_memory=False)
    if not records:
        return None

    activities_id_mapping = ctx.ids.get(activities_archive_key, {})
    staged: list[_RestoredPhotoSpec] = []
    seen_hashes: set[str] = set()

    for record in records:
        if not isinstance(record, dict):
            continue
        old_id = users_profile_contracts.archived_id(record.get("id"))
        if old_id is None:
            continue
        latitude = _finite_coordinate(record.get("latitude"), low=-90.0, high=90.0)
        longitude = _finite_coordinate(record.get("longitude"), low=-180.0, high=180.0)
        if latitude is None or longitude is None or (latitude == 0.0 and longitude == 0.0):
            continue
        source_hash = record.get("source_hash")
        if not isinstance(source_hash, str) or not _HASH_PATTERN.fullmatch(source_hash):
            continue
        if source_hash in seen_hashes:
            continue
        ext = _normalized_extension(record.get("photo_path"))
        if ext is None:
            continue
        seen_hashes.add(source_hash)
        existing = footprint_photo_crud.get_by_source_hash(ctx.user_id, source_hash, ctx.db)
        if existing is not None:
            staged.append(_RestoredPhotoSpec(old_id, ext, existing.photo_path, existing.thumb_path, existing=True))
            continue

        archived_activity_id = users_profile_contracts.archived_id(record.get("activity_id"))
        new_activity_id = activities_id_mapping.get(archived_activity_id) if archived_activity_id else None

        stem = uuid.uuid4().hex
        photo_key = f"{ctx.user_id}/{stem}{ext}"
        thumb_key = f"{ctx.user_id}/{stem}_thumb{ext}"

        try:
            footprint_photo_crud.create(
                ctx.db,
                user_id=ctx.user_id,
                activity_id=new_activity_id,
                latitude=latitude,
                longitude=longitude,
                taken_at=_parse_taken_at(record.get("taken_at")),
                taken_local=_parse_taken_local(record.get("taken_local")),
                photo_path=photo_key,
                thumb_path=thumb_key,
                source_hash=source_hash,
                width=_positive_int(record.get("width")),
                height=_positive_int(record.get("height")),
            )
        except core_exceptions.ConflictError:
            continue

        staged.append(_RestoredPhotoSpec(old_id=old_id, ext=ext, photo_key=photo_key, thumb_key=thumb_key))
        ctx.counts[_ARCHIVE_KEY] += 1

    if not staged:
        return None

    def restore_files() -> None:
        """Write archived footprint photo and thumbnail blobs into storage."""
        ctx.check_memory("footprint photos import")
        image_limit = core_file_uploads.file_validator.config.limits.max_image_size
        names_by_normalized = {name.replace("\\", "/"): name for name in ctx.archive.names}

        for spec in staged:
            ctx.check_timeout()
            content_type = core_file_uploads.IMAGE_CONTENT_TYPES[spec.ext]
            photo_member = names_by_normalized.get(_archive_blob_name(spec.old_id, spec.ext, thumb=False))
            thumb_member = names_by_normalized.get(_archive_blob_name(spec.old_id, spec.ext, thumb=True))

            photo_bytes: bytes | None = None
            if photo_member is not None and not (spec.existing and ctx.storage.exists(_AREA, spec.photo_key)):
                photo_bytes = _validate_image_from_archive(ctx, photo_member, f"{spec.old_id}{spec.ext}", image_limit)
                if photo_bytes is not None:
                    ctx.storage.save(_AREA, spec.photo_key, photo_bytes, content_type)
                    ctx.counts[_FILES_COUNT_KEY] += 1

            if spec.existing and ctx.storage.exists(_AREA, spec.thumb_key):
                continue
            thumb_bytes: bytes | None = None
            if thumb_member is not None:
                thumb_bytes = _validate_image_from_archive(
                    ctx, thumb_member, f"{spec.old_id}_thumb{spec.ext}", image_limit
                )
            if thumb_bytes is None and photo_bytes is None and spec.existing:
                photo_bytes = ctx.storage.get(_AREA, spec.photo_key)
            if thumb_bytes is None and photo_bytes is not None:
                try:
                    thumb_bytes = core_file_uploads.strip_image_metadata(
                        photo_bytes, max_dimension=footprint_photo_constants.THUMB_MAX_DIMENSION
                    )
                except core_exceptions.DomainError as err:
                    logger.warning(
                        "Failed to rebuild missing footprint photo thumbnail during import",
                        extra=core_logger.context(photo_id=spec.old_id, detail=err.detail),
                    )
            if thumb_bytes is not None:
                ctx.storage.save(_AREA, spec.thumb_key, thumb_bytes, content_type)
                ctx.counts[_FILES_COUNT_KEY] += 1

    return restore_files
