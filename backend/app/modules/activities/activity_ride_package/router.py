"""Authenticated route for one ride's package."""

from typing import Annotated

from fastapi import APIRouter, Query, Request, Security

import core.dependencies as core_dependencies
import core.rate_limit as core_rate_limit
import modules.activities.activity.dependencies as activity_dependencies
import modules.activities.activity_ride_package.schema as ride_package_schema
import modules.activities.activity_ride_package.service as ride_package_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()


@router.get(
    "/ride-package",
    response_model=ride_package_schema.RidePackage,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_ride_package(
    request: Request,
    activity_id: activity_dependencies.ActivityId,
    token_user_id: auth_dependencies.CurrentUserId,
    scopes: auth_dependencies.CurrentScopes,
    db: core_dependencies.DbSession,
    mask_hidden: Annotated[
        bool, Query(description="Omit metrics, references and track samples marked hidden on the activity.")
    ] = False,
) -> ride_package_schema.RidePackage:
    """Return the caller's ride with its streams merged into one track, for an outside editing tool.

    Only the owner can export a ride. The default package includes the full ride and its privacy flags.
    Set ``mask_hidden=true`` to apply those flags. Hiding the start time then omits the entire track.
    Weight always requires ``health:read``.
    """
    return ride_package_service.build_ride_package(
        activity_id, token_user_id, db, scopes=scopes, mask_hidden=mask_hidden
    )
