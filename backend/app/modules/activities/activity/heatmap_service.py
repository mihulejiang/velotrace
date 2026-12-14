"""Application-layer orchestration for activity heatmap tracks."""

import itertools
import math
import uuid
from collections.abc import Iterator
from datetime import date
from typing import Any

from sqlalchemy.orm import Session

import core.exceptions as core_exceptions
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.heatmap_crud as activity_heatmap_crud
import modules.activities.activity.heatmap_schema as activity_heatmap_schema
import modules.activities.contributor_registry as activities_contributor_registry

#: Closest spacing of points along a track when a caller asks for resampling, in metres.
MIN_POINT_SPACING_M = 25.0
#: Default maximum number of activities returned in one heatmap query.
DEFAULT_HEATMAP_LIMIT = 500
#: Rides whose GPS streams are read in one query, so a full heatmap never holds every stream row at once.
_GPS_CHUNK = 100


def _haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Great-circle distance in metres between two ``(lon, lat)`` points."""
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def _resample_by_distance(points: list[tuple[float, float]], max_points: int) -> list[tuple[float, float]]:
    """Place points evenly along the track, at least ``MIN_POINT_SPACING_M`` apart and at most ``max_points``.

    Even spacing by distance gives every kilometre the same weight in the heatmap, so a short ride is no denser than
    a long one and a stop, where the recorder kept logging in place, does not show up as a hot spot.

    Args:
        points: Valid ``(lon, lat)`` points in track order.
        max_points: Upper bound on returned points.

    Returns:
        Evenly spaced ``(lon, lat)`` points including both ends, rounded to 5 decimal places.
    """
    cumulative = [0.0]
    for a, b in itertools.pairwise(points):
        cumulative.append(cumulative[-1] + _haversine_m(a, b))
    total = cumulative[-1]
    if total <= 0 or max_points < 2:
        return [points[0], points[-1]] if len(points) > 1 else points

    intervals = max(1, min(max_points - 1, math.floor(total / MIN_POINT_SPACING_M)))
    spacing = total / intervals
    out: list[tuple[float, float]] = []
    seg = 0
    for k in range(intervals + 1):
        target = min(total, k * spacing)
        while seg < len(points) - 2 and cumulative[seg + 1] < target:
            seg += 1
        span = cumulative[seg + 1] - cumulative[seg]
        f = 0.0 if span <= 0 else (target - cumulative[seg]) / span
        (lon0, lat0), (lon1, lat1) = points[seg], points[seg + 1]
        out.append((round(lon0 + (lon1 - lon0) * f, 5), round(lat0 + (lat1 - lat0) * f, 5)))
    return out


def _extract_valid_points(waypoints: list[dict[str, Any]]) -> list[tuple[float, float]]:
    """Every recorded GPS sample with a usable position, in track order, unchanged.

    Args:
        waypoints: Raw GPS stream waypoints containing ``lat`` and ``lon`` keys.

    Returns:
        Ordered ``(longitude, latitude)`` tuples at the recorded precision, including repeated positions.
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
        valid.append((lon, lat))
    return valid


def _extract_simplified_points(
    waypoints: list[dict[str, Any]],
    max_points: int,
) -> list[tuple[float, float]]:
    """Extract valid ``(lon, lat)`` points and resample them evenly by distance.

    Args:
        waypoints: Raw GPS stream waypoints containing ``lat`` and ``lon`` keys.
        max_points: Upper bound on returned points for one track.

    Returns:
        Ordered ``(longitude, latitude)`` tuples rounded to 5 decimal places (~1.1 m precision).
    """
    valid = [(round(lon, 5), round(lat, 5)) for lon, lat in _extract_valid_points(waypoints)]
    if len(valid) < 2:
        return valid
    return _resample_by_distance(valid, max_points)


def _waypoints_in_chunks(
    rows: list[activity_heatmap_crud.HeatmapActivityRow], db: Session
) -> Iterator[tuple[activity_heatmap_crud.HeatmapActivityRow, list[dict[str, Any]] | None]]:
    """Each ride with its GPS waypoints, read ``_GPS_CHUNK`` rides at a time."""
    for offset in range(0, len(rows), _GPS_CHUNK):
        chunk = rows[offset : offset + _GPS_CHUNK]
        gps = activities_contributor_registry.read_gps_waypoints([row.id for row in chunk], db)
        for row in chunk:
            yield row, gps.get(row.id)


def build_heatmap(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    activity_type: activity_constants.ActivityType | None = None,
    sport: str | None = None,
    max_points_per_track: int | None = None,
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
        max_points_per_track: When set, resample each track evenly to at most this many points;
            ``None`` (the default) returns every recorded GPS sample as is.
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
        # One more than the limit tells whether rides were left out.
        limit=limit + 1,
    )
    truncated = len(rows) > limit
    rows = rows[:limit]
    if not rows:
        return activity_heatmap_schema.HeatmapResponse()

    tracks: list[activity_heatmap_schema.HeatmapActivityTrack] = []
    total_distance = 0.0
    total_elevation_gain = 0.0
    total_duration = 0.0
    total_points = 0

    for row, raw_waypoints in _waypoints_in_chunks(rows, db):
        if not raw_waypoints:
            continue
        points = (
            _extract_valid_points(raw_waypoints)
            if max_points_per_track is None
            else _extract_simplified_points(raw_waypoints, max_points_per_track)
        )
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
        truncated=truncated,
    )


#: Points kept for a card preview: enough for a smooth line at card size, small enough for a feed of them.
ROUTE_PREVIEW_MAX_POINTS = 150


def build_route_preview(
    user_id: uuid.UUID,
    activity_id: uuid.UUID,
    db: Session,
) -> activity_heatmap_schema.RoutePreviewResponse:
    """Return the owner's simplified route for one activity's card preview.

    Args:
        user_id: Authenticated user; only their own activities are readable.
        activity_id: Activity identifier.
        db: Database session.

    Returns:
        The preview; ``points`` is empty when the activity has no usable GPS track.

    Raises:
        NotFoundError: When the activity does not exist or belongs to someone else.
    """
    if not activity_heatmap_crud.is_activity_owned_by(activity_id, user_id, db):
        raise core_exceptions.NotFoundError("Activity not found")
    waypoints = activities_contributor_registry.read_gps_waypoints([activity_id], db).get(activity_id)
    points = _extract_simplified_points(waypoints, ROUTE_PREVIEW_MAX_POINTS) if waypoints else []
    return activity_heatmap_schema.RoutePreviewResponse(id=activity_id, points=points if len(points) >= 2 else [])
