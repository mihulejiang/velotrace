"""Assemble a ride package from the activity and its streams."""

import uuid
from collections.abc import Collection, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.orm import Session

import core.config as core_config
import core.exceptions as core_exceptions
import modules.activities.activity.integration_service as activity_integration
import modules.activities.activity.schema as activity_schema
import modules.activities.activity_ride_package.schema as ride_package_schema
import modules.activities.activity_streams.constants as activity_streams_constants
import modules.activities.activity_streams.integration_service as activity_streams_integration
import modules.health.health_weight.integration_service as health_weight_integration
import modules.users.users.integration_service as users_integration

#: Each stream that feeds the track, with the waypoint keys it carries and the point fields they fill.
_STREAM_FIELDS: dict[int, tuple[tuple[str, str], ...]] = {
    activity_streams_constants.STREAM_TYPE_MAP: (("lat", "lat"), ("lon", "lon")),
    activity_streams_constants.STREAM_TYPE_ELEVATION: (("ele", "elevation_m"),),
    activity_streams_constants.STREAM_TYPE_SPEED: (("vel", "speed_mps"),),
    activity_streams_constants.STREAM_TYPE_HR: (("hr", "heart_rate_bpm"),),
    activity_streams_constants.STREAM_TYPE_POWER: (("power", "power_w"),),
    activity_streams_constants.STREAM_TYPE_CADENCE: (("cad", "cadence_rpm"),),
    activity_streams_constants.STREAM_TYPE_TEMPERATURE: (("temp", "temperature_c"),),
}


def _sample_time(value: Any, start_time: datetime | None) -> datetime | None:
    """Resolve a waypoint's ``time`` to an aware UTC datetime.

    Args:
        value: A UTC timestamp string, or seconds from the start (a Strava stream).
        start_time: The ride's start, which seconds are counted from.

    Returns:
        The moment, or ``None`` when it cannot be placed.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        if start_time is None:
            return None
        start = start_time if start_time.tzinfo else start_time.replace(tzinfo=UTC)
        return start.astimezone(UTC) + timedelta(seconds=float(value))
    if isinstance(value, str) and value:
        try:
            moment = datetime.fromisoformat(value)
        except ValueError:
            return None
        return moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)
    return None


def _number(value: Any) -> float | None:
    """Return a waypoint value as a float, or ``None`` when it is not a number."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def merge_streams(
    waypoints_by_type: Mapping[int, list[dict[str, Any]]],
    start_time: datetime | None,
) -> list[ride_package_schema.RidePackagePoint]:
    """Merge an activity's streams into one track, one point per moment any stream has a sample.

    Args:
        waypoints_by_type: Each stream's stored waypoints, by stream type code.
        start_time: The ride's start, for streams timed in seconds from it.

    Returns:
        The merged points, oldest first. A waypoint whose time cannot be placed is left out.
    """
    merged: dict[datetime, dict[str, float]] = {}
    for stream_type, fields in _STREAM_FIELDS.items():
        for waypoint in waypoints_by_type.get(stream_type, []):
            moment = _sample_time(waypoint.get("time"), start_time)
            if moment is None:
                continue
            values = {target: number for key, target in fields if (number := _number(waypoint.get(key))) is not None}
            if values:
                merged.setdefault(moment, {}).update(values)
    return [ride_package_schema.RidePackagePoint(time=moment, **merged[moment]) for moment in sorted(merged)]


def _ride_summary(
    activity_id: uuid.UUID, activity: activity_schema.ActivityRead, *, mask_hidden: bool
) -> ride_package_schema.RidePackageActivity:
    """Include the owner's privacy flags and apply them only on request."""
    hide_start_time = bool(getattr(activity, "hide_start_time", False))
    hide_location = bool(getattr(activity, "hide_location", False))
    hide_elevation = bool(getattr(activity, "hide_elevation", False))
    hide_speed = bool(getattr(activity, "hide_speed", False))
    hide_hr = bool(getattr(activity, "hide_hr", False))
    hide_power = bool(getattr(activity, "hide_power", False))
    return ride_package_schema.RidePackageActivity(
        id=activity_id,
        name=activity.name,
        activity_type=activity.activity_type,
        start_time=None if mask_hidden and hide_start_time else activity.start_time,
        end_time=None if mask_hidden and hide_start_time else activity.end_time,
        timezone=None if mask_hidden and hide_location else activity.timezone,
        distance_m=activity.distance,
        elevation_gain_m=None if mask_hidden and hide_elevation else activity.elevation_gain,
        elapsed_time_s=activity.total_elapsed_time,
        moving_time_s=activity.total_timer_time,
        average_speed_mps=None if mask_hidden and hide_speed else activity.average_speed,
        average_hr_bpm=None if mask_hidden and hide_hr else activity.average_hr,
        average_power_w=None if mask_hidden and hide_power else activity.average_power,
        hide_start_time=hide_start_time,
        hide_location=hide_location,
        hide_map=bool(getattr(activity, "hide_map", False)),
        hide_hr=hide_hr,
        hide_power=hide_power,
        hide_cadence=bool(getattr(activity, "hide_cadence", False)),
        hide_elevation=hide_elevation,
        hide_speed=hide_speed,
    )


