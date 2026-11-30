"""API route for the place names along an activity's route (owner only)."""

from fastapi import APIRouter, Request, Security

import core.dependencies as core_dependencies
import core.rate_limit as core_rate_limit
import modules.activities.activity.route_place_schema as route_place_schema
import modules.activities.activity.route_place_service as route_place_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()


@router.get(
    "/{activity_id}/route-places",
    response_model=route_place_schema.RoutePlaceList,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.DEFAULT)
def list_route_places(
    request: Request,
    activity_id: core_dependencies.UuidId,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    geocoding: core_dependencies.Geocoding,
) -> route_place_schema.RoutePlaceList:
    """Return the places along the caller's activity route, for the ride film.

    Looks up points that have no answer yet for a few seconds, through the configured
    reverse-geocoding service; ``complete`` is false while some points are still missing.
    """
    return route_place_service.list_route_places(activity_id, token_user_id, geocoding, db)
