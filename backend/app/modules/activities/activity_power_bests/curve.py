"""Best average power over fixed durations from a power stream. Pure: no I/O."""

from collections.abc import Mapping, Sequence
from datetime import datetime
from itertools import accumulate, pairwise
from typing import Any

import modules.activities.activity_power_bests.constants as power_bests_constants


def _samples(waypoints: Sequence[Mapping[str, Any]]) -> list[tuple[float, float]]:
    """The stream's ``(seconds since the first sample, watts)`` pairs, in time order, skipping unreadable ones."""
    points: list[tuple[datetime, float]] = []
    for waypoint in waypoints:
        time, power = waypoint.get("time"), waypoint.get("power")
        if not isinstance(time, str) or not isinstance(power, int | float) or isinstance(power, bool):
            continue
        try:
            points.append((datetime.fromisoformat(time), max(float(power), 0.0)))
        except ValueError:
            continue
    if not points:
        return []
    points.sort(key=lambda point: point[0])
    start = points[0][0]
    return [((at - start).total_seconds(), watts) for at, watts in points]


def per_second(waypoints: Sequence[Mapping[str, Any]]) -> list[float]:
    """Resample a power stream to one value per second.

    A sample holds until the next one; across a gap longer than
    :data:`~modules.activities.activity_power_bests.constants.MAX_SAMPLE_GAP_SECONDS` it holds for one second and
    the rest of the gap is zero, a stop.

    Args:
        waypoints: The stream's waypoints, each with ``time`` and ``power``.

    Returns:
        Watts for each second from the first sample to the last.
    """
    samples = _samples(waypoints)
    seconds: list[float] = []
    for (at, watts), (next_at, _) in pairwise(samples):
        gap = max(round(next_at) - round(at), 0)
        held = gap if gap <= power_bests_constants.MAX_SAMPLE_GAP_SECONDS else min(gap, 1)
        seconds.extend([watts] * held)
        seconds.extend([0.0] * (gap - held))
    if samples:
        seconds.append(samples[-1][1])
    return seconds


def power_bests(waypoints: Sequence[Mapping[str, Any]]) -> dict[int, int]:
    """Best average power for each standard duration the ride lasted.

    Args:
        waypoints: The ride's power stream waypoints.

    Returns:
        Watts (rounded) by duration in seconds; a duration longer than the ride, or a ride with no power, is absent.
    """
    seconds = per_second(waypoints)
    if not any(seconds):
        return {}
    totals = [0.0, *accumulate(seconds)]
    bests: dict[int, int] = {}
    for duration in power_bests_constants.POWER_BEST_DURATIONS_SECONDS:
        if duration > len(seconds):
            break
        best = max(totals[end] - totals[end - duration] for end in range(duration, len(totals)))
        bests[duration] = round(best / duration)
    return bests
