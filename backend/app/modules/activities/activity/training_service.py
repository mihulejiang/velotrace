"""Training load (fitness, fatigue and form) and all-time ride records.

A ride's load is in TSS points: 100 is an hour at threshold. A ride with normalized power and a rider with an FTP
gets the power TSS; otherwise a ride with average heart rate and a rider with a maximum heart rate gets the Banister
TRIMP scaled so an hour at threshold heart rate is 100 too. The load is computed when read, against the rider's
current FTP and heart-rate range, so changing either recomputes the whole history the same way.

Fitness and fatigue are exponentially weighted averages of the daily load over 42 and 7 days; form is the previous
day's fitness minus fatigue.
"""

import math
import uuid
from collections import defaultdict
from collections.abc import Callable
from datetime import date, timedelta

from sqlalchemy.orm import Session

import core.exceptions as core_exceptions
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.training_crud as training_crud
import modules.activities.activity.training_schema as training_schema
import modules.activities.heart_rate_computation as activities_heart_rate_computation
import modules.health.health_sleep.integration_service as health_sleep_integration
import modules.users.users.integration_service as users_integration

_Source = activity_constants.TrainingLoadSource
_Record = training_schema.PersonalRecord
#: Default window of the training-load chart, in days.
_DEFAULT_WINDOW_DAYS = 90


def _trimp(minutes: float, reserve: float) -> float:
    """Banister TRIMP of ``minutes`` at a heart-rate reserve fraction."""
    return minutes * reserve * 0.64 * math.exp(1.92 * reserve)


def ride_load(
    ride: activity_contracts.ActivityTrainingRef,
    *,
    ftp: int | None,
    max_hr: int | None,
    resting_hr: int,
) -> tuple[float, float | None, activity_constants.TrainingLoadSource] | None:
    """Training load of one ride, preferring power over heart rate.

    Args:
        ride: The ride.
        ftp: The rider's FTP in watts.
        max_hr: The rider's maximum heart rate in bpm.
        resting_hr: The rider's resting heart rate in bpm.

    Returns:
        ``(load, intensity_factor, source)``, or ``None`` when the ride or the rider lacks what either method needs.
    """
    if ride.timer_seconds <= 0:
        return None
    if ftp and ride.normalized_power:
        intensity = ride.normalized_power / ftp
        # Keep full intensity for load. Scale the integer numerator before division to preserve exact half ties.
        reported_intensity = round(ride.normalized_power * 100 / ftp) / 100
        return ride.timer_seconds / 3600 * intensity * intensity * 100, reported_intensity, _Source.POWER
    if max_hr and ride.average_hr and max_hr > resting_hr:
        span = max_hr - resting_hr
        threshold_bpm = activity_constants.THRESHOLD_HEART_RATE_SHARE * max_hr - resting_hr
        if threshold_bpm <= 0:
            return None
        threshold = threshold_bpm / span
        threshold_trimp = _trimp(60, threshold)
        if threshold_trimp <= 0:
            return None
        reserve = min(max(ride.average_hr - resting_hr, 0) / span, 1.0)
        return 100 * _trimp(ride.timer_seconds / 60, reserve) / threshold_trimp, None, _Source.HEART_RATE
    return None


def daily_loads(loads: dict[date, float], start: date, end: date) -> list[training_schema.TrainingLoadDay]:
    """Fitness, fatigue and form for each day from ``start`` to ``end``, from every day's load before then.

    Args:
        loads: Load per local day, including days before ``start`` that warm the averages up.
        start: First day to return.
        end: Last day to return.

    Returns:
        One entry per day, oldest first.
    """
    first = min([start, *loads])
    fitness = fatigue = 0.0
    days: list[training_schema.TrainingLoadDay] = []
    day = first
    while day <= end:
        load = loads.get(day, 0.0)
        form = fitness - fatigue
        fitness += (load - fitness) / activity_constants.TRAINING_FITNESS_DAYS
        fatigue += (load - fatigue) / activity_constants.TRAINING_FATIGUE_DAYS
        if day >= start:
            days.append(
                training_schema.TrainingLoadDay(
                    date=day,
                    load=round(load * 10) / 10,
                    fitness=round(fitness * 10) / 10,
                    fatigue=round(fatigue * 10) / 10,
                    form=round(form * 10) / 10,
                )
            )
        day += timedelta(days=1)
    return days


