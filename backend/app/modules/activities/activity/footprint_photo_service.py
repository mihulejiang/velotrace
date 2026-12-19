"""Import, list, serve and delete geotagged footprint photos.

Only photos taken during a ride are imported: the client reads each photo's
position and capture time from its EXIF, keeps the ones inside one of the user's
ride windows (see :func:`list_ride_windows`), resizes them and uploads them in
batches with that metadata alongside. Here the same rules are enforced again —
a position, a capture time, a ride in progress at that moment, not a copy of a
photo already imported — before the photo is stripped of any metadata left and
stored with a map thumbnail, linked to that ride.
"""

import json
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import PurePosixPath

import jasil.providers as platform_providers
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.orm import Session

import core.blob_sweep as core_blob_sweep
import core.exceptions as core_exceptions
import core.file_uploads as core_file_uploads
import core.logger as core_logger
import modules.activities.activity.footprint_photo_constants as footprint_photo_constants
import modules.activities.activity.footprint_photo_crud as footprint_photo_crud
import modules.activities.activity.footprint_photo_schema as footprint_photo_schema
import modules.activities.activity.footprint_photo_signing as footprint_photo_signing

logger = core_logger.get_logger(__name__)

_AREA = footprint_photo_constants.PHOTO_STORAGE_AREA
_META_LIST = TypeAdapter(list[footprint_photo_schema.FootprintPhotoMeta])


@dataclass(frozen=True, slots=True)
class PhotoUpload:
    """One file of an import batch: its name and a reader for its validated bytes."""

    filename: str | None
    read: Callable[[], bytes]


def parse_metadata(raw: str, file_count: int) -> list[footprint_photo_schema.FootprintPhotoMeta]:
    """Parse the JSON metadata array that accompanies an import batch.

    Raises:
        InvalidInputError: When it is not a valid array with one entry per file.
    """
    try:
        metas = _META_LIST.validate_python(json.loads(raw))
    except (ValueError, ValidationError) as err:
        raise core_exceptions.InvalidInputError("Photo metadata is not valid") from err
    if len(metas) != file_count:
        raise core_exceptions.InvalidInputError("Photo metadata must have one entry per file")
    return metas


def _extension(filename: str | None) -> str:
    suffix = PurePosixPath(PurePosixPath(filename or "").name).suffix.lower()
    if suffix not in core_file_uploads.IMAGE_CONTENT_TYPES:
        raise core_exceptions.UnsupportedMediaTypeError("Unsupported photo file type")
    return ".jpg" if suffix == ".jpeg" else suffix


def _failure_reason(err: core_exceptions.DomainError) -> str:
    if isinstance(err, core_exceptions.UnsupportedMediaTypeError):
        return "unsupported"
    if isinstance(err, core_exceptions.PayloadTooLargeError):
        return "too_large"
    return "invalid_image"


def _delete_quietly(storage: platform_providers.StorageProvider, *keys: str) -> None:
    for key in keys:
        try:
            storage.delete(_AREA, key)
        except platform_providers.StorageBackendUnavailableError as err:
            logger.warning("Failed to clean up a footprint photo blob", exc_info=err)


