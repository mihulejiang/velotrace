"""Pydantic schemas for activity heatmap responses."""

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

import modules.activities.activity.constants as activity_constants


class HeatmapActivityTrack(BaseModel):
    """One activity's metadata and simplified GPS track for heatmap rendering.

    Attributes:
        id: Activity identifier.
        name: Activity title.
        activity_type: Sport type.
        start_time: Activity start timestamp in UTC, if recorded.
        timezone: IANA timezone of the activity.
        distance: Distance in meters.
        elevation_gain: Elevation gain in meters, if recorded.
        total_timer_time: Active timer duration in seconds, if recorded.
        average_speed: Average speed in m/s, if recorded.
        average_hr: Average heart rate in bpm, if recorded.
        average_power: Average power in watts, if recorded.
        points: Ordered ``[longitude, latitude]`` pairs in WGS-84.
    """

    id: uuid.UUID = Field(..., description="Activity identifier")
    name: str = Field(..., description="Activity title")
    activity_type: activity_constants.ActivityType = Field(..., description="Activity sport type")
    start_time: datetime | None = Field(default=None, description="Activity start timestamp")
    timezone: str | None = Field(default=None, description="Activity IANA timezone")
    distance: float = Field(default=0.0, description="Total distance in meters")
    elevation_gain: float | None = Field(default=None, description="Elevation gain in meters")
    total_timer_time: float | None = Field(default=None, description="Active moving time in seconds")
    average_speed: float | None = Field(default=None, description="Average speed in m/s")
    average_hr: float | None = Field(default=None, description="Average heart rate in bpm")
    average_power: float | None = Field(default=None, description="Average power in watts")
    hidden_fields: list[str] = Field(default_factory=list, description="Activity hide flags applied to shared media")
    breaks: list[int] = Field(default_factory=list, description="Zero-based indices starting a new GPS segment")
    points: list[tuple[float, float]] = Field(
        default_factory=list,
        description="Ordered [longitude, latitude] coordinate pairs",
    )

    model_config = ConfigDict(extra="forbid")


class HeatmapResponse(BaseModel):
    """Aggregated GPS tracks and period totals for the authenticated user's heatmap.

    Attributes:
        tracks: Activities that have valid GPS coordinates.
        total_activities: Number of GPS activities included.
        total_distance: Sum of distances across included activities in meters.
        total_elevation_gain: Sum of elevation gains across included activities in meters.
        total_duration: Sum of active timer durations across included activities in seconds.
        total_points: Total coordinate points returned across all tracks.
        truncated: Whether more activities matched than the limit returned.
        next_offset: First uninspected row, including on a page with no GPS tracks.
    """

    tracks: list[HeatmapActivityTrack] = Field(default_factory=list, description="GPS tracks matching the filter")
    total_activities: int = Field(default=0, description="Number of activities with GPS tracks")
    total_distance: float = Field(default=0.0, description="Total distance in meters")
    total_elevation_gain: float = Field(default=0.0, description="Total elevation gain in meters")
    total_duration: float = Field(default=0.0, description="Total moving time in seconds")
    total_points: int = Field(default=0, description="Total coordinate points returned")
    next_offset: int | None = Field(default=None, description="Next activity offset, null on the last page")
    truncated: bool = Field(default=False, description="More activities matched than the limit returned")

    model_config = ConfigDict(extra="forbid")


class RoutePreviewResponse(BaseModel):
    """A light, simplified route for an activity card's map preview.

    Attributes:
        id: Activity identifier.
        points: Ordered ``[longitude, latitude]`` pairs, empty when the activity has no GPS track.
    """

    id: uuid.UUID = Field(..., description="Activity identifier")
    breaks: list[int] = Field(default_factory=list, description="Zero-based indices starting a new GPS segment")
    points: list[tuple[float, float]] = Field(
        default_factory=list,
        description="Ordered [longitude, latitude] coordinate pairs",
    )

    model_config = ConfigDict(extra="forbid")
