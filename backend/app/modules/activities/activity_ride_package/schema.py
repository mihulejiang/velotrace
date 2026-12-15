"""Pydantic schemas for the ride package."""

import uuid
from datetime import datetime
from typing import Final, Literal

from pydantic import BaseModel, Field

import modules.activities.activity.constants as activity_constants

#: The package's format name, so a consumer can tell it from any other JSON it is handed.
RIDE_PACKAGE_FORMAT: Final = "velotrace.ride-package"
#: Bumped when a field is removed or changes meaning; adding a field keeps the version.
RIDE_PACKAGE_VERSION: Final = 1


class RidePackageActivity(BaseModel):
    """The ride a package describes, including what the owner hides from others.

    Attributes:
        id: The activity identifier.
        name: The activity name.
        activity_type: The activity type.
        start_time: When the ride started, in UTC.
        end_time: When the ride ended, in UTC.
        timezone: The IANA time zone the ride was recorded in.
        distance_m: Total distance.
        elevation_gain_m: Total elevation gain.
        elapsed_time_s: Wall-clock duration.
        moving_time_s: Active timer duration.
        average_speed_mps: Average speed.
        average_hr_bpm: Average heart rate.
        average_power_w: Average power.
        hide_start_time: Whether ride and sample times are hidden from others.
        hide_location: Whether the ride's time zone is hidden.
        hide_map: Whether the route coordinates are hidden.
        hide_hr: Whether heart rate and the rider's maximum heart rate are hidden.
        hide_power: Whether power and the rider's FTP are hidden.
        hide_cadence: Whether cadence is hidden.
        hide_elevation: Whether elevation is hidden.
        hide_speed: Whether speed is hidden.
    """

    id: uuid.UUID = Field(description="Activity identifier")
    name: str = Field(description="Ride name")
    activity_type: activity_constants.ActivityType = Field(description="Sport recorded for the activity")
    start_time: datetime | None = Field(default=None, description="When the ride started, in UTC")
    end_time: datetime | None = Field(default=None, description="When the ride ended, in UTC")
    timezone: str | None = Field(default=None, description="IANA time zone the ride was recorded in")
    distance_m: int = Field(ge=0, description="Total distance in meters")
    elevation_gain_m: int | None = Field(default=None, description="Total elevation gain in meters")
    elapsed_time_s: float | None = Field(default=None, ge=0, description="Wall-clock duration in seconds")
    moving_time_s: float | None = Field(default=None, ge=0, description="Active timer duration in seconds")
    average_speed_mps: float | None = Field(default=None, description="Average speed in meters per second")
    average_hr_bpm: int | None = Field(default=None, description="Average heart rate in beats per minute")
    average_power_w: int | None = Field(default=None, description="Average power in watts")
    hide_start_time: bool = Field(
        default=False, description="Whether the owner hides ride and sample times from others"
    )
    hide_location: bool = Field(default=False, description="Whether the owner hides the ride's time zone from others")
    hide_map: bool = Field(default=False, description="Whether the owner hides route coordinates from others")
    hide_hr: bool = Field(default=False, description="Whether the owner hides heart rate and maximum HR from others")
    hide_power: bool = Field(default=False, description="Whether the owner hides power and FTP from others")
    hide_cadence: bool = Field(default=False, description="Whether the owner hides cadence from others")
    hide_elevation: bool = Field(default=False, description="Whether the owner hides elevation from others")
    hide_speed: bool = Field(default=False, description="Whether the owner hides speed from others")


class RidePackageAthlete(BaseModel):
    """The rider's physiological references when known, so downstream tools avoid hardcoded defaults.

    Attributes:
        ftp: Functional threshold power in watts.
        max_heart_rate: Maximum heart rate in beats per minute.
        weight_kg: Body weight in kilograms.
    """

    ftp: int | None = Field(default=None, description="Functional threshold power in watts")
    max_heart_rate: int | None = Field(default=None, description="Maximum heart rate in beats per minute")
    weight_kg: float | None = Field(default=None, description="Body weight in kilograms")


class RidePackagePoint(BaseModel):
    """One sample of the merged track: every stream's value at one moment, absent where a stream has none.

    Attributes:
        time: When the sample was taken, in UTC.
        lat: Latitude.
        lon: Longitude.
        elevation_m: Elevation.
        speed_mps: Speed.
        heart_rate_bpm: Heart rate.
        power_w: Power.
        cadence_rpm: Cadence.
        temperature_c: Ambient temperature.
    """

    time: datetime = Field(description="When the sample was taken, in UTC")
    lat: float | None = Field(default=None, description="Latitude in decimal degrees (WGS 84)")
    lon: float | None = Field(default=None, description="Longitude in decimal degrees (WGS 84)")
    elevation_m: float | None = Field(default=None, description="Elevation in meters")
    speed_mps: float | None = Field(default=None, description="Speed in meters per second")
    heart_rate_bpm: float | None = Field(default=None, description="Heart rate in beats per minute")
    power_w: float | None = Field(default=None, description="Power in watts")
    cadence_rpm: float | None = Field(default=None, description="Cadence in revolutions per minute")
    temperature_c: float | None = Field(default=None, description="Temperature in degrees Celsius")


class RidePackage(BaseModel):
    """A ride's summary and merged track, in a versioned format an outside tool can rely on.

    Attributes:
        format: Always ``velotrace.ride-package``.
        format_version: The format version.
        web_url: Where the ride opens in VeloTrace.
        activity: The ride.
        athlete: The rider's physiological references (FTP, max HR, weight) when known.
        points: The merged track, oldest first.
    """

    format: Literal["velotrace.ride-package"] = Field(default=RIDE_PACKAGE_FORMAT, description="Ride package format")
    format_version: Literal[1] = Field(default=RIDE_PACKAGE_VERSION, description="Format version")
    web_url: str = Field(description="Where the ride opens in VeloTrace")
    activity: RidePackageActivity = Field(description="Ride summary and privacy settings")
    athlete: RidePackageAthlete | None = Field(
        default=None,
        description="Rider physiological references (FTP, max HR, weight) when available",
    )
    points: list[RidePackagePoint] = Field(description="Merged track samples in chronological order")
