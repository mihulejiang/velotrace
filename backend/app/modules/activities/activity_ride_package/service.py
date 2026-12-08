"""Assemble a ride package from the activity and its streams."""

import uuid
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy.orm import Session

import core.config as core_config
import core.exceptions as core_exceptions
import modules.activities.activity.integration_service as activity_integration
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


def _resolve_athlete(user_id: uuid.UUID, db: Session) -> ride_package_schema.RidePackageAthlete | None:
    """Return the owner's FTP, max HR and latest recorded weight when any of them is available."""
    user = users_integration.get_user(user_id, db)
    ftp = user.ftp if user is not None else None
    max_hr = user.max_heart_rate if user is not None else None
    today = users_integration.local_today(user_id, db) if user is not None else datetime.now(UTC).date()
    latest_weight = health_weight_integration.get_latest_health_weight(user_id, today, db)
    weight_kg = float(latest_weight.weight_kg) if latest_weight is not None and latest_weight.weight_kg else None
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
) -> ride_package_schema.RidePackage:
    """Return the owner's ride as a package.

    Args:
        activity_id: The activity.
        user_id: The caller, who must own the activity.
        db: Database session.

    Returns:
        The ride's summary and merged track.

    Raises:
        NotFoundError: When the activity does not exist or is not the caller's.
    """
    if not activity_integration.owns_activity(activity_id, user_id, db):
        raise core_exceptions.NotFoundError("Activity not found")
    activity = activity_integration.get_readable_activity(activity_id, user_id, db)
    waypoints_by_type: dict[int, list[dict[str, Any]]] = {
        stream.stream_type: stream.stream_waypoints
        for stream in activity_streams_integration.get_streams_for_derivation(activity_id, db)
        if stream.stream_type in _STREAM_FIELDS
    }
    athlete = _resolve_athlete(user_id, db)
    host = core_config.settings.VELOTRACE_HOST.rstrip("/")
    return ride_package_schema.RidePackage(
        web_url=f"{host}/activity/{activity_id}",
        activity=ride_package_schema.RidePackageActivity(
            id=activity_id,
            name=activity.name,
            activity_type=activity.activity_type,
            start_time=activity.start_time,
            end_time=activity.end_time,
            timezone=activity.timezone,
            distance_m=activity.distance,
            elevation_gain_m=activity.elevation_gain,
            elapsed_time_s=activity.total_elapsed_time,
            moving_time_s=activity.total_timer_time,
            average_speed_mps=activity.average_speed,
            average_hr_bpm=activity.average_hr,
            average_power_w=activity.average_power,
        ),
        athlete=athlete,
        points=merge_streams(waypoints_by_type, activity.start_time),
    )
