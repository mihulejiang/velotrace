"""Place names along an activity's route, for the ride film's place cards.

Points are sampled at even distances along the route and reverse-geocoded through the
platform geocoding provider (the same service and rate limit that resolve an activity's
location). Each answer is stored, so a film asks the upstream about each point once. A
request spends at most a few seconds on lookups and says whether every point is in; the
client asks again for the rest.
"""

import itertools
import math
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import jasil.providers as platform_providers
from sqlalchemy.orm import Session

import core.exceptions as core_exceptions
import core.logger as core_logger
import modules.activities.activity.route_place_crud as route_place_crud
import modules.activities.activity.route_place_schema as route_place_schema
import modules.activities.activity.service as activity_service
import modules.activities.contributor_registry as activities_contributor_registry

logger = core_logger.get_logger(__name__)

#: About this many points per route, spaced between the two bounds below.
TARGET_POINTS = 12
MIN_SPACING_M = 800
MAX_SPACING_M = 10_000
#: Lookup time one request may spend; the rest is left for the client's next request.
REQUEST_BUDGET_SECONDS = 6.0
#: Longest one lookup waits for its turn under the rate limit.
LOOKUP_MAX_WAIT_SECONDS = 3.0
#: A point where nothing resolved is asked again after this long. Geocoding that is switched off
#: or unreachable answers "nothing here" too, so the answer must not be kept for good.
EMPTY_RETRY_DELAY = timedelta(days=1)


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in metres."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def _is_settled(row: Any, now: datetime) -> bool:
    """Whether a stored point needs no lookup now: a place found, or a retry time still ahead."""
    if row.next_lookup_at is not None:
        return row.next_lookup_at > now
    return bool(row.resolved)


def sample_route(waypoints: list[dict[str, Any]]) -> list[tuple[int, float, float]]:
    """Pick points at even distances along a route, always including the start and the finish.

    Args:
        waypoints: Map-stream waypoints with ``lat`` and ``lon``.

    Returns:
        ``(distance_m, lat, lon)`` in route order; empty without at least two positions.
    """
    coords = [
        (float(w["lat"]), float(w["lon"]))
        for w in waypoints
        if isinstance(w.get("lat"), int | float) and isinstance(w.get("lon"), int | float)
    ]
    if len(coords) < 2:
        return []
    cumulative = [0.0]
    for (lat1, lon1), (lat2, lon2) in itertools.pairwise(coords):
        cumulative.append(cumulative[-1] + _haversine_m(lat1, lon1, lat2, lon2))
    total = cumulative[-1]
    spacing = min(MAX_SPACING_M, max(MIN_SPACING_M, total / TARGET_POINTS))
    samples: list[tuple[int, float, float]] = [(0, *coords[0])]
    target = spacing
    i = 1
    while target < total - spacing / 2:
        while cumulative[i] < target:
            i += 1
        samples.append((round(target), *coords[i]))
        target += spacing
    samples.append((round(total), *coords[-1]))
    return samples


def list_route_places(
    activity_id: uuid.UUID,
    user_id: uuid.UUID,
    geocoding: platform_providers.GeocodingProvider,
    db: Session,
    *,
    budget_seconds: float = REQUEST_BUDGET_SECONDS,
) -> route_place_schema.RoutePlaceList:
    """Return the places along the owner's activity route, looking up what is missing.

    Points without a final answer are looked up in route order until the time budget runs out or a
    lookup is held back (the rate limit or an upstream failure); a held-back point is not asked again
    before its retry time. The read transaction ends before any network call.

    Args:
        activity_id: The activity.
        user_id: The caller, who must own the activity.
        geocoding: The platform geocoding provider.
        db: Database session.
        budget_seconds: Lookup time this call may spend.

    Returns:
        The points with a final answer, and whether every sampled point has one.

    Raises:
        NotFoundError: When the activity does not exist or is not the caller's.
    """
    if not activity_service.owns_activity(activity_id, user_id, db):
        raise core_exceptions.NotFoundError("Activity not found")
    waypoints = activities_contributor_registry.read_gps_waypoints([activity_id], db).get(activity_id, [])
    samples = sample_route(waypoints)
    now = datetime.now(UTC)
    # Read the flags before commit expires the rows. Refreshing even one would reopen a transaction.
    settled = {row.distance_m for row in route_place_crud.list_for_activity(activity_id, db) if _is_settled(row, now)}
    db.commit()

    deadline = time.monotonic() + budget_seconds
    held_back = False
    pending_points: list[
        tuple[int, float, float, tuple[str | None, str | None, str | None] | None, datetime | None]
    ] = []
    try:
        for distance_m, lat, lon in samples:
            if distance_m in settled:
                continue
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            outcome = geocoding.lookup(lat, lon, max_wait_seconds=min(remaining, LOOKUP_MAX_WAIT_SECONDS))
            if outcome.retry_at is not None:
                pending_points.append((distance_m, lat, lon, None, outcome.retry_at))
                held_back = True
                break
            place = outcome.place
            names = (place.locality, place.sublocality, place.region) if place else (None, None, None)
            retry = None if any(names) else now + EMPTY_RETRY_DELAY
            pending_points.append((distance_m, lat, lon, names, retry))
    finally:
        if pending_points:
            for distance_m, lat, lon, point_names, next_lookup_at in pending_points:
                route_place_crud.save_point(
                    activity_id, distance_m, lat, lon, db, names=point_names, next_lookup_at=next_lookup_at
                )
            db.commit()
            logger.debug(
                "Looked up route places",
                extra=core_logger.context(
                    activity_id=str(activity_id), lookups=len(pending_points), held_back=held_back
                ),
            )

    rows = {row.distance_m: row for row in route_place_crud.list_for_activity(activity_id, db)}
    places = [
        route_place_schema.RoutePlaceRead(
            distance_m=row.distance_m,
            latitude=row.latitude,
            longitude=row.longitude,
            locality=row.locality,
            sublocality=row.sublocality,
            region=row.region,
        )
        for distance_m, _, _ in samples
        if (row := rows.get(distance_m)) is not None and row.resolved
    ]
    return route_place_schema.RoutePlaceList(places=places, complete=len(places) == len(samples))
