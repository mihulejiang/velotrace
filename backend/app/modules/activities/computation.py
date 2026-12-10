"""Pure activity metric computations, published by the activities module.

Turn raw waypoint streams into activity metrics (speed, elevation, pace,
averages, normalized power). Side-effect-free: no network, database or
filesystem I/O, and no import of any other module.

Module-level rather than inside a sub-package because two different consumers
need them — the file parsers and the Strava adapter — and the Strava one is
outside this module. Living in ``activity_file_import`` made
that a reach into a package whose whole contract is "parsers only"; living here
says the activities namespace publishes its metric maths alongside its explicit
composition and contributor surfaces.
"""

import math
import statistics
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from itertools import accumulate, pairwise
from statistics import mean
from typing import Any

from geopy.distance import geodesic

import modules.activities.activity_streams.contracts as activity_streams_contracts


def _elapsed_seconds(start: datetime, end: datetime) -> float:
    """Return real elapsed seconds between two timestamps.

    Both bounds are converted to UTC first. Subtracting them as-is is not enough:
    when two aware datetimes share a ``tzinfo`` **object**, Python documents that
    the offsets are ignored and the result is a plain wall-clock difference — so
    an activity spanning a DST transition reported an hour more (or less) than it
    actually took. Naive inputs are assumed UTC, which is the convention every
    parser writes timestamps in.

    Args:
        start: Start timestamp.
        end: End timestamp.

    Returns:
        Elapsed seconds.
    """
    if start.tzinfo is None:
        start = start.replace(tzinfo=UTC)
    if end.tzinfo is None:
        end = end.replace(tzinfo=UTC)
    return (end.astimezone(UTC) - start.astimezone(UTC)).total_seconds()


def calculate_instant_speed(
    prev_time: datetime | None,
    waypoint_time: datetime,
    latitude: float,
    longitude: float,
    prev_latitude: float | None,
    prev_longitude: float | None,
) -> float:
    """Compute m/s speed between two GPS waypoints.

    Args:
        prev_time: Previous waypoint timestamp; ``None`` returns 0.
        waypoint_time: Current waypoint timestamp.
        latitude: Current latitude (decimal degrees).
        longitude: Current longitude (decimal degrees).
        prev_latitude: Previous latitude (decimal degrees).
        prev_longitude: Previous longitude (decimal degrees).

    Returns:
        Instantaneous speed in m/s, or 0 when the time delta is
        non-positive or ``prev_time`` is missing. Deltas shorter than one
        second count as one second so near-simultaneous fixes cannot inflate
        the speed.
    """
    if prev_time is None or prev_latitude is None or prev_longitude is None:
        return 0

    time_difference = (waypoint_time - prev_time).total_seconds()

    if time_difference <= 0:
        return 0

    distance = geodesic(
        (prev_latitude, prev_longitude),
        (latitude, longitude),
    ).meters
    return distance / max(time_difference, 1)


ELEVATION_MEDIAN_WINDOW = 9
ELEVATION_AVG_WINDOW = 21
ELEVATION_THRESHOLD = 0.1


def _median_filter(values: list[float], window_size: int) -> list[float]:
    """Smooth a series with a centred sliding median.

    Args:
        values: Samples to smooth.
        window_size: Window width; below 2 returns a copy.

    Returns:
        The filtered series, the same length as the input.
    """
    if window_size < 2:
        return values[:]
    half = window_size // 2
    n = len(values)
    return [statistics.median(values[max(0, i - half) : min(n, i + half + 1)]) for i in range(n)]


def _moving_average(values: list[float], window_size: int) -> list[float]:
    """Smooth a series with a centred sliding mean.

    Args:
        values: Samples to smooth.
        window_size: Window width; below 2 returns a copy.

    Returns:
        The smoothed series, the same length as the input.
    """
    if window_size < 2:
        return values[:]
    half = window_size // 2
    n = len(values)
    return [statistics.mean(values[max(0, i - half) : min(n, i + half + 1)]) for i in range(n)]


def _sample_interval_seconds(waypoints: Sequence[Mapping[str, Any]]) -> float:
    """Return the median spacing between waypoints in seconds.

    The smoothing windows are tuned for 1 s recording. Devices in smart-recording
    mode log a point every few seconds, so a fixed point count would average
    minutes of terrain and flatten real climbs.

    Args:
        waypoints: Samples with a ``time`` key (``YYYY-MM-DDTHH:MM:SS`` or datetime).

    Returns:
        The median positive spacing in seconds, or 1.0 when times are missing,
        unparseable or not increasing (keeps the per-point behaviour).
    """
    try:
        times = [
            waypoint["time"] if isinstance(waypoint["time"], datetime) else datetime.fromisoformat(waypoint["time"])
            for waypoint in waypoints
        ]
    except (KeyError, TypeError, ValueError):
        return 1.0
    gaps = [(current - previous).total_seconds() for previous, current in pairwise(times)]
    gaps = [gap for gap in gaps if gap > 0]
    if not gaps:
        return 1.0
    return max(1.0, statistics.median(gaps))


