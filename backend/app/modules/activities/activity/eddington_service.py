"""Eddington number of the user's rides.

E is the largest number such that the user has ridden at least E kilometres
(or miles) on at least E separate days. Days are local calendar days and a day's
distance is the sum of its rides.
"""

import uuid
from collections.abc import Sequence
from typing import Literal

from sqlalchemy.orm import Session

import modules.activities.activity.constants as activity_constants
import modules.activities.activity.eddington_schema as eddington_schema
import modules.activities.activity.summary_crud as activity_summary_crud

_METERS = {"km": 1000.0, "mi": 1609.344}
#: How far past E the "days at least n" curve is returned, for the chart.
_CURVE_MARGIN = 20


def eddington(day_distances: Sequence[float]) -> int:
    """The Eddington number of daily distances already in the counting unit."""
    ordered = sorted(day_distances, reverse=True)
    number = 0
    for index, distance in enumerate(ordered, start=1):
        if distance >= index:
            number = index
        else:
            break
    return number


def _score(day_meters: Sequence[float], unit: Literal["km", "mi"]) -> eddington_schema.EddingtonScore:
    distances = [m / _METERS[unit] for m in day_meters]
    number = eddington(distances)
    target = number + 1
    at_target = sum(1 for d in distances if d >= target)
    top = max(distances, default=0.0)
    span = max(number + _CURVE_MARGIN, 1)
    span = min(span, int(top) + 1) if top else 0
    return eddington_schema.EddingtonScore(
        unit=unit,
        number=number,
        next_target=target,
        days_at_next=at_target,
        days_needed=max(target - at_target, 0),
        days_at_least=[sum(1 for d in distances if d >= n) for n in range(1, span + 1)],
    )


def build_eddington(
    user_id: uuid.UUID,
    db: Session,
    *,
    activity_type: activity_constants.ActivityType | None = None,
) -> eddington_schema.EddingtonResponse:
    """Eddington numbers in kilometres and miles over all the user's ride days."""
    day_meters = activity_summary_crud.get_daily_distances(user_id, db, activity_type=activity_type)
    return eddington_schema.EddingtonResponse(
        ride_days=len(day_meters),
        km=_score(day_meters, "km"),
        mi=_score(day_meters, "mi"),
    )
