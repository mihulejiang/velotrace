"""Pydantic schemas for the Eddington number."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class EddingtonScore(BaseModel):
    """The Eddington number in one unit.

    Attributes:
        unit: ``km`` or ``mi``.
        number: E: days with at least E units ridden number at least E.
        next_target: E + 1.
        days_at_next: Days already at or above ``next_target``.
        days_needed: More such days needed to reach ``next_target``.
        days_at_least: Days with at least n units ridden, for n = 1, 2, … (index 0 is n = 1).
    """

    unit: Literal["km", "mi"] = Field(..., description="Distance unit of this score")
    number: int = Field(..., description="Eddington number")
    next_target: int = Field(..., description="The next Eddington number")
    days_at_next: int = Field(..., description="Days already at or above the next target")
    days_needed: int = Field(..., description="More days needed to reach the next target")
    days_at_least: list[int] = Field(default_factory=list, description="Days with at least n units, n from 1")

    model_config = ConfigDict(extra="forbid")


class EddingtonResponse(BaseModel):
    """The Eddington number of the user's rides in kilometres and miles.

    Attributes:
        ride_days: Local calendar days with at least one ride.
        km: Score in kilometres.
        mi: Score in miles.
    """

    ride_days: int = Field(default=0, description="Days with at least one ride")
    km: EddingtonScore = Field(..., description="Score in kilometres")
    mi: EddingtonScore = Field(..., description="Score in miles")

    model_config = ConfigDict(extra="forbid")
