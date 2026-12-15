"""Authenticated route for one ride's package."""

from fastapi import APIRouter, Request, Security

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
) -> ride_package_schema.RidePackage:
    """Return the caller's ride with its streams merged into one track, for an outside editing tool.

    Only the owner can export a ride. The package omits hidden metrics and requires
    ``health:read`` to include weight. When the start time is hidden, point times count
    from 1970-01-01 00:00 UTC.
    """
    return ride_package_service.build_ride_package(activity_id, token_user_id, db, scopes=scopes)
