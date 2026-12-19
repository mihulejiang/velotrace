"""API routes for the user's geotagged footprint photos (owner-scoped)."""

import functools
from typing import Annotated

from fastapi import APIRouter, File, Form, Query, Request, Response, Security, UploadFile, status

import core.date_range as core_date_range
import core.dependencies as core_dependencies
import core.file_uploads as core_file_uploads
import core.middleware_body_limit as core_middleware_body_limit
import core.rate_limit as core_rate_limit
import modules.activities.activity.footprint_photo_constants as footprint_photo_constants
import modules.activities.activity.footprint_photo_schema as footprint_photo_schema
import modules.activities.activity.footprint_photo_service as footprint_photo_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()

#: Batch body cap. The client resizes photos to 2048 px before upload (well under 1 MB
#: each); this leaves room for PNG screenshots without allowing a full batch of 20 MB originals.
_BATCH_BODY_BYTES = 100 * 1024 * 1024


@router.get(
    "",
    response_model=footprint_photo_schema.FootprintPhotoList,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.DEFAULT)
def list_footprint_photos(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    date_range: core_date_range.DateRangeQuery,
    offset: Annotated[int, Query(ge=0, description="Start at the previous response's next_offset.")] = 0,
) -> footprint_photo_schema.FootprintPhotoList:
    """Return the caller's geotagged photos within the date window, newest first."""
    return footprint_photo_service.list_photos(
        token_user_id, db, start_date=date_range.start_date, end_date=date_range.end_date, offset=offset
    )


@router.post(
    "",
    response_model=footprint_photo_schema.FootprintPhotoImportResult,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:write"])],
    openapi_extra=core_middleware_body_limit.upload_limit(_BATCH_BODY_BYTES),
)
@core_rate_limit.limiter.limit(core_rate_limit.UPLOAD)
def import_footprint_photos(
    request: Request,
    files: Annotated[list[UploadFile], File(description="Photos (JPEG, PNG or WebP)")],
    metadata: Annotated[str, Form(description="JSON array with one FootprintPhotoMeta per file")],
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    storage: core_dependencies.Storage,
) -> footprint_photo_schema.FootprintPhotoImportResult:
    """Import a batch of geotagged photos taken during the caller's rides.

    A photo without a position or capture time, or taken outside every ride, is rejected
    individually; one already imported (same file, or a copy taken at the same second and spot)
    is skipped as a duplicate. Each new photo is linked to the ride in progress when it was taken.
    """
    metas = footprint_photo_service.parse_metadata(metadata, len(files))
    uploads = [
        footprint_photo_service.PhotoUpload(
            filename=file.filename,
            read=functools.partial(
                core_file_uploads.read_validated_upload_sync, file, kind=core_file_uploads.UploadKind.IMAGE
            ),
        )
        for file in files[: footprint_photo_constants.MAX_PHOTOS_PER_REQUEST + 1]
    ]
    return footprint_photo_service.import_photos(token_user_id, uploads, metas, storage, db)


# Literal path: declared before ``/{photo_id}`` so it is not parsed as a photo id.
@router.get(
    "/ride-windows",
    response_model=footprint_photo_schema.RideWindowList,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.DEFAULT)
def list_ride_windows(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    date_range: core_date_range.DateRangeQuery,
) -> footprint_photo_schema.RideWindowList:
    """Return when the caller's rides ran, so only photos taken during one are uploaded."""
    return footprint_photo_service.list_ride_windows(
        token_user_id, db, start_date=date_range.start_date, end_date=date_range.end_date
    )


@router.get(
    "/{photo_id}",
    response_model=footprint_photo_schema.FootprintPhotoRead,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.DEFAULT)
def read_footprint_photo(
    request: Request,
    photo_id: core_dependencies.UuidId,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
) -> footprint_photo_schema.FootprintPhotoRead:
    """Return one of the caller's photos. Not found when it is missing or not theirs."""
    return footprint_photo_service.get_photo(photo_id, token_user_id, db)


@router.delete(
    "/{photo_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:write"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.WRITE)
def delete_footprint_photo(
    request: Request,
    photo_id: core_dependencies.UuidId,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    storage: core_dependencies.Storage,
) -> None:
    """Delete one of the caller's photos. Not found when it is missing or not theirs."""
    footprint_photo_service.delete_photo(photo_id, token_user_id, storage, db)
