"""Time and sampling conventions shared by import, GPS geometry and sensor streams."""

import datetime
import math
import statistics

import core.timezone as core_timezone

# Minimum gap in seconds between two consecutive trackpoints that counts as a
# recording pause. GPS devices record every 1-5 s (smart recording modes
# occasionally stretch further), so 15 s tolerates dropped fixes while real
# pauses (issue #571) are typically well above it. Gaps strictly greater than
# the pause threshold are excluded from timer time and from the distance
# accumulated across the gap.
PAUSE_DETECTION_THRESHOLD_SECONDS: float = 15.0

# Sparse tracks (e.g. 30 s or 60 s battery-saving recording) sample above the
# minimum, so the pause threshold is this many times the track's median
# sampling interval when that is larger. Below the minimum gap count a median
# cannot tell sparse sampling from a pause, so the minimum threshold applies.
PAUSE_DETECTION_SAMPLING_FACTOR: float = 3.0
PAUSE_DETECTION_MIN_GAPS_FOR_MEDIAN: int = 3


def sample_seconds(value: object) -> float | None:
    """Read UTC sample times or numeric Strava offsets in seconds."""
    if isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value):
        return float(value)
    if isinstance(value, str | datetime.datetime):
        try:
            return core_timezone.to_utc_aware(value).timestamp()
        except (ValueError, OverflowError):
            return None
    return None


def pause_threshold(gaps: list[float]) -> float:
    """Return the gap in seconds beyond which adjacent fixes belong to different runs."""
    positive_gaps = [gap for gap in gaps if gap > 0]
    if len(positive_gaps) < PAUSE_DETECTION_MIN_GAPS_FOR_MEDIAN:
        return PAUSE_DETECTION_THRESHOLD_SECONDS
    return max(
        PAUSE_DETECTION_THRESHOLD_SECONDS,
        PAUSE_DETECTION_SAMPLING_FACTOR * statistics.median(positive_gaps),
    )
