"""Application-layer service for downloading an activity's source file or generated GPX."""

import re
import uuid
from dataclasses import dataclass
from pathlib import PurePosixPath
from urllib.parse import quote

import jasil.providers as platform_providers
from sqlalchemy.orm import Session

import core.exceptions as core_exceptions
import core.logger as core_logger
import modules.activities.activity.integration_service as activity_integration
import modules.activities.activity.schema as activity_schema
import modules.activities.activity_file_storage.files as activity_file_storage_files
import modules.activities.activity_file_storage.gpx_export as gpx_export
import modules.activities.activity_streams.integration_service as activity_streams_integration

logger = core_logger.get_logger(__name__)

_MEDIA_TYPES: dict[str, str] = {
    ".gpx": "application/gpx+xml",
    ".fit": "application/vnd.ant.fit",
    ".tcx": "application/vnd.garmin.tcx+xml",
}
_UNSAFE_FILENAME_CHARS = re.compile(r'[\x00-\x1f\x7f\\/:*?"<>|]+')
_ASCII_SLUG_UNSAFE = re.compile(r"[^A-Za-z0-9._-]+")
_MAX_STEM_LENGTH = 80


@dataclass(frozen=True, slots=True)
class ActivityFileDownload:
    """Binary payload and HTTP headers for an activity file download."""

    data: bytes
    media_type: str
    content_disposition: str


def _safe_filenames(activity: activity_schema.ActivityRead, extension: str) -> tuple[str, str]:
    """Return ``(ascii_filename, utf8_filename)`` safe for ``Content-Disposition``."""
    date_prefix = activity.start_time.strftime("%Y-%m-%d") if activity.start_time is not None else ""
    cleaned_name = _UNSAFE_FILENAME_CHARS.sub(" ", activity.name or "").strip()
    cleaned_name = " ".join(cleaned_name.split())[:_MAX_STEM_LENGTH].strip(". ")

    utf8_stem = f"{date_prefix}-{cleaned_name}" if date_prefix and cleaned_name else (cleaned_name or date_prefix)
    if not utf8_stem:
        utf8_stem = f"activity-{activity.id}"

    ascii_base = _ASCII_SLUG_UNSAFE.sub("-", cleaned_name).strip("-._")
    ascii_stem = f"{date_prefix}-{ascii_base}" if date_prefix and ascii_base else (ascii_base or date_prefix)
    if not ascii_stem:
        ascii_stem = f"activity-{activity.id}"

    return f"{ascii_stem}{extension}", f"{utf8_stem}{extension}"


def _build_content_disposition(activity: activity_schema.ActivityRead, extension: str) -> str:
    """Build a safe RFC 6266 / RFC 5987 ``Content-Disposition`` header value."""
    ascii_name, utf8_name = _safe_filenames(activity, extension)
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(utf8_name, safe='')}"


def download_activity_file(
    activity_id: uuid.UUID,
    user_id: uuid.UUID,
    storage: platform_providers.StorageProvider,
    db: Session,
) -> ActivityFileDownload:
    """Return the owner's original uploaded file or a GPX 1.1 export generated from its streams.

    Args:
        activity_id: Activity identifier.
        user_id: Authenticated requester, who must own the activity.
        storage: The platform storage provider.
        db: Database session.

    Returns:
        The file bytes, media type and ``Content-Disposition`` header.

    Raises:
        NotFoundError: When the activity does not exist, does not belong to the caller,
            or has neither a retained source file nor a GPS stream to export.
    """
    if not activity_integration.owns_activity(activity_id, user_id, db):
        raise core_exceptions.NotFoundError("Activity not found")
    activity = activity_integration.get_readable_activity(activity_id, user_id, db)
    # Close the read transaction before touching blob storage (may cross the network on S3).
    db.commit()

    stored = activity_file_storage_files.read_activity_file(activity_id, storage)
    if stored is not None:
        key, data = stored
        extension = PurePosixPath(key).suffix.lower()
        media_type = _MEDIA_TYPES.get(extension, "application/octet-stream")
        logger.debug(
            "Serving retained activity source file",
            extra=core_logger.context(activity_id=activity_id, user_id=user_id, extension=extension),
        )
        return ActivityFileDownload(
            data=data,
            media_type=media_type,
            content_disposition=_build_content_disposition(activity, extension),
        )

    streams = activity_streams_integration.get_streams_for_derivation(activity_id, db)
    gpx_bytes = gpx_export.build_gpx(activity, streams)
    if gpx_bytes is None:
        raise core_exceptions.NotFoundError("No original file or GPS track is available for this activity")

    logger.debug(
        "Generated GPX 1.1 export for activity without retained source file",
        extra=core_logger.context(activity_id=activity_id, user_id=user_id),
    )
    return ActivityFileDownload(
        data=gpx_bytes,
        media_type="application/gpx+xml",
        content_disposition=_build_content_disposition(activity, ".gpx"),
    )
