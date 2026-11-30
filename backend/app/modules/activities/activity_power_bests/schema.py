"""Pydantic schemas for power curves."""

import uuid
from datetime import date

from pydantic import BaseModel, ConfigDict, Field


class PowerBest(BaseModel):
    """A ride's best average power over one duration.

    Attributes:
        duration_seconds: The duration.
        watts: Best average power held for it.
    """

    duration_seconds: int = Field(..., description="Duration in seconds")
    watts: int = Field(..., description="Best average power over the duration, in watts")

    model_config = ConfigDict(extra="forbid")


class ActivityPowerCurve(BaseModel):
    """One ride's power curve.

    Attributes:
        points: Best average power per standard duration the ride lasted, shortest first; empty when the ride has
            no power, its power is hidden from the caller, or it is not computed yet.
    """

    points: list[PowerBest] = Field(default_factory=list)

    model_config = ConfigDict(extra="forbid")


class PowerCurvePoint(BaseModel):
    """The best average power over one duration across a window of rides, and the ride that set it.

    Attributes:
        duration_seconds: The duration.
        watts: Best average power held for it.
        activity_id: The ride that set it.
        name: That ride's name.
        date: That ride's local start date.
    """

    duration_seconds: int = Field(..., description="Duration in seconds")
    watts: int = Field(..., description="Best average power over the duration, in watts")
    activity_id: uuid.UUID
    name: str | None = None
    date: date

    model_config = ConfigDict(extra="forbid")


class PowerCurveResponse(BaseModel):
    """The caller's power curve over a window of local dates.

    Attributes:
        start_date: First day of the window, or ``null`` for all time.
        end_date: Last day of the window.
        rides_with_power: Rides in the window whose power curve is known.
        points: Best average power per standard duration, shortest first.
    """

    start_date: date | None = None
    end_date: date
    rides_with_power: int = Field(default=0, description="Count of rides in the window with a power curve")
    points: list[PowerCurvePoint] = Field(default_factory=list)

    model_config = ConfigDict(extra="forbid")
