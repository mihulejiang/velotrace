"""Pydantic schemas for training load and personal records."""

import uuid
from datetime import date

from pydantic import BaseModel, ConfigDict, Field

import modules.activities.activity.constants as activity_constants


class TrainingLoadDay(BaseModel):
    """One day of the training-load chart.

    Attributes:
        date: The local calendar day.
        load: Training load ridden that day, in TSS points.
        fitness: Chronic training load (42-day average of the daily load) at the end of the day.
        fatigue: Acute training load (7-day average of the daily load) at the end of the day.
        form: Fitness minus fatigue at the end of the previous day: how fresh the rider starts the day.
    """

    date: date
    load: float = Field(..., description="Training load ridden that day, in TSS points")
    fitness: float = Field(..., description="Chronic training load at the end of the day, in TSS points per day")
    fatigue: float = Field(..., description="Acute training load at the end of the day, in TSS points per day")
    form: float = Field(..., description="Fitness minus fatigue at the start of the day, in TSS points per day")

    model_config = ConfigDict(extra="forbid")


class TrainingLoadRide(BaseModel):
    """The training load of one ride.

    Attributes:
        activity_id: The ride.
        name: The ride's name.
        date: The ride's local start date.
        load: The ride's training load, in TSS points.
        intensity_factor: Normalized power over FTP, for a load computed from power.
        source: What the load was computed from.
    """

    activity_id: uuid.UUID
    name: str | None = None
    date: date
    load: float = Field(..., description="Training load of the ride, in TSS points")
    intensity_factor: float | None = Field(
        default=None, description="Normalized power divided by FTP (a ratio), when the load comes from power"
    )
    source: activity_constants.TrainingLoadSource

    model_config = ConfigDict(extra="forbid")


class TrainingLoadResponse(BaseModel):
    """The caller's training load over a window, with the references it was computed against.

    Attributes:
        start_date: First day of the window.
        end_date: Last day of the window.
        ftp_watts: The rider's FTP, which power-based loads are computed against.
        max_heart_rate_bpm: The rider's maximum heart rate, which heart-rate-based loads are computed against.
        max_heart_rate_estimated: Whether the maximum was estimated from the rider's age.
        resting_heart_rate_bpm: The resting heart rate used for heart-rate-based loads.
        has_measured_resting_heart_rate: Whether that resting heart rate comes from a sleep record.
        rides_without_load: Rides in the window with neither power and an FTP nor heart rate and a maximum.
        days: One entry per day of the window, oldest first.
        rides: The window's rides with a load, oldest first.
    """

    start_date: date
    end_date: date
    ftp_watts: int | None = Field(default=None, description="FTP in watts")
    max_heart_rate_bpm: int | None = Field(default=None, description="Maximum heart rate in bpm")
    max_heart_rate_estimated: bool = Field(default=False, description="Maximum estimated as 220 minus age in years")
    resting_heart_rate_bpm: int = Field(..., description="Resting heart rate in bpm")
    has_measured_resting_heart_rate: bool
    rides_without_load: int = Field(default=0, description="Count of rides in the window without a load")
    days: list[TrainingLoadDay] = Field(default_factory=list)
    rides: list[TrainingLoadRide] = Field(default_factory=list)

    model_config = ConfigDict(extra="forbid")


class PersonalRecord(BaseModel):
    """The ride that holds one record.

    Attributes:
        activity_id: The ride.
        name: The ride's name.
        date: The ride's local start date.
        value: The record value, in the unit its field states.
    """

    activity_id: uuid.UUID
    name: str | None = None
    date: date
    value: float = Field(..., description="Record value, in the unit the enclosing field states")

    model_config = ConfigDict(extra="forbid")


class PersonalRecordsResponse(BaseModel):
    """The caller's all-time ride records; a record no ride has a value for is ``null``.

    Attributes:
        longest_distance: Longest ride, value in metres.
        most_elevation_gain: Ride with the most climbing, value in metres.
        longest_moving_time: Ride with the longest moving time, value in seconds.
    """

    longest_distance: PersonalRecord | None = Field(default=None, description="Longest ride; value in metres")
    most_elevation_gain: PersonalRecord | None = Field(
        default=None, description="Ride with the most climbing; value in metres"
    )
    longest_moving_time: PersonalRecord | None = Field(
        default=None, description="Ride with the longest moving time; value in seconds"
    )

    model_config = ConfigDict(extra="forbid")
