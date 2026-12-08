"""Best average power over fixed durations from a power stream. Pure: no I/O."""

import math
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from itertools import accumulate, pairwise
from typing import Any

import modules.activities.activity_power_bests.constants as power_bests_constants


def _samples(waypoints: Sequence[Mapping[str, Any]]) -> list[tuple[float, float]]:
    """The stream's ``(seconds since the first sample, watts)`` pairs, in time order, skipping unreadable ones.

    Accepts both ISO 8601 timestamp strings (FIT/GPX/TCX) and numeric relative seconds (Strava streams).
    """
    dt_points: list[tuple[datetime, float]] = []
    num_points: list[tuple[float, float]] = []
    for waypoint in waypoints:
        time, power = waypoint.get("time"), waypoint.get("power")
        if isinstance(power, bool) or not isinstance(power, int | float) or not math.isfinite(power):
            continue
        watts = max(float(power), 0.0)
        if isinstance(time, bool):
            continue
        if isinstance(time, int | float):
            if math.isfinite(time):
                num_points.append((float(time), watts))
        elif isinstance(time, str):
            try:
                parsed = datetime.fromisoformat(time)
            except ValueError:
                continue
            parsed = parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)
            dt_points.append((parsed, watts))
    if dt_points and len(dt_points) >= len(num_points):
        dt_points.sort(key=lambda point: point[0])
        start = dt_points[0][0]
        return [((at - start).total_seconds(), watts) for at, watts in dt_points]
    if num_points:
        num_points.sort(key=lambda point: point[0])
        start_num = num_points[0][0]
        return [(delta, watts) for at, watts in num_points if math.isfinite(delta := at - start_num)]
    return []


def per_second(waypoints: Sequence[Mapping[str, Any]]) -> list[float]:
    """Resample a power stream to one value per second.

    A sample holds until the next one; across a gap longer than
    :data:`~modules.activities.activity_power_bests.constants.MAX_SAMPLE_GAP_SECONDS` it holds for one second and
    the rest of the gap is zero, a stop. Abnormal stop gaps are clamped to
    :data:`~modules.activities.activity_power_bests.constants.MAX_STOP_GAP_FILL_SECONDS` and the total output length
    is bounded by :data:`~modules.activities.activity_power_bests.constants.MAX_RESAMPLED_SECONDS`.

    Args:
        waypoints: The stream's waypoints, each with ``time`` and ``power``.

    Returns:
        Watts for each second from the first sample to the last.
    """
    samples = _samples(waypoints)
    max_total = power_bests_constants.MAX_RESAMPLED_SECONDS
    max_stop_gap = power_bests_constants.MAX_STOP_GAP_FILL_SECONDS
    seconds: list[float] = []
    for (at, watts), (next_at, _) in pairwise(samples):
        remaining = max_total - len(seconds) - 1
        if remaining <= 0:
            break
        raw_gap = max(round(next_at) - round(at), 0)
        gap = min(raw_gap, max_stop_gap, remaining)
        held = gap if raw_gap <= power_bests_constants.MAX_SAMPLE_GAP_SECONDS else min(gap, 1)
        seconds.extend([watts] * held)
        seconds.extend([0.0] * (gap - held))
    if samples and len(seconds) < max_total:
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
