"""FastAPI routes for activity summaries (authenticated).

Thin HTTP adapter: it validates query parameters and delegates every decision to
:mod:`activity_summary_service`. Mounted under ``/activities/summaries`` as a sub-resource
of activities, and the period is a query parameter, not a path segment, because
``week``/``month``/
``year``/``lifetime`` are four views of one resource, not four resources.
"""

from typing import Annotated

from fastapi import APIRouter, Query, Request, Security

import core.date_range as core_date_range
import core.dependencies as core_dependencies
import core.rate_limit as core_rate_limit
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.dependencies as activity_dependencies
import modules.activities.activity.eddington_schema as eddington_schema
import modules.activities.activity.eddington_service as eddington_service
import modules.activities.activity.summary_schema as activity_summary_schema
import modules.activities.activity.summary_service as activity_summary_service
import modules.activities.activity.training_schema as training_schema
import modules.activities.activity.training_service as training_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()


@router.get(
    "/eddington",
    response_model=eddington_schema.EddingtonResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_eddington(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    activity_type: activity_dependencies.ActivityTypeFilter = None,
) -> eddington_schema.EddingtonResponse:
    """Return the caller's Eddington number over all ride days, in kilometres and miles."""
    return eddington_service.build_eddington(token_user_id, db, activity_type=activity_type)


@router.get(
    "/performance",
    response_model=activity_summary_schema.SummaryPerformanceResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_summary_performance(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    start_date: Annotated[core_date_range.WindowDate, Query(description="First local day to include")],
    end_date: Annotated[core_date_range.WindowDate, Query(description="Last local day to include")],
    activity_type: activity_dependencies.ActivityTypeFilter = None,
) -> activity_summary_schema.SummaryPerformanceResponse:
    """Return the caller's per-ride chart and ranking data for up to 366 local days, oldest first."""
    core_date_range.refuse_reversed_range(start_date, end_date)
    return activity_summary_service.build_performance(
        token_user_id, start_date, end_date, db, activity_type=activity_type
    )


@router.get(
    "/training-load",
    response_model=training_schema.TrainingLoadResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_training_load(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    date_range: core_date_range.DateRangeQuery,
) -> training_schema.TrainingLoadResponse:
    """Return the caller's daily training load, fitness, fatigue and form, and each ride's load, over a window.

    The window defaults to the 90 days ending today in the caller's timezone and spans at most two years. A ride's
    load comes from normalized power and the caller's FTP when both exist, otherwise from average heart rate and the
    caller's maximum heart rate; rides with neither are counted in `rides_without_load`.
    """
    return training_service.build_training_load(
        token_user_id, db, start_date=date_range.start_date, end_date=date_range.end_date
    )


@router.get(
    "/personal-records",
    response_model=training_schema.PersonalRecordsResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_personal_records(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
) -> training_schema.PersonalRecordsResponse:
    """Return the caller's all-time longest, highest-climbing and longest-moving ride."""
    return training_service.build_personal_records(token_user_id, db)


@router.get(
    "",
    response_model=activity_summary_schema.SummaryResponse,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
@core_rate_limit.limiter.limit(core_rate_limit.EXPENSIVE_READ)
def read_activity_summary(
    request: Request,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
    period: Annotated[activity_constants.SummaryPeriod, Query()] = activity_constants.SummaryPeriod.WEEK,
    anchor_date: Annotated[
        core_date_range.WindowDate | None,
        Query(
            alias="date",
            description=(
                "The caller's local calendar date, used to decide which week or month "
                "is current. Defaults to today in the caller's configured timezone."
            ),
        ),
    ] = None,
    target_year: Annotated[
        int | None,
        Query(
            alias="year",
            ge=activity_constants.MIN_SUMMARY_YEAR,
            le=9999,
            description=(
                "Target year for the yearly summary. Defaults to the anchor date's year. "
                "A year later than the caller's current year is refused."
            ),
        ),
    ] = None,
    activity_type: activity_dependencies.ActivityTypeFilter = None,
) -> activity_summary_schema.SummaryResponse:
    """Return the authenticated user's activity summary for one period."""
    return activity_summary_service.build_summary(
        token_user_id,
        period,
        db,
        anchor=anchor_date,
        target_year=target_year,
        activity_type=activity_type,
    )