def _window_for_interval(window_size: int, interval_seconds: float) -> int:
    """Convert a window tuned for 1 s samples to a point count at ``interval_seconds``.

    Args:
        window_size: Window width in points at 1 s recording.
        interval_seconds: Median sample spacing in seconds.

    Returns:
        An odd point count covering about the same time span, at least 1.
    """
    if window_size < 2 or interval_seconds <= 1.0:
        return window_size
    points = max(1, round(window_size / interval_seconds))
    return points if points % 2 else points + 1


def _smooth_elevations(
    values: list[float],
    median_window: int,
    avg_window: int,
    interval_seconds: float = 1.0,
) -> list[float]:
    """Apply the median filter followed by the moving average.

    Args:
        values: Elevation samples in meters.
        median_window: Window size for the median pre-filter.
        avg_window: Window size for the moving-average smoother.
        interval_seconds: Median sample spacing; both windows are scaled to
            cover the same time span they cover at 1 s recording.

    Returns:
        The smoothed series, the same length as the input.
    """
    median_window = _window_for_interval(median_window, interval_seconds)
    avg_window = _window_for_interval(avg_window, interval_seconds)
    return _moving_average(_median_filter(values, median_window), avg_window)


def smooth_elevation_stream(
    elevations: Sequence[Mapping[str, Any]],
    median_window: int = ELEVATION_MEDIAN_WINDOW,
    avg_window: int = ELEVATION_AVG_WINDOW,
) -> Sequence[Mapping[str, Any]]:
    """Return an elevation stream with ``ele`` smoothed and other keys unchanged.

    Uses the same series that :func:`compute_elevation_gain_and_loss` sums, so the
    stored stream and the gain/loss agree. The whole stream is filtered at once,
    with windows scaled to the stream's sample spacing.

    Args:
        elevations: List of dicts with ``time`` and ``ele`` keys (meters).
        median_window: Window size for the median pre-filter.
        avg_window: Window size for the moving-average smoother.

    Returns:
        New list of dicts with smoothed ``ele``; the input unchanged if any
        ``ele`` value is missing or not numeric.
    """
    try:
        values = [float(waypoint["ele"]) for waypoint in elevations]
    except (ValueError, KeyError, TypeError):
        return elevations
    smoothed = _smooth_elevations(values, median_window, avg_window, _sample_interval_seconds(elevations))
    return [{**waypoint, "ele": ele} for waypoint, ele in zip(elevations, smoothed, strict=True)]


def sum_elevation_deltas(
    elevations: Sequence[Mapping[str, Any]],
    threshold: float = ELEVATION_THRESHOLD,
) -> tuple[float, float]:
    """Sum per-step elevation deltas above ``threshold``.

    Expects an already-smoothed series and applies no smoothing itself. Laps
    slice the stream smoothed once by :func:`smooth_elevation_stream`:
    re-smoothing each slice clips gain at every lap boundary through filter
    edge effects, so per-lap sums would no longer partition the activity total.

    Args:
        elevations: List of dicts with an ``ele`` key (meters).
        threshold: Minimum |delta| (m) counted toward gain/loss.

    Returns:
        Tuple of (gain_m, loss_m); (0.0, 0.0) for empty input.
    """
    total_gain = 0.0
    total_loss = 0.0
    for previous, current in pairwise(elevations):
        diff = current["ele"] - previous["ele"]
        if diff > threshold:
            total_gain += diff
        elif diff < -threshold:
            total_loss -= diff
    return total_gain, total_loss


def compute_elevation_gain_and_loss(
    elevations: Sequence[Mapping[str, Any]],
    median_window: int = ELEVATION_MEDIAN_WINDOW,
    avg_window: int = ELEVATION_AVG_WINDOW,
    threshold: float = ELEVATION_THRESHOLD,
) -> tuple[float, float] | tuple[None, None]:
    """Compute total elevation gain/loss in meters from waypoints.

    Applies a median filter then a moving-average smoother before
    summing per-step deltas above ``threshold``. Windows are scaled to the
    stream's sample spacing when the waypoints carry ``time``.

    Args:
        elevations: List of dicts with an ``ele`` key (meters).
        median_window: Window size for the median pre-filter.
        avg_window: Window size for the moving-average smoother.
        threshold: Minimum |delta| (m) counted toward gain/loss.

    Returns:
        Tuple of (gain_m, loss_m); (0.0, 0.0) for a flat stream, and
        (None, None) when the stream is empty or holds no valid values.
    """
    try:
        values = [float(waypoint["ele"]) for waypoint in elevations]
    except (ValueError, KeyError, TypeError):
        return None, None
    if not values:
        return None, None

    filtered = _smooth_elevations(values, median_window, avg_window, _sample_interval_seconds(elevations))
    return sum_elevation_deltas([{"ele": ele} for ele in filtered], threshold)