def import_photos(
    user_id: uuid.UUID,
    uploads: Sequence[PhotoUpload],
    metas: Sequence[footprint_photo_schema.FootprintPhotoMeta],
    storage: platform_providers.StorageProvider,
    db: Session,
) -> footprint_photo_schema.FootprintPhotoImportResult:
    """Store a batch of geotagged photos taken during the user's rides.

    Each photo is independent: one that is rejected (no position, no capture time,
    taken outside any ride, unreadable image) is reported and the rest are still
    stored. A photo already imported — the same original file, or a copy of it
    taken at the same second and spot (a phone's JPEG transcode of a HEIC) — is
    counted as a duplicate and not stored again.

    Raises:
        InvalidInputError: When the batch is empty or too large.
    """
    if not uploads:
        raise core_exceptions.InvalidInputError("No photos to import")
    if len(uploads) > footprint_photo_constants.MAX_PHOTOS_PER_REQUEST:
        raise core_exceptions.InvalidInputError(
            f"At most {footprint_photo_constants.MAX_PHOTOS_PER_REQUEST} photos per request"
        )

    result = footprint_photo_schema.FootprintPhotoImportResult()
    for index, (upload, meta) in enumerate(zip(uploads, metas, strict=True)):
        wall_clock = meta.wall_clock()
        if not meta.has_position():
            result.failed.append(footprint_photo_schema.FootprintPhotoFailure(index=index, reason="no_location"))
            continue
        if wall_clock is None:
            result.failed.append(footprint_photo_schema.FootprintPhotoFailure(index=index, reason="no_time"))
            continue
        if (
            footprint_photo_crud.get_by_source_hash(user_id, meta.source_hash, db) is not None
            or footprint_photo_crud.find_same_capture(user_id, wall_clock, meta.latitude, meta.longitude, db)
            is not None
        ):
            result.duplicates += 1
            continue
        match = footprint_photo_crud.find_covering_activity(user_id, meta.instant(), wall_clock, db)
        if match is None:
            result.failed.append(footprint_photo_schema.FootprintPhotoFailure(index=index, reason="outside_ride"))
            continue
        try:
            extension = _extension(upload.filename)
            data = upload.read()
            photo = core_file_uploads.strip_image_metadata(
                data, max_dimension=footprint_photo_constants.PHOTO_MAX_DIMENSION
            )
            thumb = core_file_uploads.strip_image_metadata(
                data, max_dimension=footprint_photo_constants.THUMB_MAX_DIMENSION
            )
        except core_exceptions.DomainError as err:
            result.failed.append(footprint_photo_schema.FootprintPhotoFailure(index=index, reason=_failure_reason(err)))
            continue

        stem = uuid.uuid4().hex
        photo_key = f"{user_id}/{stem}{extension}"
        thumb_key = f"{user_id}/{stem}_thumb{extension}"
        content_type = core_file_uploads.IMAGE_CONTENT_TYPES[extension]
        # Reads above hold a pooled connection until the transaction ends; storage writes can be slow.
        db.commit()
        storage.save(_AREA, photo_key, photo, content_type)
        storage.save(_AREA, thumb_key, thumb, content_type)

        width, height = core_file_uploads.image_dimensions(photo)
        fields = dict(
            user_id=user_id,
            activity_id=match[0],
            latitude=meta.latitude,
            longitude=meta.longitude,
            taken_at=match[1],
            taken_local=wall_clock,
            photo_path=photo_key,
            thumb_path=thumb_key,
            source_hash=meta.source_hash,
            width=width,
            height=height,
        )
        try:
            footprint_photo_crud.create(db, **fields)
            db.commit()
        except core_exceptions.ConflictError:
            # The same original was imported concurrently: the other request stored it.
            db.rollback()
            _delete_quietly(storage, photo_key, thumb_key)
            result.duplicates += 1
            continue
        except Exception:
            db.rollback()
            _delete_quietly(storage, photo_key, thumb_key)
            raise
        result.imported += 1

    logger.info(
        "Imported footprint photos",
        extra=core_logger.context(
            user_id=user_id, imported=result.imported, duplicates=result.duplicates, failed=len(result.failed)
        ),
    )
    return result


def list_ride_windows(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
) -> footprint_photo_schema.RideWindowList:
    """When the user's rides ran, so the client uploads only photos taken during one."""
    rows = footprint_photo_crud.list_ride_windows(user_id, db, start_date=start_date, end_date=end_date)
    return footprint_photo_schema.RideWindowList(
        windows=[
            footprint_photo_schema.RideWindow(
                start_time=row.start_time,
                end_time=row.end_time,
                start_local=row.start_local,
                end_local=row.end_local,
            )
            for row in rows
        ]
    )


def _to_read(row: footprint_photo_crud.PhotoRow) -> footprint_photo_schema.FootprintPhotoRead:
    return footprint_photo_schema.FootprintPhotoRead(
        id=row.id,
        latitude=row.latitude,
        longitude=row.longitude,
        taken_at=row.taken_at,
        taken_local=row.taken_local,
        activity_id=row.activity_id,
        activity_name=row.activity_name,
        url=footprint_photo_signing.photo_url(row.photo_path, row.id, thumb=False),
        thumb_url=footprint_photo_signing.photo_url(row.thumb_path, row.id, thumb=True),
        width=row.width,
        height=row.height,
    )


