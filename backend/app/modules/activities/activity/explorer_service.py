"""Explorer tiles: which map tiles the user's rides have passed through.

The world is cut into the standard web-map tiles at zoom 14 (about 1.5 to 2.4 km a side
at mid latitudes), the grid VeloViewer and StatsHunters use. A tile counts as
explored once any ride passes through it. Three scores are derived:

- **tiles**: how many tiles were explored;
- **max cluster**: the largest 4-connected group of explored tiles whose four
  neighbours are all explored too (VeloViewer's definition);
- **max square**: the side of the largest square of explored tiles.

Computed on request from the stored GPS streams, in chunks so memory stays bounded.
"""

import math
import uuid
from collections import deque
from collections.abc import Iterable
from datetime import date

from sqlalchemy.orm import Session

import core.logger as core_logger
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.explorer_schema as explorer_schema
import modules.activities.activity.heatmap_crud as activity_heatmap_crud
import modules.activities.contributor_registry as activities_contributor_registry

logger = core_logger.get_logger(__name__)

EXPLORER_ZOOM = 14
_N = 2**EXPLORER_ZOOM
#: Web Mercator stops at ±85.0511° latitude.
_MAX_LAT = 85.05112878
#: Rides whose streams are loaded at once.
_CHUNK = 100
#: Most rides counted in one request.
MAX_EXPLORER_RIDES = 20_000

Tile = tuple[int, int]


def lonlat_to_tile(lon: float, lat: float) -> tuple[float, float]:
    """Fractional zoom-14 tile coordinates of a point (x east, y south)."""
    lat = max(-_MAX_LAT, min(_MAX_LAT, lat))
    x = (lon + 180.0) / 360.0 * _N
    rad = math.radians(lat)
    y = (1.0 - math.asinh(math.tan(rad)) / math.pi) / 2.0 * _N
    return min(max(x, 0.0), _N - 1e-9), min(max(y, 0.0), _N - 1e-9)


def tiles_of_track(points: Iterable[tuple[float, float]]) -> set[Tile]:
    """Every tile a track passes through, ``points`` being ``(lon, lat)`` in order.

    Consecutive samples further apart than one tile (a sparse recording, a GPS
    gap) are joined with a straight line so the tiles in between still count.
    """
    tiles: set[Tile] = set()
    prev: tuple[float, float] | None = None
    for lon, lat in points:
        cur = lonlat_to_tile(lon, lat)
        tiles.add((int(cur[0]), int(cur[1])))
        if prev is not None:
            span = max(abs(cur[0] - prev[0]), abs(cur[1] - prev[1]))
            # Wrapping across the antimeridian is not a straight line across the map: skip the fill.
            if 1.0 < span < _N / 2:
                steps = math.ceil(span * 4)
                for i in range(1, steps):
                    f = i / steps
                    tiles.add((int(prev[0] + (cur[0] - prev[0]) * f), int(prev[1] + (cur[1] - prev[1]) * f)))
        prev = cur
    return tiles


def max_cluster(tiles: set[Tile]) -> set[Tile]:
    """The largest 4-connected group of tiles whose four neighbours are all explored."""
    inner = {(x, y) for x, y in tiles if {(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)} <= tiles}
    best: set[Tile] = set()
    seen: set[Tile] = set()
    for start in inner:
        if start in seen:
            continue
        group = {start}
        seen.add(start)
        queue = deque([start])
        while queue:
            x, y = queue.popleft()
            for n in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if n in inner and n not in seen:
                    seen.add(n)
                    group.add(n)
                    queue.append(n)
        if len(group) > len(best):
            best = group
    return best


def max_square(tiles: set[Tile]) -> tuple[int, int, int] | None:
    """The largest all-explored square as ``(left x, top y, side)``, or ``None`` without tiles."""
    if not tiles:
        return None
    # side[t] = side of the largest explored square whose bottom-right corner is t.
    side: dict[Tile, int] = {}
    best = (0, 0, 0)
    for x, y in sorted(tiles, key=lambda t: (t[1], t[0])):
        s = 1 + min(side.get((x - 1, y), 0), side.get((x, y - 1), 0), side.get((x - 1, y - 1), 0))
        side[(x, y)] = s
        if s > best[2]:
            best = (x - s + 1, y - s + 1, s)
    return best


def build_explorer(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    activity_type: activity_constants.ActivityType | None = None,
) -> explorer_schema.ExplorerResponse:
    """Explorer tiles and scores for the user's rides in the window."""
    rows = activity_heatmap_crud.list_heatmap_activities(
        user_id,
        db,
        start_date=start_date,
        end_date=end_date,
        activity_type=activity_type,
        limit=MAX_EXPLORER_RIDES + 1,
    )
    # One row past the maximum tells a window with more rides apart from one with exactly the maximum.
    truncated = len(rows) > MAX_EXPLORER_RIDES
    rows = rows[:MAX_EXPLORER_RIDES]
    tiles: set[Tile] = set()
    rides = 0
    for offset in range(0, len(rows), _CHUNK):
        ids = [row.id for row in rows[offset : offset + _CHUNK]]
        gps = activities_contributor_registry.read_gps_waypoints(ids, db)
        for activity_id in ids:
            waypoints = gps.get(activity_id) or []
            points = [
                (float(wp["lon"]), float(wp["lat"]))
                for wp in waypoints
                if wp.get("lat") is not None
                and wp.get("lon") is not None
                and math.isfinite(float(wp["lat"]))
                and math.isfinite(float(wp["lon"]))
                and -90 <= float(wp["lat"]) <= 90
                and -180 <= float(wp["lon"]) <= 180
            ]
            if points:
                tiles |= tiles_of_track(points)
                rides += 1

    cluster = max_cluster(tiles)
    square = max_square(tiles)
    logger.debug(
        "Computed explorer tiles",
        extra=core_logger.context(user_id=user_id, rides=rides, tiles=len(tiles), cluster=len(cluster)),
    )
    return explorer_schema.ExplorerResponse(
        zoom=EXPLORER_ZOOM,
        rides=rides,
        tile_count=len(tiles),
        cluster_size=len(cluster),
        square_size=square[2] if square else 0,
        square=explorer_schema.ExplorerSquare(x=square[0], y=square[1], size=square[2]) if square else None,
        tiles=sorted(tiles),
        cluster_tiles=sorted(cluster),
        truncated=truncated,
    )
