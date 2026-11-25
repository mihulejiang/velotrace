"""Application-layer orchestration for activity heatmap tracks."""

import math
import uuid
from datetime import date
from typing import Any

from sqlalchemy.orm import Session

import modules.activities.activity.constants as activity_constants
import modules.activities.activity.heatmap_crud as activity_heatmap_crud
import modules.activities.activity.heatmap_schema as activity_heatmap_schema
import modules.activities.activity_streams.integration_service as activity_streams_integration

#: Default cap on sampled coordinates per activity to keep multi-track payloads fast.
DEFAULT_MAX_POINTS_PER_TRACK = 240
#: Default maximum number of activities returned in one heatmap query.
DEFAULT_HEATMAP_LIMIT = 500


def _extract_simplified_points(
    waypoints: list[dict[str, Any]],
    max_points: int,
) -> list[tuple[float, float]]:
    """Extract valid ``(lon, lat)`` points and downsample evenly while preserving endpoints.

    Args:
        waypoints: Raw GPS stream waypoints containing ``lat`` and ``lon`` keys.
        max_points: Upper bound on returned points for one track.

    Returns:
        Ordered ``(longitude, latitude)`` tuples rounded to 5 decimal places (~1.1 m precision).
    """
    valid: list[tuple[float, float]] = []
    for wp in waypoints:
        lat_raw = wp.get("lat")
        lon_raw = wp.get("lon")
        if not isinstance(lat_raw, (int, float)) or not isinstance(lon_raw, (int, float)):
            continue
        lat = float(lat_raw)
        lon = float(lon_raw)
        if not (math.isfinite(lat) and math.isfinite(lon)):
            continue
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            continue
        valid.append((round(lon, 5), round(lat, 5)))

    count = len(valid)
    if count <= max_points or max_points < 2:
        return valid

    sampled: list[tuple[float, float]] = []
    step = (count - 1) / (max_points - 1)
    for i in range(max_points - 1):
        sampled.append(valid[round(i * step)])
    sampled.append(valid[-1])
    return sampled


def build_heatmap(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    activity_type: activity_constants.ActivityType | None = None,
    sport: str | None = None,
    max_points_per_track: int = DEFAULT_MAX_POINTS_PER_TRACK,
    limit: int = DEFAULT_HEATMAP_LIMIT,
) -> activity_heatmap_schema.HeatmapResponse:
    """Build the authenticated user's aggregated GPS heatmap payload.

    Args:
        user_id: Authenticated user ID.
        db: Database session.
        start_date: Optional inclusive local start date.
        end_date: Optional inclusive local end date.
        activity_type: Optional single activity type filter.
        sport: Optional sport group key (e.g. ``"bike"``).
        max_points_per_track: Maximum coordinate points kept per activity.
        limit: Maximum activities inspected.

    Returns:
        Heatmap tracks plus aggregate totals across activities carrying GPS data.
    """
    rows = activity_heatmap_crud.list_heatmap_activities(
        user_id,
        db,
        start_date=start_date,
        end_date=end_date,
        activity_type=activity_type,
        sport=sport,
        limit=limit,
    )
    if not rows:
        return activity_heatmap_schema.HeatmapResponse()

    gps_by_activity = activity_streams_integration.get_gps_waypoints_for_activities(
        [row.id for row in rows],
        db,
    )

    tracks: list[activity_heatmap_schema.HeatmapActivityTrack] = []
    total_distance = 0.0
    total_elevation_gain = 0.0
    total_duration = 0.0
    total_points = 0

    for row in rows:
        raw_waypoints = gps_by_activity.get(row.id)
        if not raw_waypoints:
            continue
        points = _extract_simplified_points(raw_waypoints, max_points_per_track)
        if len(points) < 2:
            continue

        tracks.append(
            activity_heatmap_schema.HeatmapActivityTrack(
                id=row.id,
                name=row.name,
                activity_type=row.activity_type,
                start_time=row.start_time,
                timezone=row.timezone,
                distance=row.distance,
                elevation_gain=row.elevation_gain,
                total_timer_time=row.total_timer_time,
                average_speed=row.average_speed,
                average_hr=row.average_hr,
                average_power=row.average_power,
                points=points,
            )
        )
        total_distance += row.distance
        total_elevation_gain += row.elevation_gain or 0.0
        total_duration += row.total_timer_time or 0.0
        total_points += len(points)

    return activity_heatmap_schema.HeatmapResponse(
        tracks=tracks,
        total_activities=len(tracks),
        total_distance=total_distance,
        total_elevation_gain=total_elevation_gain,
        total_duration=total_duration,
        total_points=total_points,
    )