def _resolve_athlete(
    user_id: uuid.UUID,
    summary: ride_package_schema.RidePackageActivity,
    db: Session,
    *,
    mask_hidden: bool,
    include_weight: bool,
) -> ride_package_schema.RidePackageAthlete | None:
    """Return the rider's visible physiological references, or None if none can be shared."""
    user = users_integration.get_user(user_id, db)
    ftp = user.ftp if user is not None and not (mask_hidden and summary.hide_power) else None
    max_hr = user.max_heart_rate if user is not None and not (mask_hidden and summary.hide_hr) else None
    weight_kg = None
    if include_weight:
        today = users_integration.local_today(user_id, db) if user is not None else datetime.now(UTC).date()
        latest_weight = health_weight_integration.get_latest_health_weight(user_id, today, db)
        if latest_weight is not None and latest_weight.weight_kg:
            weight_kg = float(latest_weight.weight_kg)
    if ftp is None and max_hr is None and weight_kg is None:
        return None
    return ride_package_schema.RidePackageAthlete(
        ftp=ftp,
        max_heart_rate=max_hr,
        weight_kg=weight_kg,
    )


def build_ride_package(
    activity_id: uuid.UUID,
    user_id: uuid.UUID,
    db: Session,
    *,
    scopes: Collection[str] | None = None,
    mask_hidden: bool = False,
) -> ride_package_schema.RidePackage:
    """Return the owner's ride as a package.

    Args:
        activity_id: The activity.
        user_id: The caller, who must own the activity.
        db: Database session.
        scopes: Caller scopes. Internal callers may omit these to include weight.
        mask_hidden: Omit data the owner hides from others, including all points if the start time is hidden.

    Returns:
        The ride's summary and merged track.

    Raises:
        NotFoundError: When the activity does not exist or is not the caller's.
    """
    if not activity_integration.owns_activity(activity_id, user_id, db):
        raise core_exceptions.NotFoundError("Activity not found")
    activity = activity_integration.get_readable_activity(activity_id, user_id, db)
    summary = _ride_summary(activity_id, activity, mask_hidden=mask_hidden)
    points: list[ride_package_schema.RidePackagePoint] = []
    if not (mask_hidden and summary.hide_start_time):
        hidden = {
            activity_streams_constants.STREAM_TYPE_MAP: summary.hide_map,
            activity_streams_constants.STREAM_TYPE_ELEVATION: summary.hide_elevation,
            activity_streams_constants.STREAM_TYPE_SPEED: summary.hide_speed,
            activity_streams_constants.STREAM_TYPE_HR: summary.hide_hr,
            activity_streams_constants.STREAM_TYPE_POWER: summary.hide_power,
            activity_streams_constants.STREAM_TYPE_CADENCE: summary.hide_cadence,
            activity_streams_constants.STREAM_TYPE_TEMPERATURE: False,
        }
        waypoints_by_type: dict[int, list[dict[str, Any]]] = {
            stream.stream_type: stream.stream_waypoints
            for stream in activity_streams_integration.get_streams_for_derivation(activity_id, db)
            if not mask_hidden or not hidden.get(stream.stream_type, True)
        }
        points = merge_streams(waypoints_by_type, summary.start_time)
    athlete = _resolve_athlete(
        user_id, summary, db, mask_hidden=mask_hidden, include_weight=scopes is None or "health:read" in scopes
    )
    host = core_config.settings.VELOTRACE_HOST.rstrip("/")
    return ride_package_schema.RidePackage(
        web_url=f"{host}/activity/{activity_id}",
        activity=summary,
        athlete=athlete,
        points=points,
    )