def list_photos(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    offset: int = 0,
) -> footprint_photo_schema.FootprintPhotoList:
    """List the user's photos for the heatmap, with signed URLs."""
    limit = footprint_photo_constants.MAX_LISTED_PHOTOS
    rows = footprint_photo_crud.list_for_user(
        user_id, db, start_date=start_date, end_date=end_date, offset=offset, limit=limit + 1
    )
    return footprint_photo_schema.FootprintPhotoList(
        photos=[_to_read(row) for row in rows[:limit]],
        truncated=len(rows) > limit,
        next_offset=offset + limit if len(rows) > limit else None,
    )


def read_photo_blob(
    photo_id: uuid.UUID,
    token: str,
    *,
    thumb: bool,
    storage: platform_providers.StorageProvider,
    db: Session,
) -> tuple[bytes, str]:
    """Read a photo or its thumbnail for the token-gated serve route.

    Raises:
        AccessConcealedError: When the token is invalid or forged.
        NotFoundError: When the photo or its blob does not exist.
    """
    if not footprint_photo_signing.verify_photo_token(photo_id, token):
        logger.warning(
            "Rejected a footprint photo request with an invalid signed token",
            extra=core_logger.context(photo_id=photo_id),
        )
        raise core_exceptions.AccessConcealedError("Photo not found")
    photo = footprint_photo_crud.get_by_id(photo_id, db)
    if photo is None:
        raise core_exceptions.NotFoundError("Photo not found")
    key = photo.thumb_path if thumb else photo.photo_path
    db.commit()
    data = storage.get(_AREA, key)
    if data is None:
        raise core_exceptions.NotFoundError("Photo not found")
    content_type = core_file_uploads.IMAGE_CONTENT_TYPES.get(
        PurePosixPath(key).suffix.lower(), "application/octet-stream"
    )
    return data, content_type


def get_photo(photo_id: uuid.UUID, user_id: uuid.UUID, db: Session) -> footprint_photo_schema.FootprintPhotoRead:
    """Return one of the user's photos.

    Raises:
        NotFoundError: When the photo is missing or not the user's.
    """
    row = footprint_photo_crud.get_row_owned(photo_id, user_id, db)
    if row is None:
        raise core_exceptions.NotFoundError("Photo not found")
    return _to_read(row)


def delete_photo(
    photo_id: uuid.UUID,
    user_id: uuid.UUID,
    storage: platform_providers.StorageProvider,
    db: Session,
) -> None:
    """Delete one of the user's photos and its blobs.

    Raises:
        NotFoundError: When the photo is missing or not the user's.
    """
    photo = footprint_photo_crud.get_owned(photo_id, user_id, db)
    if photo is None:
        raise core_exceptions.NotFoundError("Photo not found")
    keys = (photo.photo_path, photo.thumb_path)
    footprint_photo_crud.delete_owned(photo_id, user_id, db)
    db.commit()
    logger.info("Deleted a footprint photo", extra=core_logger.context(user_id=user_id, photo_id=photo_id))
    _delete_quietly(storage, *keys)


def delete_user_photos(user_id: uuid.UUID, storage: platform_providers.StorageProvider) -> None:
    """Delete every photo and thumbnail blob a user stored.

    Runs after the account deletion is committed (the rows go with the user), so an unavailable storage
    backend is logged rather than raised.

    Args:
        user_id: The user whose photo blobs to remove.
        storage: The platform storage provider.
    """
    try:
        storage.delete_prefix(_AREA, str(user_id))
    except platform_providers.StorageBackendUnavailableError as err:
        logger.warning(
            "Could not delete a user's footprint photos", exc_info=err, extra=core_logger.context(user_id=user_id)
        )


def sweep_unreferenced_photos(storage: platform_providers.StorageProvider) -> int:
    """Delete photo and thumbnail blobs no row names.

    The reconciliation net of the photo area: an import stores the blobs before it commits the row, so a crash in
    between, or a failed best-effort delete, leaves a blob nothing names. Blobs younger than an hour are kept, so an
    import in progress is not swept.

    Args:
        storage: The platform storage provider.

    Returns:
        The number of blobs deleted.
    """
    removed = core_blob_sweep.sweep_unreferenced_blobs(storage, _AREA, footprint_photo_crud.referenced_keys)
    if removed:
        logger.info("Removed footprint photo blobs no row names", extra=core_logger.context(removed=removed))
    return removed
