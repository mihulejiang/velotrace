"""Authenticated route for one ride's power curve."""

from fastapi import APIRouter, Security

import core.dependencies as core_dependencies
import modules.activities.activity.dependencies as activity_dependencies
import modules.activities.activity_power_bests.schema as power_bests_schema
import modules.activities.activity_power_bests.service as power_bests_service
import modules.auth.dependencies as auth_dependencies

router = APIRouter()


@router.get(
    "/power-curve",
    response_model=power_bests_schema.ActivityPowerCurve,
    dependencies=[Security(auth_dependencies.check_scopes, scopes=["activities:read"])],
)
def read_activity_power_curve(
    activity_id: activity_dependencies.ActivityId,
    token_user_id: auth_dependencies.CurrentUserId,
    db: core_dependencies.DbSession,
) -> power_bests_schema.ActivityPowerCurve:
    """Return the ride's best average power over standard durations from 1 s to an hour."""
    return power_bests_service.read_activity_power_curve(activity_id, token_user_id, db)