def calculate_pace(
    distance: float,
    first_waypoint_time: datetime,
    last_waypoint_time: datetime,
) -> float:
    """Compute average pace (seconds per meter).

    Args:
        distance: Total distance in meters.
        first_waypoint_time: Datetime of the first waypoint.
        last_waypoint_time: Datetime of the last waypoint.

    Returns:
        Pace in s/m, or 0 when ``distance`` is 0.
    """
    # If the distance is 0, return 0
    if distance == 0:
        return 0

    total_time_in_seconds = _elapsed_seconds(first_waypoint_time, last_waypoint_time)

    # Calculate pace in seconds per meter
    pace_seconds_per_meter = total_time_in_seconds / distance

    # Return the pace
    return pace_seconds_per_meter


def calculate_pace_from_duration(
    distance: float,
    duration_seconds: float,
) -> float:
    """Compute average pace (seconds per meter) from an active duration.

    Mirrors the FIT importer semantics (pace = timer time / distance) so
    GPX/TCX imports exclude recording pauses from pace (issue #571).

    Args:
        distance: Total distance in meters.
        duration_seconds: Active (timer) time in seconds.

    Returns:
        Pace in s/m, or 0 when ``distance`` is 0 or the duration is not
        positive.
    """
    if distance == 0 or duration_seconds <= 0:
        return 0

    return duration_seconds / distance


def calculate_avg_and_max(
    data: Sequence[Mapping[str, Any]],
    stream_type: str,
    exclude_zeros: bool = False,
) -> tuple[float, float]:
    """Compute the mean and max of ``stream_type`` across waypoints.

    Zero values are always excluded when ``stream_type`` is ``"hr"`` because
    zero is not a physiologically valid heart rate — it is a sentinel emitted
    by sensors when they lose signal. Callers may also set ``exclude_zeros``
    explicitly for other stream types.

    Args:
        data: List of waypoint dicts.
        stream_type: Key to read from each waypoint.
        exclude_zeros: When ``True``, values equal to zero are excluded.
            Automatically ``True`` when ``stream_type`` is ``"hr"``.

    Returns:
        Tuple of (avg, max), or (0, 0) when no values are present.
    """
    try:
        entries = [
            (waypoint, float(waypoint[stream_type])) for waypoint in data if waypoint.get(stream_type) is not None
        ]
    except (ValueError, KeyError, TypeError):
        # If there are no valid values, return 0
        return 0, 0

    if not entries:
        return 0, 0

    # Resolve sample boundaries before dropping disconnections: the first 0 bpm
    # ends the previous reading even when the next valid sample is only seconds away.
    series = _series_1hz(entries)
    values = [value for _, value in entries]
    if exclude_zeros or stream_type == "hr":
        series = [value for value in series if value != 0]
        values = [value for value in values if value != 0]
    return (mean(series) if series else 0, max(values, default=0))


def calculate_robust_max(values: list[float], window: int = 5) -> float:
    """Return the maximum of the sliding-window medians of ``values``.

    A single GPS glitch never becomes the maximum because every candidate is the
    median of ``window`` consecutive samples. Only full windows are considered;
    the algorithm mirrors the mobile app so both report the same value.

    Args:
        values: Samples in chronological order.
        window: Number of consecutive samples per median.

    Returns:
        The robust maximum, the plain maximum when fewer than ``window``
        samples exist, or 0 when ``values`` is empty.
    """
    if not values:
        return 0
    if len(values) < window:
        return max(values)
    return max(statistics.median(values[i : i + window]) for i in range(len(values) - window + 1))


NP_ROLLING_WINDOW_SECONDS = 30
_SERIES_MAX_SAMPLE_GAP_SECONDS = 30
_SERIES_MAX_RESAMPLED_SECONDS = 48 * 3600


