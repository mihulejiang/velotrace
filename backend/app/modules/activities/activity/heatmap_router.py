"""FastAPI routes for aggregated activity GPS heatmaps (authenticated)."""

from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request, Security

import core.date_range as core_date_range
import core.dependencies as core_dependencies
import core.rate_limit as core_rate_limit
import modules.activities.activity.dependencies as activity_dependencies
import modules.activities.activity.explorer_schema as explorer_schema
import modules.activities.activity.explorer_service as explorer_service
import modules.activities.activity.heatmap_schema as activity_heatmap_schema
import modules.activities.activity.heatmap_service as activity_heatmap_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()

SportGroupFilter = Literal["bike", "run", "walk", "hike", "swim"]


@router.get(
    "",
    response_model=activity_heatmap_schema.HeatmapResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_activity_heatmap(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    date_range: core_date_range.DateRangeQuery,
    activity_type: activity_dependencies.ActivityTypeFilter = None,
    sport: Annotated[
        SportGroupFilter | None,
        Query(description="Optional sport family filter (e.g. `bike`, `run`) when no single type is chosen."),
    ] = None,
    max_points_per_track: Annotated[
        int | None,
        Query(
            ge=20,
            le=600,
            description="Resample each track to at most this many points; omit to get every recorded GPS sample.",
        ),
    ] = None,
) -> activity_heatmap_schema.HeatmapResponse:
    """Return the authenticated user's simplified GPS tracks for heatmap visualization."""
    return activity_heatmap_service.build_heatmap(
        token_user_id,
        db,
        start_date=date_range.start_date,
        end_date=date_range.end_date,
        activity_type=activity_type,
        sport=sport,
        max_points_per_track=max_points_per_track,
    )


@router.get(
    "/explorer",
    response_model=explorer_schema.ExplorerResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_explorer_tiles(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    date_range: core_date_range.DateRangeQuery,
    activity_type: activity_dependencies.ActivityTypeFilter = None,
) -> explorer_schema.ExplorerResponse:
    """Return the zoom-14 map tiles the caller's rides passed through, with the cluster and square scores."""
    return explorer_service.build_explorer(
        token_user_id,
        db,
        start_date=date_range.start_date,
        end_date=date_range.end_date,
        activity_type=activity_type,
    )


@router.get(
    "/previews/{activity_id}",
    response_model=activity_heatmap_schema.RoutePreviewResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.DEFAULT)
def read_activity_route_preview(
    request: Request,
    activity_id: activity_dependencies.ActivityId,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
) -> activity_heatmap_schema.RoutePreviewResponse:
    """Return a simplified route (at most 150 points) for the owner's activity card map preview."""
    return activity_heatmap_service.build_route_preview(token_user_id, activity_id, db)
