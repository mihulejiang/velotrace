"""Authenticated route for the caller's power curve across their rides."""

from fastapi import APIRouter, Request, Security

import core.date_range as core_date_range
import core.dependencies as core_dependencies
import core.rate_limit as core_rate_limit
import modules.activities.activity_power_bests.schema as power_bests_schema
import modules.activities.activity_power_bests.service as power_bests_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()


@router.get(
    "",
    response_model=power_bests_schema.PowerCurveResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_power_curve(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    date_range: core_date_range.DateRangeQuery,
) -> power_bests_schema.PowerCurveResponse:
    """Return the caller's best average power per duration over their rides in a window, and the ride behind each.

    Without `start_date` the curve covers all time; `end_date` defaults to today in the caller's timezone.
    """
    return power_bests_service.read_power_curve(
        token_user_id, db, start_date=date_range.start_date, end_date=date_range.end_date
    )
