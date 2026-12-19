"""Pydantic schemas for activity summary responses."""

import uuid
from datetime import date as date_type
from datetime import datetime

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictFloat,
    StrictInt,
)

import modules.activities.activity.constants as activity_constants


class SummaryPerformanceRide(BaseModel):
    """One counted ride's chart, ranking and sensor values, without its route or other detail."""

    id: uuid.UUID
    name: str | None
    start_time: datetime
    timezone: str | None
    distance: int = Field(description="Distance in meters")
    total_elapsed_time: float | None = Field(description="Elapsed time in seconds")
    total_timer_time: float | None = Field(description="Active timer time in seconds")
    elevation_gain: int | None = Field(description="Total elevation gain in meters")
    average_speed: float | None = Field(description="Average speed in meters per second")
    average_hr: int | None = Field(description="Average heart rate in beats per minute")
    max_hr: int | None = Field(description="Maximum heart rate in beats per minute")
    average_power: int | None = Field(description="Average power in watts")
    max_power: int | None = Field(description="Maximum power in watts")
    average_cad: int | None = Field(description="Average cadence in rpm")
    max_cad: int | None = Field(description="Maximum cadence in rpm")

    model_config = ConfigDict(extra="forbid")


class SummaryRanking(BaseModel):
    """Counted ride IDs for the period's highlights. Ties prefer the earliest ride."""

    distance: list[uuid.UUID] = Field(
        default_factory=list, description="Up to six longest rides in descending distance"
    )
    fastest: uuid.UUID | None = None
    climbiest: uuid.UUID | None = None
    longest_time: uuid.UUID | None = None


class SummaryPerformanceResponse(BaseModel):
    """Every ride counted in the period, oldest first."""

    rides: list[SummaryPerformanceRide]
    ranking: SummaryRanking | None = Field(default=None, exclude_if=lambda value: value is None)

    model_config = ConfigDict(extra="forbid")


class SummaryMetrics(BaseModel):
    """Base metrics shared by all summary responses.

    Attributes:
        total_distance: Total distance in meters.
        total_duration: Total duration in seconds.
        total_elevation_gain: Total elevation gain
            in meters.
        activity_count: Number of activities.
        total_calories: Total calories burned.
    """

    total_distance: StrictFloat = Field(
        default=0.0,
        description="Total distance in meters",
    )
    total_duration: StrictFloat = Field(
        default=0.0,
        description="Total duration in seconds",
    )
    total_elevation_gain: StrictFloat = Field(
        default=0.0,
        description="Total elevation gain in meters",
    )
    activity_count: StrictInt = Field(
        default=0,
        description="Number of activities",
    )
    total_calories: StrictFloat = Field(
        default=0.0,
        description="Total calories burned",
    )

    model_config = ConfigDict(
        from_attributes=True,
        extra="forbid",
        validate_assignment=True,
    )


class DaySummary(SummaryMetrics):
    """Daily activity summary within a week.

    Attributes:
        day_of_week: Day of week (0=Mon, 6=Sun).
    """

    day_of_week: StrictInt = Field(
        ...,
        description=("Day of week (0=Monday, 6=Sunday)"),
    )


class WeekSummary(SummaryMetrics):
    """Weekly activity summary within a month.

    Attributes:
        week_number: Calendar week number within the month.
    """

    week_number: StrictInt = Field(
        ...,
        description="Calendar week number within the month",
    )


class MonthSummary(SummaryMetrics):
    """Monthly activity summary within a year.

    Attributes:
        month_number: Month (1=Jan, 12=Dec).
    """

    month_number: StrictInt = Field(
        ...,
        description="Month (1=January, 12=December)",
    )


class YearlyPeriodSummary(SummaryMetrics):
    """Yearly activity summary within lifetime view.

    Attributes:
        year_number: Calendar year.
    """

    year_number: StrictInt = Field(
        ...,
        description="Calendar year",
    )


class TypeBreakdownItem(SummaryMetrics):
    """Summary metrics broken down by activity type.

    Attributes:
        activity_type: The activity type the metrics are for.
    """

    activity_type: activity_constants.ActivityType = Field(
        ...,
        description="The activity type the metrics are for",
    )


class WeeklySummaryRead(SummaryMetrics):
    """Weekly summary with daily breakdowns.

    Attributes:
        breakdown: List of daily summaries.
        type_breakdown: Optional breakdown by type.
    """

    breakdown: list[DaySummary] = Field(
        ...,
        description="List of daily summaries",
    )
    type_breakdown: list[TypeBreakdownItem] | None = Field(
        default=None,
        description=("Optional breakdown by activity type"),
    )


class MonthlySummaryRead(SummaryMetrics):
    """Monthly summary with weekly breakdowns.

    Attributes:
        breakdown: List of weekly summaries.
        type_breakdown: Optional breakdown by type.
    """

    breakdown: list[WeekSummary] = Field(
        ...,
        description="List of weekly summaries",
    )
    type_breakdown: list[TypeBreakdownItem] | None = Field(
        default=None,
        description=("Optional breakdown by activity type"),
    )


class CalendarDaySummary(SummaryMetrics):
    """Daily activity summary within a year, keyed by local calendar date.

    Attributes:
        date: Local calendar date (YYYY-MM-DD).
    """

    date: date_type = Field(
        ...,
        description="Local calendar date (YYYY-MM-DD)",
    )


class YearlySummaryRead(SummaryMetrics):
    """Yearly summary with monthly and daily breakdowns.

    Attributes:
        breakdown: List of monthly summaries.
        daily: Daily summaries for active days in the year, ordered by date.
        type_breakdown: Optional breakdown by type.
    """

    breakdown: list[MonthSummary] = Field(
        ...,
        description="List of monthly summaries",
    )
    daily: list[CalendarDaySummary] = Field(
        default_factory=list,
        description="Daily summaries for active days in the year, ordered by date",
    )
    type_breakdown: list[TypeBreakdownItem] | None = Field(
        default=None,
        description=("Optional breakdown by activity type"),
    )


class LifetimeSummaryRead(SummaryMetrics):
    """Lifetime summary with yearly breakdowns.

    Attributes:
        breakdown: List of yearly summaries.
        type_breakdown: Optional breakdown by type.
    """

    breakdown: list[YearlyPeriodSummary] = Field(
        ...,
        description="List of yearly summaries",
    )
    type_breakdown: list[TypeBreakdownItem] | None = Field(
        default=None,
        description=("Optional breakdown by activity type"),
    )


#: What the summary route returns: one shape per requested period.
SummaryResponse = WeeklySummaryRead | MonthlySummaryRead | YearlySummaryRead | LifetimeSummaryRead
