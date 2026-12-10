"""Authenticated route for downloading an activity's source file or generated GPX."""

from fastapi import APIRouter, Request, Response, Security

import core.cache_control as core_cache_control
import core.dependencies as core_dependencies
import core.openapi_contract as core_openapi_contract
import core.rate_limit as core_rate_limit
import modules.activities.activity.dependencies as activity_dependencies
import modules.activities.activity_file_storage.service as activity_file_storage_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()


@router.get(
    "/file",
    response_class=Response,
    responses=core_openapi_contract.binary_response(
        "application/gpx+xml",
        "application/vnd.ant.fit",
        "application/vnd.garmin.tcx+xml",
        "application/octet-stream",
        description="The retained source file (FIT, GPX or TCX) or a GPX 1.1 file built from the activity's streams.",
        headers=core_openapi_contract.NO_STORE_RESPONSE_HEADERS,
    ),
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def download_activity_file(
    request: Request,
    activity_id: activity_dependencies.ActivityId,
    token_user_id: auth_dependencies.CurrentUserId,
    storage: core_dependencies.Storage,
    db: core_dependencies.DbSession,
) -> Response:
    """Download the caller's activity file, falling back to a generated GPX 1.1 track.

    Owner only: another user's activity answers 404 regardless of its visibility. Returns the
    original uploaded FIT, GPX or TCX file when retained; otherwise generates a GPX 1.1 file
    from the stored GPS and sensor streams, or answers 404 when neither exists.
    """
    download = activity_file_storage_service.download_activity_file(activity_id, token_user_id, storage, db)
    return Response(
        content=download.data,
        media_type=download.media_type,
        headers={
            "Content-Disposition": download.content_disposition,
            **core_cache_control.NO_STORE_HEADERS,
        },
    )