def _series_1hz(entries: list[tuple[Mapping[str, Any], float]]) -> list[float]:
    """Expand valid ``(waypoint, value)`` entries to a 1 Hz series when timed, or keep 1 Hz point spacing.

    Small gaps up to :data:`_SERIES_MAX_SAMPLE_GAP_SECONDS` hold the previous sample (smart recording);
    larger gaps (pauses or corrupted timestamps) hold for a single second so pauses neither deflate
    averages and Normalized Power nor allocate unbounded memory. Total resampled output is capped at
    :data:`_SERIES_MAX_RESAMPLED_SECONDS`.
    """
    fallback = [value for _, value in entries[:_SERIES_MAX_RESAMPLED_SECONDS]]
    dt_times: list[datetime] = []
    num_times: list[float] = []
    for waypoint, _ in entries:
        raw_time = waypoint.get("time")
        if raw_time is None or isinstance(raw_time, bool):
            return fallback
        if isinstance(raw_time, datetime):
            dt_times.append(raw_time.replace(tzinfo=UTC) if raw_time.tzinfo is None else raw_time.astimezone(UTC))
        elif isinstance(raw_time, int | float):
            if not math.isfinite(raw_time):
                return fallback
            num_times.append(float(raw_time))
        elif isinstance(raw_time, str):
            try:
                parsed = datetime.fromisoformat(raw_time)
            except ValueError:
                return fallback
            dt_times.append(parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC))
        else:
            return fallback

    if dt_times and num_times:
        return fallback

    if dt_times:
        ordered = sorted(zip(dt_times, (w for _, w in entries), strict=True), key=lambda item: item[0])
        start = ordered[0][0]
        timed = [((at - start).total_seconds(), watts) for at, watts in ordered]
    else:
        ordered_num = sorted(zip(num_times, (w for _, w in entries), strict=True), key=lambda item: item[0])
        start_num = ordered_num[0][0]
        timed = []
        for at, watts in ordered_num:
            delta = at - start_num
            if not math.isfinite(delta):
                return fallback
            timed.append((delta, watts))

    series: list[float] = []
    for (at, watts), (next_at, _) in pairwise(timed):
        remaining = _SERIES_MAX_RESAMPLED_SECONDS - len(series) - 1
        if remaining <= 0:
            break
        gap = max(round(next_at) - round(at), 0)
        if gap == 0:
            continue
        repeat = min(gap if gap <= _SERIES_MAX_SAMPLE_GAP_SECONDS else 1, remaining)
        series.extend([watts] * repeat)
    if timed and len(series) < _SERIES_MAX_RESAMPLED_SECONDS:
        series.append(timed[-1][1])
    return series


def calculate_np(data: Sequence[Mapping[str, Any]]) -> float:
    """Compute Coggan Normalized Power (NP) from power waypoints.

    Computes a 30-second rolling average over the 1 Hz power series, raises each rolling
    average to the fourth power, averages the fourth powers, and takes the fourth root.
    Streams shorter than 30 seconds fall back to the simple arithmetic mean.

    Args:
        data: List of waypoint dicts with a ``power`` key and optional ``time`` key.

    Returns:
        Normalized Power in watts, or 0 when no values are present.
    """
    entries: list[tuple[Mapping[str, Any], float]] = []
    try:
        for waypoint in data:
            raw_power = waypoint["power"]
            if raw_power is None or isinstance(raw_power, bool):
                continue
            watts = float(raw_power)
            if not math.isfinite(watts):
                continue
            entries.append((waypoint, max(watts, 0.0)))
    except (ValueError, KeyError, TypeError):
        return 0

    if not entries:
        return 0

    series = _series_1hz(entries)
    if not series:
        return 0

    if len(series) < NP_ROLLING_WINDOW_SECONDS:
        return sum(series) / len(series)

    totals = [0.0, *accumulate(series)]
    window = NP_ROLLING_WINDOW_SECONDS
    rolling = [(totals[end] - totals[end - window]) / window for end in range(window, len(totals))]
    avg_fourth_power = sum(p**4 for p in rolling) / len(rolling)
    return avg_fourth_power ** (1 / 4)


def double_running_cadence(cadence: float | None, fractional: float | None = 0.0) -> int | None:
    """Convert a single-leg running cadence (rpm) to steps per minute (spm).

    Importers call this for running activity types when the source format
    reports a per-leg rate (FIT, Strava, TCX, GPX).

    Args:
        cadence: Single-leg cadence, or ``None``.
        fractional: FIT ``fractional_cadence`` to fold in before doubling.

    Returns:
        ``round((cadence + fractional) * 2)``, or ``None`` when ``cadence`` is ``None``.
    """
    if cadence is None:
        return None
    return round((float(cadence) + float(fractional or 0.0)) * 2)


def double_cadence_waypoints(
    waypoints: list[activity_streams_contracts.CadenceWaypoint],
) -> list[activity_streams_contracts.CadenceWaypoint]:
    """Return cadence waypoints with every ``cad`` converted from rpm to spm.

    Waypoints whose ``cad`` is ``None`` are kept unchanged.

    Args:
        waypoints: Cadence waypoints (dicts with a ``cad`` key).

    Returns:
        New waypoint dicts with ``cad`` doubled and rounded.
    """
    return [{**wp, "cad": round(wp["cad"] * 2)} if wp.get("cad") is not None else wp for wp in waypoints]
