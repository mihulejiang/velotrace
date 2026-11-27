"""Public, token-gated routes that serve a footprint photo or its thumbnail.

Unauthenticated so they work in an ``<img src>`` tag; the capability is the signed
``t`` token from :mod:`footprint_photo_signing`, only ever handed to the owner.
"""

from typing import Annotated

from fastapi import APIRouter, Query, Request, Response

import core.dependencies as core_dependencies
import core.http_cache as core_http_cache
import core.openapi_contract as core_openapi_contract
import core.rate_limit as core_rate_limit
import modules.activities.activity.footprint_photo_service as footprint_photo_service

router = APIRouter()


def _serve(data: bytes, content_type: str) -> Response:
    return Response(
        content=data,
        media_type=content_type,
        headers={"Cache-Control": f"private, max-age={core_http_cache.SIGNED_URL_CACHE_MAX_AGE}"},
    )


@router.get(
    "/{photo_id}/file",
    response_class=Response,
    responses=core_openapi_contract.binary_response("image/*", description="The photo."),
)
@core_rate_limit.limiter.limit(core_rate_limit.PUBLIC_READ)
def read_footprint_photo_file(
    request: Request,
    photo_id: core_dependencies.UuidId,
    token: Annotated[str, Query(alias="t", description="Signed photo access token")],
    db: core_dependencies.DbSession,
    storage: core_dependencies.Storage,
) -> Response:
    """Serve a footprint photo when the signed token is valid; 404 otherwise."""
    return _serve(*footprint_photo_service.read_photo_blob(photo_id, token, thumb=False, storage=storage, db=db))


@router.get(
    "/{photo_id}/thumb",
    response_class=Response,
    responses=core_openapi_contract.binary_response("image/*", description="The map thumbnail."),
)
@core_rate_limit.limiter.limit(core_rate_limit.PUBLIC_READ)
def read_footprint_photo_thumb(
    request: Request,
    photo_id: core_dependencies.UuidId,
    token: Annotated[str, Query(alias="t", description="Signed photo access token")],
    db: core_dependencies.DbSession,
    storage: core_dependencies.Storage,
) -> Response:
    """Serve a footprint photo's map thumbnail when the signed token is valid; 404 otherwise."""
    return _serve(*footprint_photo_service.read_photo_blob(photo_id, token, thumb=True, storage=storage, db=db))