def build_training_load(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
) -> training_schema.TrainingLoadResponse:
    """The caller's training load over a window of local days.

    Args:
        user_id: The rider.
        db: Database session.
        start_date: First day; defaults to 90 days before ``end_date``.
        end_date: Last day; defaults to the rider's today.

    Returns:
        The daily chart and the window's rides with their loads.

    Raises:
        InvalidInputError: When the window is longer than the chart allows.
    """
    today = users_integration.local_today(user_id, db)
    end = end_date or today
    start = start_date or end - timedelta(days=_DEFAULT_WINDOW_DAYS - 1)
    if (end - start).days + 1 > activity_constants.MAX_TRAINING_LOAD_WINDOW_DAYS:
        raise core_exceptions.InvalidInputError(
            f"The window may span at most {activity_constants.MAX_TRAINING_LOAD_WINDOW_DAYS} days"
        )

    user = users_integration.require_user(user_id, db)
    max_hr = user.max_heart_rate
    if not max_hr and user.birthdate is not None:
        max_hr = activities_heart_rate_computation.estimate_max_heart_rate(user.birthdate, today)
    # Keep a historical ride's references independent of the requested chart window.
    since = today - timedelta(days=activity_constants.RESTING_HEART_RATE_LOOKBACK_DAYS - 1)
    measured_rhr = health_sleep_integration.get_latest_resting_heart_rate(user_id, since, today, db)
    resting_hr = measured_rhr or activity_constants.DEFAULT_RESTING_HEART_RATE

    warmup_start = start - timedelta(days=activity_constants.TRAINING_LOAD_WARMUP_DAYS)
    loads: dict[date, float] = defaultdict(float)
    rides: list[training_schema.TrainingLoadRide] = []
    without_load = 0
    for ride in training_crud.get_training_refs(user_id, warmup_start, end, db):
        computed = ride_load(ride, ftp=user.ftp, max_hr=max_hr, resting_hr=resting_hr)
        if computed is None:
            without_load += ride.local_date >= start
            continue
        load, intensity, source = computed
        loads[ride.local_date] += load
        if ride.local_date >= start:
            rides.append(
                training_schema.TrainingLoadRide(
                    activity_id=ride.id,
                    name=ride.name,
                    date=ride.local_date,
                    load=round(load * 10) / 10,
                    intensity_factor=intensity,
                    source=source,
                )
            )

    return training_schema.TrainingLoadResponse(
        start_date=start,
        end_date=end,
        ftp_watts=user.ftp,
        max_heart_rate_bpm=max_hr,
        max_heart_rate_estimated=not user.max_heart_rate and max_hr is not None,
        resting_heart_rate_bpm=resting_hr,
        has_measured_resting_heart_rate=measured_rhr is not None,
        rides_without_load=without_load,
        days=daily_loads(loads, start, end),
        rides=rides,
    )


def build_personal_records(user_id: uuid.UUID, db: Session) -> training_schema.PersonalRecordsResponse:
    """The caller's all-time longest, highest-climbing and longest-moving ride.

    Args:
        user_id: The rider.
        db: Database session.

    Returns:
        The record rides.
    """
    refs = training_crud.get_record_refs(user_id, db)

    def record(key: str, value: Callable[[activity_contracts.ActivityTrainingRef], float]) -> _Record | None:
        ride = refs.get(key)
        if ride is None:
            return None
        return _Record(activity_id=ride.id, name=ride.name, date=ride.local_date, value=value(ride))

    return training_schema.PersonalRecordsResponse(
        longest_distance=record("distance", lambda ride: float(ride.distance_m)),
        most_elevation_gain=record("elevation_gain", lambda ride: float(ride.elevation_gain_m or 0)),
        longest_moving_time=record("moving_time", lambda ride: ride.timer_seconds),
    )
