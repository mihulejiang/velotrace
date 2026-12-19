"""Heart-rate zone maths for activity streams.

Pure computation over samples and scalars: no session, no ORM, no other module.
The athlete's max heart rate arrives as the three values it is derived from
rather than as a user object. Taking ``users.schema.UserRead`` would make the
streams package depend on another module's *wire type* to read three fields, so
a change to what a user looks like on the API would change how heart-rate zones
are computed.
"""

import datetime
import math
from bisect import bisect_right
from typing import Annotated, Any, TypedDict

from pydantic import Field

import core.timezone as core_timezone
import modules.activities.heart_rate_computation as activities_heart_rate_computation
import modules.activities.track_computation as track_computation

_HR_ZONE_1_PERCENT: float = 0.6
_HR_ZONE_2_PERCENT: float = 0.7
_HR_ZONE_3_PERCENT: float = 0.8
_HR_ZONE_4_PERCENT: float = 0.9
_MAX_HR_GAP_SECONDS = 10


class HrZone(TypedDict):
    """One heart-rate zone of a breakdown.

    Attributes:
        percent: Percentage of timed heart-rate coverage, or of samples when untimed.
        hr: The zone's heart-rate range, e.g. ``"120 - 139"``.
        time_seconds: Covered seconds in the zone, capped by the activity timer.
    """

    percent: Annotated[float, Field(description="Share of covered heart-rate time, or of samples when untimed (0-100)")]
    hr: Annotated[str, Field(description="The zone's heart-rate range in beats per minute, such as 120 - 139")]
    time_seconds: Annotated[int, Field(description="Covered seconds in the zone, zero for untimed samples")]


class HrZoneBreakdown(TypedDict):
    """An activity's time in each of the five heart-rate zones."""

    zone_1: HrZone
    zone_2: HrZone
    zone_3: HrZone
    zone_4: HrZone
    zone_5: HrZone


def resolve_max_heart_rate(
    max_heart_rate: int | None,
    birthdate: datetime.date | None,
    timezone_name: str | None,
) -> int | None:
    """Resolve an athlete's max heart rate.

    Args:
        max_heart_rate: The stored max heart rate, if the athlete set one.
        birthdate: The athlete's date of birth, used for the age-derived
            fallback.
        timezone_name: The athlete's IANA timezone, or None to use the server's.

    Returns:
        The stored max HR, the age-derived value (220 - age), or None.
    """
    if max_heart_rate or birthdate is None:
        return max_heart_rate or None
    today = core_timezone.today_in(core_timezone.or_default(timezone_name))
    return activities_heart_rate_computation.estimate_max_heart_rate(birthdate, today)


def compute_hr_zone_breakdown_sync(
    waypoints: list[dict[str, Any]],
    max_heart_rate: int,
    total_timer_time: float | None,
) -> HrZoneBreakdown | None:
    """Compute the HR zone breakdown for a set of waypoints.

    Args:
        waypoints: Heart-rate samples with UTC timestamps or seconds from the start.
        max_heart_rate: The user's max heart rate.
        total_timer_time: Upper bound on covered seconds, if recorded.

    Returns:
        A dict of zone_1..zone_5 entries, or None if it cannot be computed.
    """
    if not waypoints or not isinstance(waypoints, list):
        return None

    zone_1 = max_heart_rate * _HR_ZONE_1_PERCENT
    zone_2 = max_heart_rate * _HR_ZONE_2_PERCENT
    zone_3 = max_heart_rate * _HR_ZONE_3_PERCENT
    zone_4 = max_heart_rate * _HR_ZONE_4_PERCENT

    thresholds = (zone_1, zone_2, zone_3, zone_4)
    samples: list[tuple[float, int | None, bool]] = []
    counts = [0] * 5
    for point in waypoints:
        hr = point.get("hr")
        zone = None
        if isinstance(hr, int | float) and not isinstance(hr, bool) and math.isfinite(hr) and hr > 0:
            zone = bisect_right(thresholds, hr)
            counts[zone] += 1
        at = track_computation.sample_seconds(point.get("time"))
        if at is not None:
            samples.append((at, zone, bool(point.get("segment_start"))))

    # Retain missing readings as interval boundaries. Equal timestamps give
    # zero weight to every reading except the last at that instant.
    samples.sort(key=lambda sample: sample[0])
    seconds = [0.0] * 5
    for i, (at, zone, _) in enumerate(samples):
        if zone is None:
            continue
        duration = 1.0
        if i + 1 < len(samples):
            following, _, new_segment = samples[i + 1]
            gap = following - at
            if gap <= _MAX_HR_GAP_SECONDS:
                duration = min(1.0, gap) if new_segment else gap
        seconds[zone] += duration

    covered = sum(seconds)
    weights = seconds if covered else counts
    total = sum(weights)
    if not total:
        return None

    # A timer can shorten coverage, never fill a dropout. Round cumulative
    # boundaries so the five integer durations still add up to coverage.
    limit = covered if total_timer_time is None else min(covered, max(0, total_timer_time))
    zone_percentages = [math.floor(weight * 10000 / total + 0.5) / 100 for weight in weights]
    zone_time_seconds: list[int] = []
    cumulative = 0.0
    previous = 0
    for weight in weights:
        cumulative += weight
        boundary = math.floor(cumulative * limit / total + 0.5)
        zone_time_seconds.append(boundary - previous)
        previous = boundary

    zone_hr = {
        "zone_1": f"< {math.ceil(zone_1)}",
        "zone_2": f"{math.ceil(zone_1)} - {math.ceil(zone_2) - 1}",
        "zone_3": f"{math.ceil(zone_2)} - {math.ceil(zone_3) - 1}",
        "zone_4": f"{math.ceil(zone_3)} - {math.ceil(zone_4) - 1}",
        "zone_5": f">= {math.ceil(zone_4)}",
    }

    return {
        "zone_1": {"percent": zone_percentages[0], "hr": zone_hr["zone_1"], "time_seconds": zone_time_seconds[0]},
        "zone_2": {"percent": zone_percentages[1], "hr": zone_hr["zone_2"], "time_seconds": zone_time_seconds[1]},
        "zone_3": {"percent": zone_percentages[2], "hr": zone_hr["zone_3"], "time_seconds": zone_time_seconds[2]},
        "zone_4": {"percent": zone_percentages[3], "hr": zone_hr["zone_4"], "time_seconds": zone_time_seconds[3]},
        "zone_5": {"percent": zone_percentages[4], "hr": zone_hr["zone_5"], "time_seconds": zone_time_seconds[4]},
    }
